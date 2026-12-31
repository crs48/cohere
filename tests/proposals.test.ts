import assert from "node:assert/strict"
import { after, before, beforeEach, test } from "node:test"
import { createBluesky } from "../server/bluesky.ts"
import { createBlocks } from "../server/profiles.ts"
import { proposalRecord } from "../server/proposal-api.ts"
import { readTarget } from "../server/proposals.ts"
import { proposalIn } from "../server/record.ts"
import type { ProposalPage, ProposalQuery } from "../shared/proposals.ts"
import { ENOUGH_REPORTS } from "../shared/talk.ts"
import { startBluesky } from "./bluesky.ts"
import {
  addQuestions,
  handleOf,
  newDid,
  newQuestion,
  ORIGIN,
  owner,
  person,
  type SignedIn,
  signIn,
  startServer,
  type TestServer,
  until,
} from "./helpers.ts"

const proposalDid = newDid()
const reviewKey = "correct horse battery staple"
const body = "Every town should have a public library."
let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer
before(async () => {
  fake = await startBluesky()
  server = await startServer({ bluesky: createBluesky(fake.url, { retryMs: 1 }), proposalDid, reviewKey })
})
after(async () => {
  await server.close()
  await fake.close()
})
beforeEach(async () => {
  await server.sql`truncate posts, proposals cascade`
  fake.posts.clear()
  fake.people.length = 0
  fake.trouble = null
})

async function read(query: ProposalQuery = {}, account: SignedIn | null = null) {
  const headers = person(server.app, account).headers()
  const result = await server.app.request(`/api/proposals?${new URLSearchParams({ ...query })}`, { headers })
  assert.equal(result.status, 200)
  return (await result.json()) as ProposalPage
}

/** A post can arrive straight from the composer and then once more from the stream. */
async function hear(uri: string, what: "create" | "update" = "create") {
  const { did, record, at } = fake.posts.get(uri)!
  await server.talk.remember({ uri, did, record, what, at })
  await server.talk.refresh(uri)
  return uri
}

function propose(did: string, likes = 0, at?: number) {
  const record = proposalRecord(body, proposalDid)
  return fake.post(did, record.text, { record, likes, at })
}

test("sync accepts votes and recognises old submissions but never creates a private proposal", async () => {
  const pending = newQuestion("Every neighbourhood should have a park.")
  const fresh = newQuestion("Every neighbourhood should have a playground.")
  const account = signIn(server.sql)
  await person(server.another({ reviewQuestions: true }), account).push([], [pending])
  for (const did of [proposalDid, ""]) {
    const app = server.another({ proposalDid: did })
    const result = await person(app, account).push({ [pending.id]: 1 }, [pending, fresh])
    assert.deepEqual(result.asked, [
      { id: pending.id, status: "review" },
      { id: fresh.id, status: "rejected", problem: "public" },
    ])
    assert.ok(result.votes.some(([id, vote]) => id === pending.id && vote === 1))
    assert.equal((await server.sql`select from questions where id = ${fresh.id}`).count, 0)
    assert.equal(fake.posts.size, 0)
  }
  await server.sql`delete from questions where id = ${pending.id}`
})

test("the real mention and hashtag must lead the post, with one usable statement after them", () => {
  const record = proposalRecord(body, proposalDid)
  const [mention, tag] = record.facets
  assert.deepEqual(proposalIn(record), { body, did: proposalDid })
  assert.deepEqual(
    proposalIn(proposalRecord("A good day begins with ☕.", proposalDid))?.body,
    "A good day begins with ☕.",
  )
  for (const invalid of [
    { text: record.text },
    { ...record, reply: { parent: { uri: "somewhere" } } },
    { ...record, facets: [mention] },
    { ...record, facets: [tag] },
    { ...record, facets: [{ ...mention, index: { byteStart: 1, byteEnd: 4 } }, tag] },
    {
      ...record,
      facets: [mention, { ...tag, features: [{ $type: "app.bsky.richtext.facet#tag", tag: "different" }] }],
    },
    { ...record, text: `What about ${record.text}` },
    proposalRecord("Tiny", proposalDid),
    proposalRecord("A".repeat(141), proposalDid),
    proposalRecord("Go to https://example.org", proposalDid),
  ])
    assert.equal(proposalIn(invalid), null)
})

test("a topic link uses byte offsets and never becomes part of the statement", async () => {
  const words = "A good day begins with ☕."
  const record = proposalRecord(words, proposalDid, "topic-b")
  const url = "https://cohere.fyi/t/topic-b"
  assert.equal(record.text, `@cohere.fyi #proposal\n\n${words}\n\n${url}`)
  const { byteStart, byteEnd } = record.facets.at(-1)!.index
  assert.equal(Buffer.from(record.text).subarray(byteStart, byteEnd).toString(), url)
  assert.equal(proposalIn({ ...record, text: record.text.replace("cohere.fyi/t/", "others.fyi/t/") }), null)
  assert.equal(proposalIn({ ...record, facets: record.facets.slice(0, 2) }), null)
  const text = record.text.replace(url, "cohere.fyi/t/top…")
  const facets = record.facets.map((facet) =>
    facet.index.byteStart === byteStart ? { ...facet, index: { byteStart, byteEnd: Buffer.byteLength(text) } } : facet,
  )
  assert.deepEqual(proposalIn({ text, facets }), { body: words, did: proposalDid, topicId: "topic-b" })
  await hear(fake.post(newDid(), record.text, { record }))
  const [proposal] = (await read()).proposals
  assert.equal(proposal?.body, words)
  assert.equal(proposal?.topicId, "topic-b")
})

test("a refinement needs a matching question link on its own last line", () => {
  const words = "Even a small library should have a café."
  const refines = "public-library"
  const url = `https://cohere.fyi/q/${refines}`
  const record = proposalRecord(words, proposalDid, "topic-a", refines)
  assert.equal(record.text, `@cohere.fyi #proposal\n\n${words}\n\n${url}`)
  const { byteStart, byteEnd } = record.facets.at(-1)!.index
  assert.equal(Buffer.from(record.text).subarray(byteStart, byteEnd).toString(), url)
  const expected = { body: words, did: proposalDid, refines }
  assert.deepEqual(proposalIn(record), expected)
  const text = record.text.replace(url, "cohere.fyi/q/public…")
  const facets = record.facets.map((facet) =>
    facet.index.byteStart === byteStart ? { ...facet, index: { byteStart, byteEnd: Buffer.byteLength(text) } } : facet,
  )
  assert.deepEqual(proposalIn({ text, facets }), expected)
  assert.equal(proposalIn({ ...record, text: record.text.replace("public-library", "public-schools") }), null)
  assert.equal(proposalIn({ ...record, facets: record.facets.slice(0, 2) }), null)
  assert.equal(proposalIn(proposalRecord(words, proposalDid, undefined, "invalid/path")), null)
})

test("multiple deliveries count once and another account cannot stand in for Cohere", async () => {
  const wrong = proposalRecord(body, newDid())
  await hear(fake.post(newDid(), wrong.text, { record: wrong }))
  const uri = await hear(propose(newDid()))
  await hear(uri)
  const page = await read()
  assert.deepEqual(
    page.proposals.map((p) => [p.uri, p.body, p.cid]),
    [[uri, body, fake.cid(uri)]],
  )
  assert.equal((await server.sql`select from proposals`).count, 1)
  assert.equal((await server.sql`select from questions`).count, 0)
})

test("a repeated reply leaves the next refresh of its proposal alone", async () => {
  const uri = await hear(propose(newDid()))
  const reply = await hear(fake.post(newDid(), "What about on weekends?", { answers: uri }))
  await server.talk.refresh(uri)
  await hear(reply)
  const [top] = await server.sql`select look_at > now() as later from proposals where uri = ${uri}`
  assert.equal(top?.later, true)
})

test("the feed orders by likes, discussion or date and knows which proposals are yours", async () => {
  const author = signIn(server.sql)
  await author.ready
  const at = Date.now() - 60_000
  const popular = await hear(propose(newDid(), 8, at))
  const discussed = await hear(propose(author.did, 3, at + 1))
  const recent = await hear(propose(newDid(), 1, at + 2))
  const quote = await hear(fake.post(newDid(), "Would this work?", { quotes: discussed }))
  const nested = await hear(fake.post(newDid(), "It might.", { answers: quote }))
  const direct = await hear(fake.post(newDid(), "I would like to try.", { answers: discussed }))
  await server.talk.refresh(discussed)
  assert.equal((await read()).proposals[0]?.uri, popular)
  assert.equal((await read({ sort: "recent" })).proposals[0]?.uri, recent)
  const top = (await read({ sort: "discussed" })).proposals[0]!
  assert.equal(top.uri, discussed)
  assert.deepEqual(
    top.replies.map((r) => r.uri),
    [quote, nested, direct],
  )
  assert.equal((await read({ sort: "yours" })).proposals.length, 0)
  assert.deepEqual(
    (await read({ sort: "yours" }, author)).proposals.map((p) => p.uri),
    [discussed],
  )
  const options = { ...server, origin: () => ORIGIN, blocks: createBlocks(createBluesky(fake.url)), proposalDid }
  for (const [uri, root] of [
    [direct, discussed],
    [quote, quote],
    [nested, quote],
  ] as const) {
    assert.deepEqual((await readTarget(options, null, uri))?.root, { uri: root, cid: fake.cid(root) })
  }
  assert.equal(await readTarget(options, null, fake.post(newDid(), "Unrelated.")), null)
  fake.posts.get(discussed)!.hides = [direct]
  assert.equal(await readTarget(options, null, direct), null)
  fake.posts.get(quote)!.detached = true
  await server.talk.refresh(quote)
  assert.equal((await read({ uri: discussed })).proposals[0]?.replies.length, 0)
})

test("a tied ranking is stable across pages and the cursor does not reveal an author's identity", async () => {
  const at = Date.now() - 60_000
  const did = newDid()
  const all = Array.from({ length: 17 }, () => propose(did, 2, at))
  for (const uri of all) await hear(uri)
  const first = await read()
  assert.ok(first.next && !first.next.includes(did))
  const last = await read({ before: first.next })
  assert.equal(last.next, null)
  assert.deepEqual([...first.proposals, ...last.proposals].map((p) => p.uri).sort(), all.sort())
})

test("private profiles, blocks, moderation and a lost connection never expose hidden posts", async () => {
  const viewer = signIn(server.sql)
  await viewer.ready
  const did = newDid()
  fake.people.push({ did, handle: handleOf(did), labels: [{ src: did, val: "!no-unauthenticated" }] })
  const uri = await hear(propose(did))
  const visitor = await read()
  assert.equal(visitor.forMembers, true)
  assert.equal(visitor.proposals.length, 0)
  assert.equal((await read({}, viewer)).proposals.length, 1)
  const blocked = newDid()
  fake.people.push({ did: blocked, handle: handleOf(blocked), blocks: [viewer.did] })
  await hear(propose(blocked))
  await hear(fake.post(blocked, "Secret reply.", { answers: uri }))
  const seen = await read({}, viewer)
  assert.deepEqual(
    seen.proposals.map((p) => p.uri),
    [uri],
  )
  assert.deepEqual(seen.proposals[0]?.replies, [])
  fake.trouble = () => 500
  await server.talk.look([uri], { fresh: true })
  assert.equal((await read({}, viewer)).incomplete, true)
  fake.trouble = null
  assert.equal((await read({}, viewer)).proposals.length, 1)
})

test("both reviewers see the same open threads even when visitors cannot see the author", async () => {
  const did = newDid()
  fake.people.push({ did, handle: handleOf(did), labels: [{ src: did, val: "!no-unauthenticated" }] })
  const uri = await hear(propose(did))
  await hear(fake.post(newDid(), "A good idea.", { answers: uri }))
  assert.equal((await read()).proposals.length, 0)
  const reviewers = [owner(server.app, reviewKey), owner(server.another(), reviewKey)]
  for (const reviewer of reviewers) {
    const queue = await reviewer.queue()
    assert.deepEqual([queue.total, queue.openProposals], [0, 1])
    const { proposals } = (await (await reviewer.request("proposals")).json()) as ProposalPage
    assert.deepEqual(
      proposals.map((p) => p.uri),
      [uri],
    )
  }
  const disabled = owner(server.another({ proposalDid: undefined }), reviewKey)
  assert.equal((await disabled.queue()).openProposals, undefined)
  assert.equal((await disabled.request("proposals")).status, 404)
})

test("a report counts only once even when the same post is also about a published question", async () => {
  const [id] = await addQuestions(server.sql, 1, "overlap")
  const record = proposalRecord(body, proposalDid)
  const uri = await hear(
    fake.post(newDid(), record.text, {
      record: { ...record, embed: { external: { uri: `${ORIGIN}/q/${id}` } } },
    }),
  )
  for (let i = 0; i < ENOUGH_REPORTS; i++) {
    const account = signIn(server.sql)
    await account.ready
    const headers = { ...person(server.app, account).headers(), "content-type": "application/json" }
    for (const path of ["/api/proposals", `/api/talk/${id}/report`]) {
      const result = await server.app.request(path, {
        method: "POST",
        headers,
        body: JSON.stringify({ action: "report", uri }),
      })
      assert.equal(result.status, 200)
    }
    assert.equal((await read()).proposals.length, i + 1 === ENOUGH_REPORTS ? 0 : 1)
  }
  const boss = owner(server.app, reviewKey)
  const queue = await boss.queue()
  assert.deepEqual(
    queue.reported.map((p) => [p.uri, p.reports, p.held]),
    [[uri, ENOUGH_REPORTS, true]],
  )
  assert.equal((await boss.settlePost(uri, "keep")).done, "kept")
  assert.equal((await read()).proposals.length, 1)
  assert.equal((await boss.settlePost(uri, "keep out")).done, "kept out")
  assert.equal((await read()).proposals.length, 0)
  await hear(propose(fake.posts.get(uri)!.did))
  assert.equal((await read()).proposals.length, 0)
})

test("an edit cannot transfer credit to a new version of the source", async () => {
  const [id] = await addQuestions(server.sql, 1, "original")
  const source = await hear(propose(newDid()))
  await server.sql`update proposals set question_id=${id!} where uri=${source}`
  assert.equal((await read({ question: id })).proposals.length, 1)
  const record = proposalRecord("A different idea altogether.", proposalDid)
  fake.edit(source, record.text, { record })
  await hear(source, "update")
  assert.equal((await read({ sort: "integrated" })).proposals.length, 0)
  assert.equal((await read({ sort: "open" })).proposals[0]?.body, "A different idea altogether.")
  assert.equal((await server.sql`select from questions where id=${id!}`).count, 1)
})

async function refinement(refines: string) {
  const record = proposalRecord(body, proposalDid, undefined, refines)
  const uri = await hear(fake.post(newDid(), record.text, { record }))
  return { uri, cid: fake.cid(uri) }
}

test("publishing keeps the original from the verified posts even after the author edits one", async () => {
  const { app, sql } = server
  const [original, other] = (await addQuestions(sql, 2, "parent")) as [string, string]
  const visitor = person(app, null)
  await visitor.sync()
  const proposal = await refinement(original)
  const ordinary = await hear(propose(newDid()))
  const sources = [{ uri: ordinary, cid: fake.cid(ordinary) }, proposal, await refinement(original)]
  const [pending] = (await read({ uri: proposal.uri })).proposals
  assert.equal(pending?.refines, original)
  assert.equal(pending?.question, undefined)
  const reviewer = owner(app, reviewKey)
  const publish = async () =>
    (
      await reviewer.request("proposals", {
        action: "publish",
        sources,
        announce: false,
        body,
        topicId: "topic-a",
        spicy: false,
        refines: other,
      })
    ).json()
  const result = await publish()
  assert.ok(result.id)
  assert.deepEqual(await publish(), result)
  const added = await visitor.sync()
  assert.equal(added.questions.find((q) => q.id === result.id)?.refines, original)
  assert.deepEqual(added.stats.find(([id]) => id === result.id)?.slice(1, 4), [0, 0, 0])
  assert.equal((await read({ uri: proposal.uri })).proposals[0]?.question, result.id)

  const record = proposalRecord(body, proposalDid, undefined, other)
  fake.edit(proposal.uri, record.text, { record })
  await hear(proposal.uri, "update")
  const [edited] = (await read({ uri: proposal.uri })).proposals
  assert.equal(edited?.refines, other)
  assert.equal(edited?.question, undefined)
  const fresh = await person(app, null).sync()
  assert.equal(fresh.questions.find((q) => q.id === result.id)?.refines, original)

  await sql`delete from questions where id = ${original}`
  const removed = await visitor.sync()
  assert.ok(removed.removedQuestions.includes(original))
  assert.ok(removed.questions.some((q) => q.id === result.id && !q.refines))
})

test("a missing or conflicting original prevents publication and credit alone never changes a statement", async () => {
  const { app, sql } = server
  const [one, two] = (await addQuestions(sql, 2, "conflict")) as [string, string]
  const first = await refinement(one)
  const second = await refinement(two)
  const reviewer = owner(app, reviewKey)
  const publish = async (sources: (typeof first)[]) =>
    (
      await reviewer.request("proposals", {
        action: "publish",
        sources,
        announce: false,
        body: "Schools should have a library.",
        topicId: "topic-a",
        spicy: false,
      })
    ).json()
  assert.deepEqual(await publish([first, second]), { problem: "conflict" })
  await sql`update questions set status = 'hidden' where id = ${one}`
  assert.deepEqual(await publish([first]), { problem: "missing" })
  assert.equal((await read({ sort: "open" })).proposals.length, 2)
  const attach = { action: "attach", into: two, announce: false, sources: [second] }
  assert.deepEqual(await (await reviewer.request("proposals", attach)).json(), { id: two })
  assert.equal((await sql`select refines from questions where id = ${two}`)[0]?.refines, null)
})

test("declining requires the review key and the exact proposal the reviewer saw", async () => {
  const uri = await hear(propose(newDid()))
  const decline = { action: "decline", uri, cid: fake.cid(uri) }
  const reviewer = owner(server.app, reviewKey)
  const stranger = owner(server.app, "")
  assert.equal((await stranger.request("proposals")).status, 403)
  assert.equal((await stranger.request("posts", decline)).status, 403)
  assert.equal((await reviewer.request("posts", { action: "decline", uri })).status, 400)

  const record = proposalRecord("Every town should have a free public library.", proposalDid)
  fake.edit(uri, record.text, { record })
  await hear(uri, "update")
  assert.deepEqual(await (await reviewer.request("posts", decline)).json(), { done: "gone", already: true })
  assert.equal((await read({ sort: "open" })).proposals[0]?.cid, fake.cid(uri))
  const current = { ...decline, cid: fake.cid(uri) }
  assert.deepEqual(await (await reviewer.request("posts", current)).json(), { done: "removed", already: false })
  assert.deepEqual(await (await reviewer.request("posts", current)).json(), { done: "gone", already: true })
  assert.equal((await read()).proposals.length, 0)
})

test("linking and declining the same proposal cannot both succeed", async () => {
  const [into] = await addQuestions(server.sql, 1, "competing")
  const [one, two] = [owner(server.app, reviewKey), owner(server.app, reviewKey)]
  const uri = await hear(propose(newDid()))
  const source = { uri, cid: fake.cid(uri) }
  const attach = { action: "attach", into, sources: [source], announce: false }
  const decline = { action: "decline", ...source }
  const [link, hide] = await Promise.all([one.request("proposals", attach), two.request("posts", decline)])
  const linked = await link.json()
  const hidden = await hide.json()
  if (hidden.done === "removed") {
    assert.deepEqual(linked, { problem: "changed" })
    assert.equal((await read()).proposals.length, 0)
  } else {
    assert.deepEqual(hidden, { done: "gone", already: true })
    assert.deepEqual(linked, { id: into })
    assert.equal((await read({ sort: "integrated" })).proposals[0]?.question, into)
  }
  assert.equal((await read({ sort: "open" })).proposals.length, 0)
  for (const reviewer of [one, two]) assert.equal((await reviewer.queue()).openProposals, 0)
})

test("a Bluesky post reaches the site through the stream and deleting it takes the thread with it", async () => {
  server.talk.start()
  await until(() => fake.listeners === 1, "the stream is ready")
  const uri = propose(newDid())
  fake.post(newDid(), "Does that include small towns?", { answers: uri })
  await until(async () => (await read({ uri })).proposals[0]?.replies.length === 1, "the thread arrived")
  fake.remove(uri)
  await until(
    async () => !(await server.sql`select from proposals where uri=${uri} or root=${uri}`).count,
    "the thread is gone",
  )
})

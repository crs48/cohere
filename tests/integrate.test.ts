import assert from "node:assert/strict"
import { after, before, test } from "node:test"
import type { Posted } from "../server/bluesky.ts"
import { integrate } from "../server/integrate.ts"
import { settleProposals } from "../server/proposal-index.ts"
import { announcement, announcer, deliverNotice } from "../server/proposal-notices.ts"
import type { Integration } from "../shared/proposals.ts"
import { addQuestions, newDid, ORIGIN, owner, startServer, type TestServer } from "./helpers.ts"

const did = newDid()
const key = "this-key-is-for-review-tests"
let server: TestServer
before(async () => {
  server = await startServer({ reviewKey: key, proposalDid: did })
})
after(async () => server.close())

async function source() {
  const who = newDid()
  const uri = `at://${who}/app.bsky.feed.post/3k00000000001`
  const cid = "test-revision"
  await server.sql`insert into proposals (uri, cid, author, posted_at, heard_at, away_since, likes)
    values (${uri}, ${cid}, ${who}, now(), now(), null, 30)`
  return { uri, cid }
}

test("only reviewers can combine posts and an unavailable source cancels the entire decision", async () => {
  const { app, sql } = server
  const sources = [await source(), await source()]
  const decision = {
    sources,
    announce: false,
    action: "publish",
    topicId: "topic-a",
    spicy: false,
    body: "Public libraries should be open on Sunday.",
  } as const
  assert.equal((await owner(app, "invalid").request("proposals", decision)).status, 403)
  assert.equal(
    (await owner(app, key).request("proposals", { ...decision, sources: [sources[0], sources[0]] })).status,
    400,
  )
  assert.deepEqual(await (await owner(app, key).request("proposals", { ...decision, announce: true })).json(), {
    problem: "disabled",
  })
  await sql`update proposals set status = 'held' where uri = ${sources[1]!.uri}`
  assert.deepEqual(await integrate(sql, decision), { problem: "changed" })
  assert.equal((await sql`select from questions where body = ${decision.body}`).length, 0)
  assert.equal((await sql`select from proposals where question_id is not null`).length, 0)
})

test("two reviewers cannot integrate a source twice and likes never create votes", async () => {
  const { sql } = server
  const sources = [await source(), await source()]
  const decision: Integration = {
    action: "publish",
    body: "Quiet trains should have a library. 📚",
    priority: "high",
    topicId: "topic-a",
    spicy: false,
    sources,
    announce: true,
  }
  const [first, again] = await Promise.all([integrate(sql, decision), integrate(sql, decision)])
  assert.deepEqual(first, again)
  assert.ok("id" in first)
  assert.deepEqual(await integrate(sql, { ...decision, priority: "low" }), { problem: "changed" })
  assert.equal((await sql`select priority from questions where id = ${first.id}`)[0]!.priority, "high")
  assert.equal((await sql`select from proposals where question_id = ${first.id}`).length, 2)
  assert.equal((await sql`select from votes where question_id = ${first.id}`).length, 0)
  assert.equal((await sql`select from proposal_notices where question_id = ${first.id}`).length, 2)
  const other = await source()
  assert.deepEqual(await integrate(sql, { ...decision, sources: [other] }), { problem: "duplicate" })
  const [into] = await addQuestions(sql, 1, "existing")
  assert.deepEqual(await integrate(sql, { action: "attach", into: into!, sources: [other], announce: false }), {
    id: into,
  })
  assert.equal((await sql`select from proposal_notices where question_id = ${into!}`).length, 0)

  const sent: string[] = []
  const talk = {
    look: async (uris: string[]) => ({
      unknown: new Set<string>(),
      torn: new Set<string>(),
      posts: new Map(uris.map((uri) => [uri, { cid: sources[0]!.cid, proposal: { did } } as Posted])),
    }),
  }
  const send = () =>
    deliverNotice(sql, talk, did, ORIGIN, async (notice, origin) => {
      const record = announcement(notice, origin)
      assert.deepEqual(record.reply.parent, record.reply.root)
      assert.equal(record.facets[0]?.features[0]?.uri, `${ORIGIN}/q/${first.id}`)
      assert.equal(
        Buffer.from(record.text).subarray(record.facets[0]!.index.byteStart).toString(),
        "See where everyone stands",
      )
      assert.equal(announcement({ ...notice, spicy: true }, origin).text.includes(notice.body), false)
      sent.push(notice.uri)
      return true
    })
  assert.equal(await send(), true)
  assert.equal(await send(), true)
  assert.equal(await send(), false)
  assert.deepEqual(sent.sort(), sources.map((s) => s.uri).sort())
})

test("a reply can only come from the configured account and retries use the same post key", async () => {
  const post = {
    ...(await source()),
    body: "More public benches.",
    at: new Date(),
    id: "q_1234",
    rkey: "3k00000000002",
    spicy: false,
  }
  const calls: string[] = []
  const fake: typeof fetch = async (url, init) => {
    if (String(url).endsWith("createSession")) return Response.json({ did, handle: "cohere.fyi", accessJwt: "token" })
    const write = JSON.parse(String(init?.body))
    assert.equal(write.repo, did)
    calls.push(write.rkey)
    return new Response(null, { status: calls.length === 1 ? 503 : 200 })
  }
  await assert.rejects(announcer(newDid(), "unused", fake)(post, ORIGIN))
  assert.equal(calls.length, 0)
  const publish = announcer(did, "unused", fake)
  assert.equal(await publish(post, ORIGIN), false)
  assert.equal(await publish(post, ORIGIN), true)
  assert.deepEqual(calls, [post.rkey, post.rkey])
})

test("an edit retires the old reply and the reviewer chooses again for the new version", async () => {
  const { sql } = server
  const [into] = await addQuestions(sql, 1, "revision")
  const { uri, cid } = await source()
  const attach = (cid: string, announce: boolean) =>
    integrate(sql, { action: "attach", into: into!, sources: [{ uri, cid }], announce })
  const edit = async (version: string) => {
    const post = { uri, cid: version, by: { did: uri.split("/")[2] }, proposal: { did } } as Posted
    await settleProposals(sql, [uri], { posts: new Map([[uri, post]]), torn: new Set(), unknown: new Set() }, did)
    assert.equal((await sql`select from proposal_notices where uri = ${uri}`).length, 0)
  }
  assert.deepEqual(await attach(cid, true), { id: into })
  const [prev] = await sql`select rkey from proposal_notices where uri = ${uri}`
  assert.ok(prev)
  await edit("changed")
  assert.deepEqual(await attach("changed", true), { id: into })
  const [next] = await sql`select rkey, cid from proposal_notices where uri = ${uri}`
  assert.equal(next?.cid, "changed")
  assert.notEqual(next?.rkey, prev.rkey)
  await edit(cid)
  assert.deepEqual(await attach(cid, false), { id: into })
  assert.deepEqual(await attach(cid, true), { problem: "changed" })
  assert.equal((await sql`select from proposal_notices where uri = ${uri}`).length, 0)
})

test("a reply checks visibility and spicy wording again after looking up the post", async () => {
  const { sql } = server
  const [into] = await addQuestions(sql, 1, "sensitive")
  const post = await source()
  assert.deepEqual(await integrate(sql, { action: "attach", into: into!, sources: [post], announce: true }), {
    id: into,
  })
  const send = (change: () => Promise<unknown>) =>
    deliverNotice(
      sql,
      {
        look: async () => {
          await change()
          return {
            posts: new Map([[post.uri, { ...post, proposal: { did } } as Posted]]),
            unknown: new Set(),
            torn: new Set(),
          }
        },
      },
      did,
      ORIGIN,
      async (notice, origin) => {
        assert.ok(notice.spicy)
        assert.ok(!announcement(notice, origin).text.includes(notice.body))
        return true
      },
    )
  assert.equal(await send(() => sql`update proposals set status = 'hidden' where uri = ${post.uri}`), false)
  await sql`update proposals set status = 'live' where uri = ${post.uri}`
  await sql`update proposal_notices set due = now() where uri = ${post.uri}`
  assert.equal(await send(() => sql`update questions set spicy = true where id = ${into!}`), true)
})

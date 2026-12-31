import assert from "node:assert/strict"
import { randomUUID } from "node:crypto"
import { after, before, test } from "node:test"
import { createBluesky } from "../server/bluesky.ts"
import { proposalIn } from "../server/record.ts"
import { ABOUT_US } from "../server/signin.ts"
import { WRITER_CALLBACK, WRITER_METADATA } from "../server/writer.ts"
import type { ProposalAction, ProposalPage, ProposalResult } from "../shared/proposals.ts"
import { startBluesky } from "./bluesky.ts"
import {
  addQuestions,
  handleOf,
  newDid,
  ORIGIN,
  person,
  signIn,
  startServer,
  type TestServer,
  until,
} from "./helpers.ts"

const cohere = newDid()
const alice = newDid()
const bob = newDid()
let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer

before(async () => {
  fake = await startBluesky([alice, bob].map((did) => ({ did, handle: handleOf(did) })))
  server = await startServer({ bluesky: createBluesky(fake.url), proposalDid: cohere })
})
after(async () => {
  await server.close()
  await fake.close()
})

/** A second session for the same account, as on another phone. */
async function device() {
  const [user] = await server.sql<{ id: string }[]>`select id::text from users where did = ${alice}`
  const account = signIn(server.sql, { did: alice, id: user?.id })
  await account.ready
  const headers = { ...person(server.app, account).headers(), "content-type": "application/json" }
  const send = (path: string, method = "GET", body?: unknown) =>
    server.app.request(new URL(path, ORIGIN).href, { headers, method, body: JSON.stringify(body) })
  const start = async (choice = alice) => {
    const reply = await send("/api/writer", "POST", { back: "/proposals?sort=recent" })
    assert.equal(reply.status, 200)
    const { url } = (await reply.json()) as { url: string }
    return fake.decide(url, choice)
  }
  const arrive = async (url: string) => {
    const reply = await send(url)
    assert.equal(reply.status, 303)
    return reply.headers.get("location")
  }
  const connected = async () => ((await (await send("/api/writer")).json()) as { connected: boolean }).connected
  const act = async (action: ProposalAction) =>
    (await (await send("/api/proposals", "POST", action)).json()) as ProposalResult
  const connect = async () => assert.equal(await arrive(await start()), `${ORIGIN}/proposals?sort=recent&writer=ready`)
  return { send, start, arrive, connected, act, connect }
}

test("writing has a separate callback and sign-in still asks only for identity", async () => {
  const at = "https://example.com"
  const app = server.another({ origin: () => at })
  const metadata = async (path: string) =>
    (await (await app.request(at + path)).json()) as { scope: string; client_id: string; redirect_uris: string[] }
  assert.equal((await metadata(ABOUT_US)).scope, "atproto")
  const extra = await metadata(WRITER_METADATA)
  assert.equal(extra.client_id, at + WRITER_METADATA)
  assert.deepEqual(extra.redirect_uris, [at + WRITER_CALLBACK])
  assert.deepEqual(extra.scope.split(" "), [
    "atproto",
    "repo:app.bsky.feed.post?action=create",
    "repo:app.bsky.feed.like?action=create&action=delete",
    "rpc:app.bsky.feed.getPosts?aud=did:web:api.bsky.app%23bsky_appview",
  ])
})

test("permission belongs to one browser and account, and never sends a draft", async () => {
  const phone = await device()
  const laptop = await device()
  const before = fake.posts.size
  assert.equal(await phone.connected(), false)
  assert.equal((await phone.send("/api/writer", "POST", { back: "https://elsewhere.test/" })).status, 400)
  assert.match((await phone.arrive(await phone.start("deny")))!, /writer=cancelled$/)
  assert.match((await phone.arrive(await phone.start(bob)))!, /writer=failed$/)
  assert.equal(await phone.connected(), false)
  const back = await phone.start()
  assert.match((await laptop.arrive(back))!, /writer=failed$/)
  assert.equal(await laptop.connected(), false)
  assert.match((await phone.arrive(back))!, /writer=ready$/)
  assert.equal(await phone.connected(), true)
  assert.equal(await laptop.connected(), false)
  assert.equal(fake.posts.size, before)
  await laptop.connect()
  const count = fake.revoked.length
  await phone.send("/api/writer", "DELETE")
  assert.equal(await phone.connected(), false)
  await until(() => fake.revoked.length > count, "Bluesky has the token back")
  assert.match((await phone.arrive(back))!, /writer=failed$/)
  assert.equal(await laptop.connected(), true)
  const pending = await phone.start()
  await phone.send("/api/signout", "POST")
  assert.match((await phone.arrive(pending))!, /writer=failed$/)
  await laptop.send("/api/signout", "POST")
  await until(() => fake.revoked.length > count + 1, "the other device returned its token too")
})

test("the author can post, reply and like, and a repeated request makes only one post", async () => {
  const phone = await device()
  const body = "More cities should have days without cars."
  const action = { action: "propose", body, topicId: "topic-a", key: randomUUID() } as const
  assert.deepEqual(await phone.act(action), { error: "connect" })
  await phone.connect()
  for (const topicId of ["area", "gone", "../wrong"]) {
    assert.deepEqual(await phone.act({ ...action, topicId }), { error: "invalid" })
  }
  const first = await phone.act(action)
  assert.ok("ok" in first && first.uri)
  const { uri } = first
  const post = fake.posts.get(uri)!
  assert.equal(post.did, alice)
  assert.deepEqual(proposalIn(post.record), { body, did: cohere, topicId: "topic-a" })
  assert.deepEqual(await phone.act(action), first)
  assert.deepEqual(await phone.act({ ...action, body: "All days should be car free." }), { error: "unavailable" })
  assert.equal(fake.posts.size, 1)
  await server.talk.refresh(uri)
  const target = { uri, cid: fake.cid(uri) }
  const page = async () => {
    const result = await phone.send(`/api/proposals?uri=${encodeURIComponent(uri)}`)
    return ((await result.json()) as ProposalPage).proposals[0]!
  }
  const like = { action: "like", ...target } as const
  assert.deepEqual(await phone.act({ ...like, cid: "different" }), { error: "gone" })
  assert.equal(fake.likes.size, 0)
  assert.deepEqual(await phone.act(like), { ok: true })
  assert.deepEqual(await phone.act(like), { ok: true })
  assert.deepEqual([...fake.likes.values()], [uri])
  assert.equal((await page()).liked, true)
  assert.deepEqual(await phone.act({ action: "unlike", ...target }), { ok: true })
  assert.equal(fake.likes.size, 0)
  assert.equal((await page()).liked, false)
  const reply = await phone.act({ action: "reply", ...target, body: "Which cities?", key: randomUUID() })
  assert.ok("ok" in reply && reply.uri)
  assert.deepEqual(fake.posts.get(reply.uri)?.record.reply, { root: target, parent: target })
  const other = fake.post(bob, "Outside the proposals list")
  assert.deepEqual(await phone.act({ action: "like", uri: other, cid: fake.cid(other) }), { error: "gone" })
  await phone.send("/api/writer", "DELETE")
  assert.deepEqual(await phone.act(like), { error: "connect" })
  assert.equal(fake.likes.size, 0)
})

test("a refinement can only be posted for a live statement", async () => {
  const phone = await device()
  await phone.connect()
  const [live, hidden] = (await addQuestions(server.sql, 2)) as [string, string]
  await server.sql`update questions set status = 'hidden' where id = ${hidden}`
  const before = fake.posts.size
  const body = "Cities should have car-free days in summer."
  const post = (refines: string) => phone.act({ action: "propose", body, refines, key: randomUUID() })
  assert.deepEqual(await post("../wrong"), { error: "invalid" })
  assert.deepEqual(await post("missing"), { error: "gone" })
  assert.deepEqual(await post(hidden), { error: "gone" })
  assert.equal(fake.posts.size, before)
  const sent = await post(live)
  assert.ok("ok" in sent && sent.uri)
  assert.deepEqual(proposalIn(fake.posts.get(sent.uri)!.record), { body, did: cohere, refines: live })
  await phone.send("/api/writer", "DELETE")
})

test("if Bluesky revokes permission the user stays signed in and a failed post is never retried", async () => {
  const phone = await device()
  await phone.connect()
  const before = fake.posts.size
  const action = { action: "propose", body: "More roads should be safe for bikes.", key: randomUUID() } as const
  fake.trouble = (what) => (what === "createRecord" ? 401 : undefined)
  try {
    assert.deepEqual(await phone.act(action), { error: "connect" })
  } finally {
    fake.trouble = null
  }
  assert.equal(await phone.connected(), false)
  await phone.connect()
  assert.equal(fake.posts.size, before)
  await phone.send("/api/writer", "DELETE")
})

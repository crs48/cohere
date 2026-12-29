import assert from "node:assert/strict"
import { after, afterEach, before, beforeEach, test } from "node:test"
import type { Hono } from "hono"
import { createBluesky } from "../server/bluesky.ts"
import { createTalk, type Talk } from "../server/talk.ts"
import type { Thread, WriteReply } from "../shared/talk.ts"
import { newKey } from "../src/lib/drafts.ts"
import { Conversations } from "../src/sync/conversations.ts"
import { Posting } from "../src/sync/posting.ts"
import { KEPT_MS } from "../src/sync/written.ts"
import { startBluesky } from "./bluesky.ts"
import { closeAll, offline, online, browser as openBrowser } from "./browser.ts"
import { addQuestions, allowPosting, handleOf, newDid, ORIGIN, startServer, type TestServer, until } from "./helpers.ts"

/**
 * What somebody writes on Bluesky from here, and whole threads, as their browser shows them. What the server does with
 * a post is in write.test.ts, and what it says about a thread in thread.test.ts.
 */

const PICTURE = new Uint8Array(Buffer.from("\x89PNG, or what passes for a picture of a question here"))

let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer
/** Two servers side by side, as during every deployment. Whoever is signed in talks to the first one. */
let app: Hono
/** The other one only knows what is in the database, and what Bluesky shows. */
let second: Hono
let elsewhere: Talk
let ids: string[]
let question: string
before(async () => {
  fake = await startBluesky()
  const bluesky = createBluesky(fake.url, { retryMs: 1 })
  server = await startServer({ bluesky })
  ids = await addQuestions(server.sql, 16, "saying")
  app = server.another({ posting: server.posting(), renderPicture: async () => PICTURE })
  elsewhere = createTalk({ sql: server.sql, bluesky, origin: () => ORIGIN, retryMs: 10 })
  second = server.another({ posting: server.posting(), talk: elsewhere, renderPicture: async () => PICTURE })
  server.talk.start()
  await until(() => fake.listeners === 1, "it listens")
})
after(async () => {
  await elsewhere.close()
  await server.close()
  await fake.close()
})
beforeEach(() => {
  question = ids.pop()!
  fake.trouble = null
  fake.slow = 0
})
afterEach(closeAll)

const page = () => `${ORIGIN}/q/${question}`
const count = async () =>
  (await server.sql<{ posts: number }[]>`select posts from question_stats where question_id = ${question}`)[0]?.posts ??
  0
const there = (posts: number) => until(async () => (await count()) === posts, `there are ${posts} posts`)

/** Somebody else, who writes on Bluesky itself. */
function someone() {
  const did = newDid()
  fake.people.push({ did, handle: handleOf(did), follows: [] })
  return { did, posts: (text: string, says: Parameters<typeof fake.post>[2] = {}) => fake.post(did, text, says) }
}

/** Somebody who is signed in and looks at the question. With `allowed`, they have said yes to posts from here. */
async function somebody({ allowed = true } = {}) {
  const browser = openBrowser(app)
  const { account, engine, state } = browser
  await account.ready
  fake.people.push({ did: account.did, handle: handleOf(account.did), follows: [] })
  if (allowed) assert.equal((await allowPosting(app, fake, account)).news, "ready")
  await engine.flush()
  /** The clock of their page, which a test can put forward. */
  const clock = { now: Date.now() }
  const conversations = new Conversations(engine, () => clock.now)
  const now = () => conversations.of(question).get()
  const said = ({ words }: { words: Thread["words"] }) => words.join("")
  return {
    ...account,
    clock,
    conversations,
    posting: new Posting(engine),
    now,
    connect: (to: typeof online) => {
      state.network = to
    },
    look: () => conversations.refresh(question),
    write: (text: string, more: { key?: string; parent?: string; again?: boolean } = {}) => {
      const { key = newKey(), parent, again } = more
      return conversations.write(question, { key, text, ...(parent && { parent }), lang: "en" }, again)
    },
    /** Each thread, and in brackets its answers. */
    shown: () => now().threads.map((thread) => `${said(thread)}(${thread.replies.map(said).join(" ")})`),
  }
}
const postOf = (reply: WriteReply) => {
  assert.ok("post" in reply, `a post was written: ${JSON.stringify(reply)}`)
  return reply.post
}

// ---------------------------------------------------------------- writing

test("a post is on the page at once, at the top, and it is counted once", async () => {
  const [ann, ben] = [await somebody(), someone()]
  ben.posts("I was here first.", { link: page() })
  await there(1)
  ann.conversations.counted(question, 1)
  await ann.look()
  // Nobody looks again until the reply is there, and still it shows.
  ann.connect(async (path, _init, go) => (path.endsWith("/post") ? go() : new Promise(() => {})))
  const post = postOf(await ann.write("And I am here now."))
  assert.deepEqual(ann.shown(), ["And I am here now.()", "I was here first.()"])
  assert.equal(ann.now().atLeast, 2)
  assert.equal(post.by.did, ann.did)
  // Once the server lists and counts it, that is what the page goes by.
  ann.connect(online)
  await ann.look()
  assert.deepEqual(ann.shown(), ["And I am here now.()", "I was here first.()"])
  ann.conversations.counted(question, 2)
  assert.deepEqual([ann.now().atLeast, ann.now().until], [0, null])
  assert.equal(await count(), 2)
  assert.deepEqual(
    fake.written.map(({ did, record }) => [did, record.text]),
    [[ann.did, "And I am here now."]],
  )
})

test("an answer is below what it answers at once, and from then on its thread comes whole", async () => {
  const [ann, ben] = [await somebody(), someone()]
  const top = ben.posts("The beginning.", { link: page() })
  for (let n = 1; n <= 6; n++) ben.posts(`Answer ${n}`, { answers: top })
  await there(7)
  await ann.look()
  assert.deepEqual(ann.shown(), ["The beginning.(Answer 1 Answer 2 Answer 3 Answer 4)"])
  assert.deepEqual([ann.now().threads[0]!.more, ann.now().whole], [2, []])
  ann.connect(async (path, _init, go) => (path.endsWith("/post") ? go() : new Promise(() => {})))
  const post = postOf(await ann.write("Mine", { parent: top }))
  assert.equal(post.parent, top)
  assert.deepEqual(ann.shown(), ["The beginning.(Answer 1 Answer 2 Answer 3 Answer 4 Mine)"])
  ann.connect(online)
  await ann.look()
  assert.deepEqual(ann.shown(), ["The beginning.(Answer 1 Answer 2 Answer 3 Answer 4 Answer 5 Answer 6 Mine)"])
  assert.deepEqual([ann.now().threads[0]!.more, ann.now().whole], [0, [top]])
})

test("what the server does not list is on the page for two minutes, and no longer", async () => {
  const ann = await somebody()
  // Bluesky takes its time. Until it shows the post, only the server that wrote it knows of it, and this page asks
  // another one, as it can during every deployment.
  fake.slow = Number.POSITIVE_INFINITY
  const reads = /\/api\/talk\/[^/]+(\?|$)/
  ann.connect((path, init, go) => (reads.test(path) ? Promise.resolve(second.request(path, init)) : go()))
  const post = postOf(await ann.write("Only one server knows of this."))
  await ann.look()
  assert.deepEqual(ann.shown(), ["Only one server knows of this.()"])
  assert.deepEqual([ann.now().atLeast, ann.now().until], [1, ann.clock.now + KEPT_MS])
  ann.clock.now += KEPT_MS - 1
  ann.conversations.tidy(question)
  assert.deepEqual(ann.shown(), ["Only one server knows of this.()"])
  ann.clock.now += 1
  ann.conversations.tidy(question)
  assert.deepEqual([ann.shown(), ann.now().atLeast, ann.now().until], [[], 0, null])
  // A server that lists it brings it back, and then it is there for as long as that says so.
  ann.connect(online)
  await ann.look()
  assert.deepEqual([ann.shown(), ann.now().threads[0]?.uri], [["Only one server knows of this.()"], post.uri])
  ann.clock.now += KEPT_MS
  ann.conversations.tidy(question)
  assert.deepEqual(ann.shown(), ["Only one server knows of this.()"])
})

test("sending the same again after no answer makes one post, and it is not counted twice", async () => {
  const ann = await somebody()
  const key = newKey()
  // The post is written, and the reply gets lost on its way.
  ann.connect(async (path, _init, go) => {
    const reply = await go()
    if (path.endsWith("/post")) throw new TypeError("Failed to fetch")
    return reply
  })
  await assert.rejects(ann.write("Did this arrive?", { key }), TypeError)
  assert.deepEqual([ann.shown(), ann.now().atLeast], [[], 0])
  ann.connect(online)
  await there(1)
  ann.conversations.counted(question, 1)
  const post = postOf(await ann.write("Did this arrive? I changed it.", { key, again: true }))
  // It is the post that came of the first try, the way it was then.
  assert.deepEqual(post.words, ["Did this arrive?"])
  assert.deepEqual([ann.shown(), ann.now().atLeast], [["Did this arrive?()"], 0])
  await ann.look()
  assert.deepEqual(ann.shown(), ["Did this arrive?()"])
  assert.equal(fake.written.filter(({ did }) => did === ann.did).length, 1)
})

test("whoever has not said yes at Bluesky is told to, and nothing is on the page", async () => {
  const ann = await somebody({ allowed: false })
  await ann.posting.look()
  assert.deepEqual([ann.posting.now.get(), ann.posting.known.get()], ["ask", true])
  assert.deepEqual(await ann.write("Not yet."), { problem: "ask" })
  assert.deepEqual([ann.shown(), ann.now().atLeast], [[], 0])
  // Asking where to go leads to Bluesky, and from there back to the page that they were on.
  const asked = await ann.posting.ask(`/q/${question}`)
  assert.ok("url" in asked && asked.url.startsWith(fake.url), JSON.stringify(asked))
  // Without a connection the page cannot tell whether posting is available.
  ann.connect(offline)
  await ann.posting.look()
  assert.deepEqual([ann.posting.now.get(), ann.posting.known.get()], ["off", false])
  await assert.rejects(ann.write("Into the void."), TypeError)
  await assert.rejects(ann.posting.stop())
})

test("who can post from here is asked of the server, and taking it back is heard there", async () => {
  const ann = await somebody()
  assert.deepEqual([ann.posting.now.get(), ann.posting.known.get()], ["off", false])
  await ann.posting.look()
  assert.equal(ann.posting.now.get(), "ready")
  // An unfamiliar reply leaves the page free to check again, even if posting used to work.
  ann.connect(async () => Response.json({ state: "unrecognized" }))
  await ann.posting.look()
  assert.deepEqual([ann.posting.now.get(), ann.posting.known.get()], ["off", false])
  ann.connect(online)
  await ann.posting.stop()
  assert.equal(ann.posting.now.get(), "ask")
  assert.deepEqual(await ann.write("Too late."), { problem: "ask" })
  // A server where nobody can post says so.
  const plain = openBrowser(server.app)
  await plain.account.ready
  const off = new Posting(plain.engine)
  await off.look()
  assert.deepEqual([off.now.get(), off.known.get()], ["off", true])
  // And a visitor has to sign in first.
  const browser = openBrowser(app)
  await browser.account.ready
  browser.cookies.clear()
  const visitor = new Posting(browser.newTab().engine)
  await visitor.look()
  assert.deepEqual([visitor.now.get(), visitor.known.get()], ["sign-in", true])
})

test("what a page knew when it left for Bluesky holds until the server has answered, and no longer", async () => {
  const ann = await somebody()
  ann.posting.assume("ask")
  assert.deepEqual([ann.posting.now.get(), ann.posting.known.get()], ["ask", false])
  await ann.posting.look()
  assert.deepEqual([ann.posting.now.get(), ann.posting.known.get()], ["ready", true])
  // What the server has said is not put aside for it.
  ann.posting.assume("ask")
  assert.equal(ann.posting.now.get(), "ready")
  // Nor is a server that cannot be reached.
  const ben = await somebody()
  ben.posting.assume("ask")
  ben.connect(offline)
  await ben.posting.look()
  assert.deepEqual([ben.posting.now.get(), ben.posting.known.get()], ["off", false])
})

// ---------------------------------------------------------------- whole threads

test("a thread that somebody opens is there whole, and stays so when they look again", async () => {
  const [ann, ben] = [await somebody(), someone()]
  const top = ben.posts("The beginning.", { link: page() })
  const first = ben.posts("Answer 1", { answers: top })
  for (let n = 2; n <= 7; n++) ben.posts(`Answer ${n}`, { answers: n === 2 ? first : top })
  ben.posts("Another thread.", { link: page() })
  await there(9)
  await ann.look()
  assert.deepEqual(ann.shown(), ["Another thread.()", "The beginning.(Answer 1 Answer 2 Answer 3 Answer 4)"])
  assert.equal(await ann.conversations.open(question, top), true)
  const all = "The beginning.(Answer 1 Answer 2 Answer 3 Answer 4 Answer 5 Answer 6 Answer 7)"
  assert.deepEqual(ann.shown(), ["Another thread.()", all])
  assert.deepEqual([ann.now().whole, ann.now().threads[1]!.more], [[top], 0])
  // Each answer says what it answers, so the page can put them below each other.
  assert.deepEqual(
    ann
      .now()
      .threads[1]!.replies.slice(0, 3)
      .map(({ parent }) => parent),
    [top, first, top],
  )
  ben.posts("Answer 8", { answers: top })
  ben.posts("A third thread.", { link: page() })
  await there(11)
  await ann.look()
  assert.deepEqual(ann.shown(), ["A third thread.()", "Another thread.()", `${all.slice(0, -1)} Answer 8)`])
  assert.deepEqual(ann.now().whole, [top])
})

test("a thread that is gone by the time somebody opens it goes from the page", async () => {
  const [ann, ben] = [await somebody(), someone()]
  const top = ben.posts("Soon gone.", { link: page() })
  for (let n = 1; n <= 5; n++) ben.posts(`Answer ${n}`, { answers: top })
  const stays = ben.posts("This one stays.", { link: page() })
  await there(7)
  await ann.look()
  fake.remove(top)
  assert.equal(await ann.conversations.open(question, top), false)
  await until(() => ann.shown().length === 1, "the list has been asked for again")
  assert.deepEqual([ann.shown(), ann.now().whole], [["This one stays.()"], []])
  // And one that is opened and goes later is not asked for any more.
  assert.equal(await ann.conversations.open(question, stays), true)
  assert.deepEqual(ann.now().whole, [stays])
  fake.remove(stays)
  await ann.look()
  assert.deepEqual([ann.shown(), ann.now().whole, ann.now().state], [[], [], "ready"])
})

test("a thread that cannot be asked for stays as it is, and the page says that some of it is missing", async () => {
  const [ann, ben] = [await somebody(), someone()]
  const top = ben.posts("The beginning.", { link: page() })
  for (let n = 1; n <= 6; n++) ben.posts(`Answer ${n}`, { answers: top })
  await there(7)
  await ann.look()
  const whole = /\/thread\?/
  ann.connect((path, _init, go) => (whole.test(path) ? Promise.reject(new TypeError("Failed to fetch")) : go()))
  await assert.rejects(ann.conversations.open(question, top), TypeError)
  assert.deepEqual([ann.shown(), ann.now().whole], [["The beginning.(Answer 1 Answer 2 Answer 3 Answer 4)"], []])
  ann.connect(online)
  assert.equal(await ann.conversations.open(question, top), true)
  const all = "The beginning.(Answer 1 Answer 2 Answer 3 Answer 4 Answer 5 Answer 6)"
  assert.deepEqual([ann.shown(), ann.now().state], [[all], "ready"])
  // Later the list comes and the thread does not: what was there stays, and it is worth asking again.
  ben.posts("Answer 7", { answers: top })
  await there(8)
  ann.connect((path, _init, go) => (whole.test(path) ? Promise.resolve(new Response("", { status: 503 })) : go()))
  await ann.look()
  assert.deepEqual([ann.shown(), ann.now().state, ann.now().whole], [[all], "partly", [top]])
  ann.connect(online)
  await ann.look()
  assert.deepEqual([ann.shown(), ann.now().state], [[`${all.slice(0, -1)} Answer 7)`], "ready"])
})

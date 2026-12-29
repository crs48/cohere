import assert from "node:assert/strict"
import { after, afterEach, before, beforeEach, describe, test } from "node:test"
import { createBluesky } from "../server/bluesky.ts"
import { ago } from "../src/lib/ago.ts"
import { postOn, profileOn, siteOf } from "../src/lib/bluesky.ts"
import { Conversations } from "../src/sync/conversations.ts"
import { startBluesky } from "./bluesky.ts"
import { closeAll, offline, online, browser as openBrowser } from "./browser.ts"
import { addQuestions, handleOf, newDid, ORIGIN, startServer, type TestServer, until } from "./helpers.ts"

/** What people say about a question on Bluesky, as browsers show it. What the server does is in talk.test.ts. */

let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer
let ids: string[]
let question: string
/** Whoever writes all of it. */
const author = newDid()
before(async () => {
  fake = await startBluesky()
  fake.people.push({ did: author, handle: handleOf(author), follows: [] })
  server = await startServer({ behindProxy: true, bluesky: createBluesky(fake.url, { retryMs: 1 }) })
  ids = await addQuestions(server.sql, 20, "said")
})
after(async () => {
  await server.close()
  await fake.close()
})
beforeEach(() => {
  question = ids.pop()!
  fake.trouble = null
})
afterEach(closeAll)

/** They look at the question. */
async function somebody({ isVisitor = false } = {}) {
  const browser = openBrowser(server.app)
  const { account, cookies, state } = browser
  await account.ready
  fake.people.push({ did: account.did, handle: handleOf(account.did), follows: [] })
  if (isVisitor) cookies.clear()
  const { engine, store } = isVisitor ? browser.newTab() : browser
  await engine.flush()
  const conversations = new Conversations(engine)
  const now = () => conversations.of(question).get()
  return {
    ...account,
    store,
    conversations,
    now,
    connect: (to: typeof online) => {
      state.network = to
    },
    look: () => conversations.refresh(question),
    more: () => conversations.more(question),
    shown: () => now().threads.map(({ words }) => words.join("")),
  }
}

/** Something that has been posted about the question. The server has heard of it by now. */
async function post(text: string, at = Date.now(), by = author): Promise<string> {
  const uri = fake.post(by, text, { link: `${ORIGIN}/q/${question}`, at })
  await server.sql`
    insert into posts (question_id, uri, author, posted_at, heard_at, away_since)
    values (${question}, ${uri}, ${by}, ${new Date(at)}, now(), null)`
  return uri
}
const MINUTE = 60_000
/** So many, the last one a minute ago and each one before that a minute earlier. */
async function fill(count: number): Promise<void> {
  const now = Date.now()
  for (let n = 1; n <= count; n++) await post(`Number ${n}`, now - (count + 1 - n) * MINUTE)
}
const numbers = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, n) => `Number ${from - n}`)

test("everybody can read what people say, signed in or not", async () => {
  const [ann, visitor] = [await somebody(), await somebody({ isVisitor: true })]
  const { state, threads, next, forMembers } = ann.now()
  assert.deepEqual(
    { state, threads, next, forMembers },
    { state: "loading", threads: [], next: null, forMembers: false },
  )
  await post("I was there.")
  await Promise.all([ann.look(), visitor.look()])
  assert.deepEqual([ann.now().state, ann.shown()], ["ready", ["I was there."]])
  assert.deepEqual([visitor.now().state, visitor.shown()], ["ready", ["I was there."]])
})

test("a reply that has been overtaken by a later one changes nothing", async () => {
  const ann = await somebody()
  let [isAnswered, isHere] = [false, false]
  ann.connect(async (_path, _init, go) => {
    const reply = await go()
    if (isAnswered) return reply
    isAnswered = true
    await until(() => isHere, "it may arrive")
    return reply
  })
  const looking = ann.look()
  await until(() => isAnswered, "the server has answered")
  await post("A moment later")
  await ann.look()
  isHere = true
  await looking
  assert.deepEqual(ann.shown(), ["A moment later"])
})

describe("older ones", () => {
  test("come if you ask for them, and stay when there are new ones", async () => {
    const ann = await somebody()
    await fill(40)
    await ann.look()
    assert.deepEqual(ann.shown(), numbers(40, 26))
    await ann.more()
    assert.deepEqual(ann.shown().slice(0, 29), numbers(40, 12))

    await post("Something new")
    await ann.look()
    assert.deepEqual(ann.shown().slice(0, 30), ["Something new", ...numbers(40, 12)])
    await ann.more()
    assert.deepEqual(ann.shown(), ["Something new", ...numbers(40, 1)])
    assert.equal(ann.now().next, null)
    await ann.more()
    await ann.look()
    assert.deepEqual(ann.shown(), ["Something new", ...numbers(40, 1)])
  })

  test("begin anew if so many are new that some in between are missing", async () => {
    const ann = await somebody()
    await fill(20)
    await ann.look()
    await ann.more()
    assert.equal(ann.shown().length, 20)
    const now = Date.now()
    for (let n = 0; n < 20; n++) await post("New", now + n)
    await ann.look()
    assert.deepEqual(new Set(ann.shown()), new Set(["New"]))
    await ann.more()
    await ann.more()
    assert.deepEqual(ann.shown().slice(20), numbers(20, 1))
    assert.equal(new Set(ann.now().threads.map(({ uri }) => uri)).size, 40)
  })

  test("that don’t come leave everything as it is", async () => {
    const ann = await somebody()
    await fill(20)
    await ann.look()
    ann.connect(offline)
    await assert.rejects(ann.more())
    assert.deepEqual(ann.shown(), numbers(20, 6))
    ann.connect(online)
    await ann.more()
    assert.deepEqual(ann.shown(), numbers(20, 1))
  })
})

test("what somebody deletes is gone, and what they change is different", async () => {
  const ann = await somebody()
  // A second apart. Two posts of the same moment come in no order that anybody could expect.
  const [first, second] = [await post("Yes!", Date.now() - 1_000), await post("No!")]
  await ann.look()
  assert.deepEqual(ann.shown(), ["No!", "Yes!"])
  await server.sql`delete from posts where uri = ${second}`
  fake.edit(first, "Maybe")
  await server.talk.look([first], { fresh: true })
  await ann.look()
  assert.deepEqual(ann.shown(), ["Maybe"])
})

test("one can be reported, and it is marked for whoever did", async () => {
  const [ann, bob] = [await somebody(), await somebody()]
  const uri = await post("Buy my watches")
  await ann.look()
  ann.connect(offline)
  await assert.rejects(ann.conversations.report(question, uri))
  assert.equal(ann.now().threads[0]!.reported, undefined)

  ann.connect(online)
  await ann.conversations.report(question, uri)
  assert.equal(ann.now().threads[0]!.reported, true)
  await ann.look()
  assert.equal(ann.now().threads[0]!.reported, true)
  await bob.look()
  assert.equal(bob.now().threads[0]!.reported, undefined)
})

test("without a connection it says so, and what was there stays", async () => {
  const ann = await somebody()
  await post("Still here")
  await ann.look()
  ann.connect(offline)
  await ann.look()
  assert.deepEqual([ann.now().state, ann.shown()], ["offline", ["Still here"]])
  ann.connect(online)
  await ann.look()
  assert.deepEqual([ann.now().state, ann.shown()], ["ready", ["Still here"]])
})

test("without Bluesky it says that something is missing", async () => {
  const visitor = await somebody({ isVisitor: true })
  await post("Can you hear me?")
  fake.trouble = (what) => (what.includes("getPosts") ? 500 : undefined)
  await visitor.look()
  assert.deepEqual([visitor.now().state, visitor.shown()], ["partly", []])
  fake.trouble = null
  await visitor.look()
  assert.deepEqual([visitor.now().state, visitor.shown()], ["ready", ["Can you hear me?"]])
})

test("while Bluesky does not say enough, nothing that was there goes away", async () => {
  const ann = await somebody()
  await fill(20)
  await ann.look()
  await ann.more()
  const [third] = ann.now().threads.slice(2)
  const silent = [third!.uri, await post("Something new")]
  fake.trouble = (what) => (what.includes("getPosts") ? 500 : undefined)
  await server.talk.look(silent, { fresh: true })
  await ann.look()
  assert.deepEqual([ann.now().state, ann.shown()], ["partly", numbers(20, 1)])
  // Once it does, whatever is gone by then goes.
  fake.trouble = null
  await server.sql`delete from posts where uri = ${third!.uri}`
  await ann.look()
  assert.deepEqual(
    [ann.now().state, ann.shown().slice(0, 4)],
    ["ready", ["Something new", ...numbers(20, 19), "Number 17"]],
  )
})

test("if some of the older ones are missing, whoever asks hears of it, and can ask once more", async () => {
  const ann = await somebody()
  await fill(20)
  await ann.look()
  const { next } = ann.now()
  const older = await server.sql<{ uri: string }[]>`
    select uri from posts where question_id = ${question} order by posted_at limit 5`
  const uris = older.map(({ uri }) => uri)
  await server.talk.look(uris)
  fake.trouble = (what) => (what.includes("getPosts") ? 500 : undefined)
  await server.talk.look(uris.slice(2, 3), { fresh: true })
  await assert.rejects(ann.more())
  assert.deepEqual(ann.shown(), [...numbers(20, 4), ...numbers(2, 1)])
  assert.equal(ann.now().next, next)
  fake.trouble = null
  await ann.more()
  assert.deepEqual([ann.shown(), ann.now().next], [numbers(20, 1), null])
})

test("whoever is not signed in any more hears of it here, too, and then reads what visitors do", async () => {
  const ann = await somebody()
  const quiet = newDid()
  const labels = [{ src: quiet, val: "!no-unauthenticated" }]
  fake.people.push({ did: quiet, handle: handleOf(quiet), follows: [], labels })
  await post("Anybody?", Date.now() - 1_000)
  await post("Only for members", Date.now(), quiet)
  await ann.look()
  assert.deepEqual(ann.shown(), ["Only for members", "Anybody?"])
  await server.sql`delete from sessions where user_id = ${ann.id}::bigint`
  await ann.look()
  assert.equal(ann.now().state, "offline")
  await until(() => ann.store.connection.signedOut, "the page knows that it is signed out")
  await ann.look()
  assert.deepEqual([ann.now().state, ann.shown(), ann.now().forMembers], ["ready", ["Anybody?"], true])
  await assert.rejects(ann.conversations.report(question, ann.now().threads[0]!.uri))
})

// ---------------------------------------------------------------- how they look

test("every post and everybody who writes one can be found on Bluesky", () => {
  const did = "did:plc:ar7c4by46qjdydhdevvrndac"
  assert.equal(profileOn(did), `https://bsky.app/profile/${did}`)
  assert.equal(postOn(`at://${did}/app.bsky.feed.post/3kabc`), `https://bsky.app/profile/${did}/post/3kabc`)
  assert.equal(siteOf("https://www.example.com/a?b=1"), "example.com")
  assert.equal(siteOf("nowhere"), "nowhere")
})

test("how long ago something was is as short as it can be", () => {
  const now = new Date(2026, 5, 15, 12).getTime()
  const [minute, hour, day] = [60_000, 3_600_000, 86_400_000]
  const cases: [number, string][] = [
    [-5_000, "just now"],
    [59_000, "just now"],
    [minute, "1m ago"],
    [59 * minute, "59m ago"],
    [hour, "1h ago"],
    [23.9 * hour, "23h ago"],
    [day, "1d ago"],
    [6.9 * day, "6d ago"],
    [7 * day, "Jun 8"],
    [200 * day, "Nov 27, 2025"],
  ]
  for (const [since, expected] of cases) assert.equal(ago(now - since, now), expected)
})

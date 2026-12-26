import assert from "node:assert/strict"
import { after, afterEach, before, beforeEach, describe, test } from "node:test"
import { createBluesky } from "../server/bluesky.ts"
import { newCommentId } from "../shared/comments.ts"
import { ago } from "../src/lib/ago.ts"
import { type Bit, bits } from "../src/lib/links.ts"
import { Conversations } from "../src/sync/conversations.ts"
import { startBluesky } from "./bluesky.ts"
import { closeAll, offline, online, browser as openBrowser } from "./browser.ts"
import { addQuestions, handleOf, startServer, type TestServer, until } from "./helpers.ts"

/** What people say about a question, as browsers show it. What the server does is in comments.test.ts. */

let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer
let ids: string[]
let question: string
before(async () => {
  fake = await startBluesky()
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

async function somebody() {
  const { engine, store, account, state } = openBrowser(server.app)
  await account.ready
  fake.people.push({ did: account.did, handle: handleOf(account.did), follows: [] })
  await engine.sync()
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
    say: (body: string, id = newCommentId()) => conversations.write(question, { id, body }),
    look: () => conversations.refresh(question),
    /** What is on the screen, and whether it is still on its way. */
    shown: () => now().comments.map(({ body, sending }) => (sending ? `${body} …` : body)),
  }
}
type Here = Awaited<ReturnType<typeof somebody>>

/** So many, the last one a minute ago and each one before that a minute earlier. */
async function fill({ id }: Here, count: number): Promise<void> {
  await server.sql`
    insert into comments (id, question_id, author_id, body, created_at)
    select md5(${question} || n), ${question}, ${id}::bigint, 'Number ' || n, now() - (${count + 1} - n) * interval '1 minute'
    from generate_series(1, ${count}) n`
}
const numbers = (from: number, to: number) => Array.from({ length: from - to + 1 }, (_, n) => `Number ${from - n}`)

test("what you say is there at once, and then everybody can read it", async () => {
  const [ann, bob] = [await somebody(), await somebody()]
  assert.equal(ann.now().state, "loading")
  let isOut = false
  ann.connect(async (_path, _init, go) => {
    await until(() => isOut, "it may go out")
    return go()
  })
  const said = ann.say("I was there.")
  assert.deepEqual(ann.shown(), ["I was there. …"])
  assert.equal(ann.now().comments[0]!.by.did, ann.did)
  isOut = true
  assert.equal(await said, null)
  assert.deepEqual(ann.shown(), ["I was there."])
  await bob.look()
  assert.deepEqual([bob.now().state, bob.shown()], ["ready", ["I was there."]])
})

describe("what doesn’t go out", () => {
  test("goes back, and can be sent again", async () => {
    const ann = await somebody()
    const id = newCommentId()
    ann.connect(offline)
    assert.equal(await ann.say("Hello?", id), "offline")
    assert.deepEqual([ann.now().state, ann.shown()], ["offline", []])
    ann.connect(online)
    assert.equal(await ann.say("Hello?", id), null)
    assert.deepEqual(ann.shown(), ["Hello?"])
  })

  test("may have got there all the same, and then it is not there twice", async () => {
    const ann = await somebody()
    ann.connect(async (_path, init, go) => {
      const reply = await go()
      if (init.method === "POST") throw new TypeError("Nobody hears of it")
      return reply
    })
    assert.equal(await ann.say("Hello!"), null)
    assert.deepEqual(ann.shown(), ["Hello!"])

    // This time, nobody can find out.
    const id = newCommentId()
    ann.connect(async (_path, _init, go) => {
      await go()
      throw new TypeError("Nobody hears of it")
    })
    assert.equal(await ann.say("Hello again!", id), "offline")
    assert.deepEqual(ann.shown(), ["Hello!"])
    ann.connect(online)
    assert.equal(await ann.say("Hello again!", id), null)
    await ann.look()
    assert.deepEqual(ann.shown(), ["Hello again!", "Hello!"])
  })

  test("says why", async () => {
    const ann = await somebody()
    assert.equal(await ann.say("a".repeat(501)), "long")
    ann.connect(async (_path, init, go) => (init.method === "POST" ? new Response(null, { status: 429 }) : go()))
    assert.equal(await ann.say("One more"), "limit")
    ann.connect(online)
    await server.sql`update questions set status = 'hidden' where id = ${question}`
    assert.equal(await ann.say("Too late"), "gone")
    assert.deepEqual(ann.shown(), [])
  })
})

test("a reply from before something you have just done changes nothing about it", async () => {
  const [ann, bob] = [await somebody(), await somebody()]
  await bob.say("Mine is first.")
  let [isAnswered, isHere] = [false, false]
  ann.connect(async (_path, init, go) => {
    const reply = await go()
    if (init.method !== undefined || isAnswered) return reply
    isAnswered = true
    await until(() => isHere, "it may arrive")
    return reply
  })
  const looking = ann.look()
  await until(() => isAnswered, "the server has answered")
  assert.equal(await ann.say("Mine is second."), null)
  isHere = true
  await looking
  await until(() => ann.now().state === "ready", "it knows all of them")
  assert.deepEqual(ann.shown(), ["Mine is second.", "Mine is first."])
})

describe("older ones", () => {
  test("come if you ask for them, and stay when there are new ones", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    await fill(bob, 120)
    await ann.look()
    assert.deepEqual(ann.shown(), numbers(120, 71))
    await ann.conversations.more(question)
    assert.deepEqual(ann.shown(), numbers(120, 21))

    assert.equal(await bob.say("Something new"), null)
    await ann.look()
    assert.deepEqual(ann.shown(), ["Something new", ...numbers(120, 21)])
    await ann.conversations.more(question)
    assert.deepEqual(ann.shown(), ["Something new", ...numbers(120, 1)])
    assert.equal(ann.now().next, null)
    await ann.conversations.more(question)
    await ann.look()
    assert.deepEqual(ann.shown(), ["Something new", ...numbers(120, 1)])
  })

  test("begin anew if so many are new that some in between are missing", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    await fill(bob, 60)
    await ann.look()
    await ann.conversations.more(question)
    assert.equal(ann.shown().length, 60)
    await server.sql`update comments set created_at = created_at - interval '1 day' where question_id = ${question}`
    await server.sql`
      insert into comments (id, question_id, author_id, body, created_at)
      select md5(${question} || 'new' || n), ${question}, ${bob.id}::bigint, 'New', now() - n * interval '1 second'
      from generate_series(1, 70) n`
    await ann.look()
    assert.deepEqual(new Set(ann.shown()), new Set(["New"]))
    await ann.conversations.more(question)
    await ann.conversations.more(question)
    assert.equal(ann.shown().length, 130)
    assert.equal(new Set(ann.now().comments.map(({ id }) => id)).size, 130)
  })

  test("that don’t come leave everything as it is", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    await fill(bob, 60)
    await ann.look()
    ann.connect(offline)
    await assert.rejects(ann.conversations.more(question))
    assert.deepEqual(ann.shown(), numbers(60, 11))
    ann.connect(online)
    await ann.conversations.more(question)
    assert.deepEqual(ann.shown(), numbers(60, 1))
  })
})

test("one of your own can be deleted, and the others reported", async () => {
  const [ann, bob] = [await somebody(), await somebody()]
  await bob.say("Buy my watches")
  await ann.say("Never mind")
  await ann.look()
  const [mine, theirs] = ann.now().comments
  ann.connect(offline)
  await assert.rejects(ann.conversations.remove(question, mine!.id))
  await assert.rejects(ann.conversations.report(question, theirs!.id))
  assert.deepEqual(ann.shown(), ["Never mind", "Buy my watches"])

  ann.connect(online)
  await ann.conversations.remove(question, mine!.id)
  await ann.conversations.report(question, theirs!.id)
  const [left, ...rest] = ann.now().comments
  assert.deepEqual([left!.id, left!.reported, rest], [theirs!.id, true, []])
  await bob.look()
  assert.deepEqual(
    bob.now().comments.map(({ body, reported }) => [body, reported]),
    [["Buy my watches", undefined]],
  )
})

test("without a connection, or without Bluesky, it says so, and what was there stays", async () => {
  const [ann, bob] = [await somebody(), await somebody()]
  await bob.say("Still here")
  await ann.look()
  ann.connect(offline)
  await ann.look()
  assert.deepEqual([ann.now().state, ann.shown()], ["offline", ["Still here"]])
  ann.connect(online)
  await ann.look()
  assert.equal(ann.now().state, "ready")
})

test("whoever is not signed in any more hears of it here, too", async () => {
  const ann = await somebody()
  await server.sql`delete from sessions where user_id = ${ann.id}::bigint`
  assert.equal(await ann.say("Anybody?"), "offline")
  await until(() => ann.store.connection.signedOut, "the page knows that it is signed out")
  assert.deepEqual(ann.shown(), [])
})

// ---------------------------------------------------------------- how they look

test("addresses are links that say where they lead", () => {
  const link = (url: string, label: string): Bit => ({ url, label })
  const cases: [string, Bit[]][] = [
    [
      "No link here. Not even example.com or ftp://example.com",
      ["No link here. Not even example.com or ftp://example.com"],
    ],
    ["See https://example.com.", ["See ", link("https://example.com/", "example.com"), "."]],
    ["(https://www.example.com/a?b=1)!", ["(", link("https://www.example.com/a?b=1", "example.com/a?b=1"), ")!"]],
    [
      "HTTPS://en.wikipedia.org/wiki/Coherence_(physics), no?",
      [link("https://en.wikipedia.org/wiki/Coherence_(physics)", "en.wikipedia.org/wiki/Coherence_(physics)"), ", no?"],
    ],
    // The first letter is Cyrillic.
    ["https://\u0430pple.com", [link("https://xn--pple-43d.com/", "xn--pple-43d.com")]],
    // This leads to evil.example, whatever it says first.
    ["https://bsky.app@evil.example/x", ["https://bsky.app@evil.example/x"]],
    ["https:// and http://", ["https:// and http://"]],
    [
      `https://example.com/${"a".repeat(60)}`,
      [link(`https://example.com/${"a".repeat(60)}`, `example.com/${"a".repeat(31)}…`)],
    ],
    ["javascript:alert(1) data:text/html,x", ["javascript:alert(1) data:text/html,x"]],
    ['https://example.com/"onmouseover="x', [link("https://example.com/", "example.com"), '"onmouseover="x']],
  ]
  for (const [text, expected] of cases) assert.deepEqual(bits(text), expected, text)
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

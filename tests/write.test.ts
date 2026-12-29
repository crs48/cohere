import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import { after, before, beforeEach, describe, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import type { Hono } from "hono"
import { type Bluesky, createBluesky } from "../server/bluesky.ts"
import { createPictures } from "../server/pictures.ts"
import { createBlocks } from "../server/profiles.ts"
import { hostsOf } from "../server/record.ts"
import { createTalk, MOST_A_DAY } from "../server/talk.ts"
import { createWriter } from "../server/write.ts"
import { MOST_LETTERS, type Post, type TalkResponse, type WriteReply, type WriteRequest } from "../shared/talk.ts"
import { type FakePost, type Somebody, startBluesky } from "./bluesky.ts"
import {
  addQuestions,
  allowPosting,
  countMismatches,
  handleOf,
  headersOf,
  newDid,
  ORIGIN,
  type SignedIn,
  signIn,
  startServer,
  type TestServer,
  until,
} from "./helpers.ts"

/** Writing posts and answers on Bluesky from here: what is sent, what is refused, and that nothing is sent twice. */

const POST = "app.bsky.feed.post"
const PICTURE = new Uint8Array(Buffer.from("\x89PNG, or what passes for a picture of a question here"))

let fake: Awaited<ReturnType<typeof startBluesky>>
let bluesky: Bluesky
let server: TestServer
/** Two servers side by side, as during every deployment. */
let app: Hono
let second: Hono
let ids: string[]
/** What becomes of the drawing of a question. Each test can say. */
let render: () => Promise<Uint8Array<ArrayBuffer>>
const renderPicture = () => render()

before(async () => {
  fake = await startBluesky()
  bluesky = createBluesky(fake.url, { retryMs: 1 })
  server = await startServer({ bluesky })
  ids = await addQuestions(server.sql, 80, "write")
  app = server.another({ posting: server.posting(), renderPicture })
  second = server.another({ posting: server.posting(), renderPicture })
  server.talk.start()
  await until(() => fake.listeners === 1, "it listens")
})
after(async () => {
  await server.close()
  await fake.close()
})
beforeEach(async () => {
  await server.sql`delete from users`
  await server.sql`truncate posts cascade`
  await server.sql`truncate kept_out, posting, posting_asks, written`
  fake.people.length = fake.log.length = fake.heard.length = fake.written.length = fake.revoked.length = 0
  fake.posts.clear()
  fake.blobs.clear()
  fake.grants.clear()
  fake.trouble = null
  fake.slow = 0
  render = async () => PICTURE
})

let asked = 0
/** A question that no test before this one has said anything about. */
function question(): string {
  // The last one is kept for knowing when everything has been heard.
  assert.ok(asked < ids.length - 1, "there are questions left")
  return ids[asked++]!
}
const page = (id: string) => `${ORIGIN}/q/${id}`
const newKey = () => randomBytes(12).toString("base64url")
const said = ({ words }: Post) => words.map((part) => (typeof part === "string" ? part : part[0])).join("")

/** What a page asks about the conversations, for whoever is signed in. */
function reading(account: SignedIn | null) {
  const request = (path: string, body?: unknown, at = app) =>
    at.request(`/api/talk/${path}`, {
      headers: { ...headersOf(account), ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    })
  return {
    request,
    read: async (id: string, at = app): Promise<TalkResponse> => {
      const response = await request(id, undefined, at)
      assert.equal(response.status, 200)
      return (await response.json()) as TalkResponse
    },
    /** What the page hears when it sends a post. Every try has a key of its own, unless it says which. */
    write: async (id: string, draft: Partial<WriteRequest>, at = app): Promise<WriteReply> => {
      const response = await request(`${id}/post`, { key: newKey(), ...draft }, at)
      assert.equal(response.status, 200)
      return (await response.json()) as WriteReply
    },
  }
}
const visitor = () => reading(null)

/** Somebody with an account at Bluesky, who has never been here. */
function someone(about: Partial<Somebody> = {}) {
  const did = newDid()
  const there: Somebody = { did, handle: handleOf(did), follows: [], ...about }
  fake.people.push(there)
  return {
    did,
    there,
    /** Posts something over at Bluesky: about a question if it links to its page. */
    posts: (text: string, says: Parameters<typeof fake.post>[2] = {}) => fake.post(did, text, says),
  }
}

/** Somebody who has signed in here. */
async function somebody(about: Partial<Somebody> = {}) {
  const other = someone(about)
  const account = signIn(server.sql, { did: other.did })
  await account.ready
  const allow = (how?: Parameters<typeof allowPosting>[3]) => allowPosting(app, fake, account, how)
  return { ...other, ...account, ...reading(account), allow }
}

/** And somebody who has said yes at Bluesky to posts that are written from here. */
async function writer(about: Partial<Somebody> = {}) {
  const one = await somebody(about)
  assert.equal((await one.allow()).news, "ready")
  return one
}

/** It has worked: what the page got back. */
function written(reply: WriteReply): Extract<WriteReply, { post: Post }> {
  assert.ok("post" in reply, JSON.stringify(reply))
  return reply
}
const count = async (id: string) =>
  (await server.sql<{ posts: number }[]>`select posts from question_stats where question_id = ${id}`)[0]?.posts ?? 0
const there = (id: string, posts: number) =>
  until(async () => (await count(id)) === posts, `there are ${posts} about ${id}`)
const rows = async (table: "posting" | "written") => (await server.sql`select from ${server.sql(table)}`).length
/** What a post that begins a thread has on its card. */
const cardOf = ({ record }: FakePost) =>
  (record.embed as { external: { uri: string; thumb?: { ref: { $link: string }; size: number } } }).external
/** What Bluesky was asked to do for somebody, in order. */
const asks = () => fake.log.filter((what) => ["uploadBlob", "createRecord", "getRecord", "refresh"].includes(what))
/** Until everything that has been posted so far has been heard. */
async function heard(): Promise<void> {
  const last = someone()
  last.posts("That was all.", { link: page(ids.at(-1)!) })
  const isThere = async () => (await server.sql`select from posts where author = ${last.did}`).length === 1
  await until(isThere, "everything has been heard")
}

describe("a new thread", () => {
  test("is their own words and nothing else, with a card that leads to the question", async () => {
    const ann = await writer()
    const id = question()
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"
    const text = `  It runs in the family ${family}: see https://example.com/a?b=1, and (https://example.org/x).\n`
    const from = Date.now()
    const { post, root } = written(await ann.write(id, { text, lang: "en-GB" }))

    assert.equal(fake.written.length, 1)
    const { uri, did, record } = fake.written[0]!
    assert.match(uri, new RegExp(`^at://${ann.did}/app\\.bsky\\.feed\\.post/[2-7a-j][2-7a-z]{12}$`))
    assert.equal(did, ann.did)
    type Facet = { index: { byteStart: number; byteEnd: number }; features: unknown[] }
    const { createdAt, facets, embed, ...rest } = record as typeof record & { facets: Facet[] }
    assert.deepEqual(rest, { $type: POST, text: text.trim(), langs: ["en-GB"] }, "nothing is added to what they wrote")
    assert.ok(Date.parse(createdAt) >= from && Date.parse(createdAt) <= Date.now())

    // Bluesky counts in bytes, and to a computer that family is eighteen of them.
    const bytes = Buffer.from(text.trim())
    const link = (uri: string) => [uri, [{ $type: "app.bsky.richtext.facet#link", uri }]]
    assert.deepEqual(
      facets.map(({ index, features }) => [bytes.subarray(index.byteStart, index.byteEnd).toString(), features]),
      [link("https://example.com/a?b=1"), link("https://example.org/x")],
    )
    assert.equal(facets[0]!.index.byteStart, "It runs in the family ".length + 18 + ": see ".length)

    const { thumb, ...card } = (embed as { external: Record<string, unknown> & { thumb: { ref: { $link: string } } } })
      .external
    assert.equal((embed as { $type: string }).$type, "app.bsky.embed.external")
    assert.deepEqual(card, {
      uri: `${ORIGIN}/q/${id}`,
      title: `Is this ${id} a question?`,
      description: "Agree, disagree or pass? Answer to see where everyone stands.",
    })
    assert.deepEqual(thumb, { $type: "blob", ref: thumb.ref, mimeType: "image/png", size: PICTURE.length })
    const picture = fake.blobs.get(thumb.ref.$link)!
    assert.deepEqual([picture.did, picture.type, [...picture.bytes]], [ann.did, "image/png", [...PICTURE]])
    assert.deepEqual(asks(), ["uploadBlob", "createRecord"])

    // The server makes a note of which post it was, and never of what it says: that comes from Bluesky, like any other.
    const [note] = await server.sql`select * from written`
    assert.deepEqual(Object.keys(note!).sort(), ["cid", "created_at", "did", "key", "rkey", "root"])
    assert.deepEqual([note!.rkey, note!.cid, note!.root], [uri.split("/").at(-1), fake.cid(uri), null])
    assert.ok(!JSON.stringify(await server.sql`select * from posts`).includes("family"))

    // What the page gets back is the post, the way it is shown in the list.
    assert.equal(root, null)
    const { at, words, ...shown } = post
    const by = { did: ann.did, handle: ann.there.handle, name: null, avatar: null }
    assert.deepEqual(shown, { uri, by, here: true, lang: "en-GB", likes: 0 })
    assert.equal(at, Date.parse(createdAt))
    assert.equal(said(post), text.trim())
    assert.deepEqual(
      words.filter((part) => typeof part !== "string").map((part) => part[1]),
      ["https://example.com/a?b=1", "https://example.org/x"],
    )
  })

  test("about a spicy question does not show its words to people who never chose to see them", async () => {
    const ann = await writer()
    const id = question()
    await server.sql`update questions set spicy = true where id = ${id}`
    written(await ann.write(id, { text: "Yes." }))
    const { thumb, ...card } = cardOf(fake.written[0]!) as Record<string, unknown>
    assert.equal(thumb, undefined)
    assert.deepEqual([card.uri, card.title], [page(id), "Spicy question"])
    assert.ok(!JSON.stringify(fake.written[0]!.record).includes(`Is this ${id}`))
    assert.deepEqual(asks(), ["createRecord"])
  })

  test("goes without the picture if that cannot be had, and is written all the same", async () => {
    const ann = await writer()
    render = async () => Promise.reject(new Error("No picture today"))
    written(await ann.write(question(), { text: "One." }))
    // Bluesky takes a post only if what comes with it is smaller than this.
    render = async () => new Uint8Array(1_000_000)
    written(await ann.write(question(), { text: "Two." }))
    assert.deepEqual(asks(), ["createRecord", "createRecord"], "neither of them was even sent")

    render = async () => new Uint8Array(999_999).fill(7)
    written(await ann.write(question(), { text: "Three." }))
    render = async () => PICTURE
    fake.trouble = (what) => (what === "uploadBlob" ? 500 : undefined)
    written(await ann.write(question(), { text: "Four." }))
    fake.trouble = null

    assert.deepEqual(
      fake.written.map((post) => cardOf(post).thumb?.size),
      [undefined, undefined, 999_999, undefined],
    )
    assert.deepEqual(
      fake.written.map((post) => cardOf(post).uri),
      ids.slice(asked - 4, asked).map(page),
      "the card is there in any case",
    )
  })

  test("cannot be empty, or longer than Bluesky lets a post be", async () => {
    const ann = await writer()
    const id = question()
    for (const text of ["", "  \n\t "]) assert.deepEqual(await ann.write(id, { text }), { problem: "empty" })
    assert.deepEqual(await ann.write(id, { text: "a".repeat(MOST_LETTERS + 1) }), { problem: "too-long" })
    // Three hundred letters to whoever reads them, but far more bytes than Bluesky takes.
    const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"
    assert.deepEqual(await ann.write(id, { text: family.repeat(MOST_LETTERS) }), { problem: "too-long" })
    assert.deepEqual([fake.written.length, asks(), await rows("written")], [0, [], 0])

    // A flag is one letter, whatever a computer makes of it. What is around the text does not count.
    const flags = "\u{1F1E9}\u{1F1EA}".repeat(MOST_LETTERS)
    assert.equal(flags.length, 4 * MOST_LETTERS)
    written(await ann.write(id, { text: `\n ${flags}  ` }))
    assert.equal(fake.written[0]!.record.text, flags)
  })

  test("says what it is written in only if the browser names a language", async () => {
    const ann = await writer()
    for (const lang of ["pt-BR", "de", undefined, "", "not a language"])
      written(await ann.write(question(), { text: "Olá.", lang }))
    assert.deepEqual(
      fake.written.map(({ record }) => record.langs),
      [["pt-BR"], ["de"], undefined, undefined, undefined],
    )
    // Bluesky refuses a whole post for a tag that only looks like one. Then the post goes without.
    const ben = await writer()
    for (const lang of ["zh-Hant-TW", "en-12", "en-us-ab", "xx-99"])
      written(await ben.write(question(), { text: "Hello.", lang }))
    assert.deepEqual(
      fake.written.slice(5).map(({ record }) => record.langs),
      [["zh-Hant-TW"], undefined, undefined, undefined],
    )
  })

  test("never has half a character in it: what is left of one is sent as the sign for that", async () => {
    const ann = await writer()
    // Half of a pair, as a page leaves it behind that cuts a text in the wrong place. Bluesky takes no such text.
    const { post } = written(await ann.write(question(), { text: "Half \ud83d of it, and https://example.com/a." }))
    const { record } = fake.written[0]!
    const { text, facets } = record as typeof record & { facets: { index: { byteStart: number } }[] }
    assert.equal(text, "Half \ufffd of it, and https://example.com/a.")
    assert.equal(said(post), text)
    assert.equal(facets[0]!.index.byteStart, Buffer.byteLength("Half \ufffd of it, and "))
  })

  test("is not taken from just anybody, or in just any shape", async () => {
    const ann = await writer()
    const id = question()
    const send = (body: unknown, more: Record<string, string> = {}, path = `/api/talk/${id}/post`) =>
      app.request(path, {
        method: "POST",
        headers: { ...headersOf(ann), "content-type": "application/json", ...more },
        body: typeof body === "string" ? body : JSON.stringify(body),
      })
    const key = newKey()
    assert.equal((await visitor().request(`${id}/post`, { key, text: "Hello." })).status, 401)
    assert.equal((await send({ key, text: "Hello." }, { "content-type": "text/plain" })).status, 415)
    const wrong = [
      { text: "No key." },
      { key: "too short", text: "Hello." },
      { key: "with spaces, and more of them", text: "Hello." },
      { key, text: 7 },
      { key },
      { key, text: "Hello.", parent: "https://bsky.app/profile/somebody/post/3k" },
      { key, text: "x".repeat(10_001) },
      "no JSON",
    ]
    for (const body of wrong) assert.equal((await send(body)).status, 400, JSON.stringify(body).slice(0, 80))
    assert.equal((await send({ key, text: "Hello." }, {}, "/api/talk/no/post")).status, 400)
    assert.equal((await send({ key, text: "x".repeat(20_000) })).status, 413)
    assert.deepEqual([fake.written.length, asks()], [0, []])
  })
})

describe("an answer", () => {
  test("says which post it answers and where its thread begins, by the names Bluesky has for them", async () => {
    const [ann, ben, cat] = [someone(), someone(), await writer()]
    const id = question()
    const top = ann.posts("What do you all think?", { link: page(id) })
    const first = ben.posts("I am not sure.", { answers: top })
    await there(id, 2)
    const named = (uri: string) => ({ uri, cid: fake.cid(uri) })

    const one = written(await cat.write(id, { text: "Why not? See https://example.com/why.", parent: first }))
    const { uri, record } = fake.written[0]!
    assert.deepEqual(record.reply, { root: named(top), parent: named(first) })
    assert.deepEqual(Object.keys(record).sort(), ["$type", "createdAt", "facets", "reply", "text"], "and no card")
    assert.equal(record.text, "Why not? See https://example.com/why.")
    assert.deepEqual([one.post.uri, one.post.parent, one.root], [uri, first, top])
    assert.deepEqual(asks(), ["createRecord"])

    // Below the first post of a thread, both are that one.
    const two = written(await cat.write(id, { text: "I think so.", parent: top }))
    assert.deepEqual(fake.written[1]!.record.reply, { root: named(top), parent: named(top) })
    assert.deepEqual([two.post.parent, two.root], [top, top])

    // And an answer to what they have just written themselves.
    const three = written(await cat.write(id, { text: "And another thing.", parent: uri }))
    assert.deepEqual(fake.written[2]!.record.reply, { root: named(top), parent: named(uri) })
    assert.deepEqual([three.post.parent, three.root], [uri, top])

    await there(id, 5)
    const [thread] = (await cat.read(id)).threads
    assert.deepEqual(
      thread!.replies.map((reply) => [reply.uri, reply.parent]),
      [
        [first, top],
        [uri, first],
        [two.post.uri, top],
        [three.post.uri, uri],
      ],
    )
    assert.equal(thread!.parent, undefined)
  })

  test("in a thread that begins further up on Bluesky says where it begins there", async () => {
    const [ann, ben, cat] = [someone(), someone(), await writer()]
    const id = question()
    // Nobody here knows the first one: it is not about the question.
    const above = ann.posts("Nothing to do with it.")
    const top = ben.posts("But this is.", { answers: above, link: page(id) })
    await there(id, 1)
    const { post, root } = written(await cat.write(id, { text: "So it is.", parent: top }))
    assert.deepEqual(fake.written[0]!.record.reply, {
      root: { uri: above, cid: fake.cid(above) },
      parent: { uri: top, cid: fake.cid(top) },
    })
    assert.deepEqual([post.parent, root], [top, top], "here the thread begins where it is about the question")

    // Who may answer in it is for whoever began it to say, and that is the one up there.
    fake.posts.get(above)!.allow = []
    assert.deepEqual(await cat.write(id, { text: "And more.", parent: top }), { problem: "closed" })
    // If that one is gone, nobody can tell, and Bluesky would not show the answer in its place.
    fake.posts.delete(above)
    assert.deepEqual(await cat.write(id, { text: "And more.", parent: top }), { problem: "gone" })
    assert.equal(fake.written.length, 1)
  })

  test("cannot be written where there is nothing to answer, or not any more: gone", async () => {
    const [ann, ben, cat] = [someone(), someone(), await writer()]
    const [id, other] = [question(), question()]
    const top = ann.posts("A thread.", { link: page(id) })
    const answer = ben.posts("An answer.", { answers: top })
    const elsewhere = ann.posts("About another question.", { link: page(other) })
    const unrelated = ann.posts("About nothing here.")
    await there(id, 2)
    await there(other, 1)
    const to = (parent: string, about = id) => cat.write(about, { text: "Me too.", parent })
    const gone = async (parent: string, why: string, about = id) =>
      assert.deepEqual(await to(parent, about), { problem: "gone" }, why)
    const set = (uri: string, to: { status?: string; away?: boolean }) => server.sql`
      update posts set status = ${to.status ?? "live"}, away_since = ${to.away ? new Date() : null} where uri = ${uri}`

    await gone(unrelated, "nobody here has heard of it")
    await gone(`at://${ann.did}/${POST}/3kaaaaaaaaaaa`, "there is no such post")
    await gone(elsewhere, "it is about another question")
    await gone(answer, "it is about another question", other)

    for (const [uri, what] of [
      [answer, "it"],
      [top, "the post that its thread begins with"],
    ] as const) {
      await set(uri, { status: "held" })
      await gone(answer, `${what} has been reported, and nobody sees it for now`)
      await set(uri, { status: "hidden" })
      await gone(answer, `an owner has taken ${what} away`)
      await set(uri, { away: true })
      await gone(answer, `Bluesky does not show ${what} any more`)
      await set(uri, {})
    }

    fake.posts.get(top)!.hides = [answer]
    await gone(answer, "whoever began the thread has hidden it")
    fake.posts.get(top)!.hides = undefined
    fake.posts.get(answer)!.unseen = true
    await gone(answer, "Bluesky has stopped showing it a moment ago, and nobody here has noticed yet")
    fake.posts.get(answer)!.unseen = false

    await server.sql`update questions set status = 'hidden' where id = ${id}`
    await gone(answer, "the question is gone")
    assert.deepEqual(await cat.write(id, { text: "A thread of my own." }), { problem: "gone" })
    assert.deepEqual(await cat.write("write-999", { text: "A thread of my own." }), { problem: "gone" })
    await server.sql`update questions set status = 'live' where id = ${id}`

    assert.deepEqual([fake.written.length, asks(), await rows("written")], [0, [], 0])
    written(await to(answer))
  })

  test("cannot be written below a post whose author has nothing to do with the thread's: gone", async () => {
    const [ann, cat] = [someone(), await writer()]
    const ben = someone({ blocks: [ann.did] })
    const id = question()
    const top = ann.posts("A thread.", { link: page(id) })
    // Bluesky shows this to nobody in that thread, and neither does the list here.
    const answer = ben.posts("An answer.", { answers: top })
    await there(id, 2)
    assert.deepEqual((await cat.read(id)).threads[0]!.replies, [])
    assert.deepEqual(await cat.write(id, { text: "Me too.", parent: answer }), { problem: "gone" })
    assert.equal(fake.written.length, 0)
  })

  test("cannot be written where one of the two blocks the other: closed", async () => {
    const [ann, eve] = [someone(), someone()]
    const cat = await writer({ blocks: [eve.did] })
    const dan = someone({ blocks: [cat.did] })
    const id = question()
    const top = ann.posts("A thread.", { link: page(id) })
    const byDan = dan.posts("Dan blocks Cat.", { answers: top })
    const byEve = eve.posts("Cat blocks Eve.", { answers: top })
    const theirs = dan.posts("A thread that Dan began.", { link: page(id) })
    const below = ann.posts("Ann answers Dan.", { answers: theirs })
    await there(id, 5)
    const to = (parent: string) => cat.write(id, { text: "May I?", parent })
    assert.deepEqual(await to(byDan), { problem: "closed" }, "whoever wrote it blocks them")
    assert.deepEqual(await to(byEve), { problem: "closed" }, "they block whoever wrote it")
    assert.deepEqual(await to(below), { problem: "closed" }, "whoever began the thread blocks them")
    assert.deepEqual([fake.written.length, asks()], [0, []])
    written(await to(top))
  })

  /**
   * A thread that begins further up on Bluesky, with a post that is not about the question. Here it begins with the
   * answer to that, and somebody has answered below it.
   */
  async function furtherUp(blocking: "first" | "top" | "nobody" = "nobody") {
    const cat = await writer()
    const ann = someone(blocking === "first" ? { blocks: [cat.did] } : {})
    const ben = someone(blocking === "top" ? { blocks: [cat.did] } : {})
    const id = question()
    const first = ann.posts("Nothing to do with it.")
    const top = ben.posts("But this is.", { answers: first, link: page(id) })
    await there(id, 1)
    const below = someone().posts("An answer to that.", { answers: top })
    await there(id, 2)
    return { cat, ben, id, first, below }
  }

  test("cannot be written where whoever began the thread blocks them, here or further up on Bluesky: closed", async () => {
    for (const blocking of ["first", "top"] as const) {
      const { cat, id, below } = await furtherUp(blocking)
      assert.deepEqual(await cat.write(id, { text: "May I?", parent: below }), { problem: "closed" }, blocking)
    }
    assert.deepEqual([fake.written.length, asks()], [0, []])
    const { cat, id, below } = await furtherUp()
    written(await cat.write(id, { text: "May I?", parent: below }))
  })

  test("cannot be written while Bluesky does not say who blocks whom: then nobody knows who would see it", async () => {
    const { cat, ben, id, below } = await furtherUp()
    const to = () => cat.write(id, { text: "May I?", parent: below })
    // Each of the two questions fails on its own here, so that the other one could not be what holds the post back.
    fake.trouble = (what) => (what === `getRelationships ${cat.did}` ? 500 : undefined)
    assert.deepEqual(await to(), { problem: "unreachable" }, "whether one of them blocks whoever writes")
    // And the two above: what one of them has written below a post of the other is for nobody.
    fake.trouble = (what) => (what === `getRelationships ${ben.did}` ? 500 : undefined)
    assert.deepEqual(await to(), { problem: "unreachable" }, "whether the two above block each other")
    assert.deepEqual([fake.written.length, asks(), await rows("written")], [0, [], 0])
    fake.trouble = null
    written(await to())
  })

  test("cannot be written below what Bluesky would not show in its thread: gone", async () => {
    // Whoever began the thread on Bluesky, further up, has hidden the post.
    const { cat, id, first, below } = await furtherUp()
    fake.posts.get(first)!.hides = [below]
    assert.deepEqual(await cat.write(id, { text: "Me too.", parent: below }), { problem: "gone" })

    // An answer that does not say where its thread begins. No answer to it could say so either.
    const [ann, ben] = [someone(), someone()]
    const other = question()
    const top = ann.posts("A thread.", { link: page(other) })
    await there(other, 1)
    const odd = ben.posts("Below it, somehow.", { record: { reply: { parent: { uri: top, cid: fake.cid(top) } } } })
    await there(other, 2)
    assert.deepEqual(await cat.write(other, { text: "Me too.", parent: odd }), { problem: "gone" })

    // A thread that begins with a quote, and whoever is quoted has taken that back a moment ago. Nobody here has
    // noticed yet, and with the quote it has lost all that it had to do with the question.
    const third = question()
    const quoted = ann.posts("I say so.", { link: page(third) })
    const quote = ben.posts("They say so!", { quotes: quoted })
    await there(third, 2)
    fake.posts.get(quote)!.detached = true
    assert.deepEqual(await cat.write(third, { text: "So they do.", parent: quote }), { problem: "gone" })
    assert.deepEqual([fake.written.length, asks(), await rows("written")], [0, [], 0])

    // One that is about the question in its own words stays, and can be answered.
    const own = ben.posts("And so do I.", {
      link: page(third),
      record: { embed: { $type: "app.bsky.embed.record", record: { uri: quoted } } },
    })
    fake.posts.get(own)!.detached = true
    await there(third, 3)
    written(await cat.write(third, { text: "So you do.", parent: own }))
  })

  test("cannot be written where whoever began the thread has said who may answer: closed", async () => {
    const [ann, ben, cat] = [await writer(), someone(), await writer()]
    const id = question()
    const forNobody = ann.posts("Nobody may answer.", { link: page(id), allow: [] })
    const forSome = ann.posts("Whom I follow.", { link: page(id), allow: [{ $type: `${POST}#followingRule` }] })
    const below = ben.posts("An answer from before.", { answers: forSome })
    // That record is there for hidden answers as well, and then it says nothing about who may answer.
    const forAll = ann.posts("Anybody.", { link: page(id), hides: [] })
    await there(id, 4)
    for (const parent of [forNobody, forSome, below])
      assert.deepEqual(await cat.write(id, { text: "May I?", parent }), { problem: "closed" })
    assert.equal(fake.written.length, 0)
    // Who is meant, only Bluesky can tell. But whoever began it can always answer.
    written(await ann.write(id, { text: "I may.", parent: forNobody }))
    written(await ann.write(id, { text: "And here.", parent: below }))
    written(await cat.write(id, { text: "And so may I, here.", parent: forAll }))
    assert.equal(fake.written.length, 3)
  })
})

describe("nobody writes from here", () => {
  test("who is kept out of the conversations", async () => {
    const [ann, cat] = [someone(), await writer()]
    const id = question()
    const top = ann.posts("A thread.", { link: page(id) })
    await there(id, 1)
    await server.sql`insert into kept_out (did) values (${cat.did})`
    assert.deepEqual(await cat.write(id, { text: "Let me in." }), { problem: "off" })
    assert.deepEqual(await cat.write(id, { text: "Let me in.", parent: top }), { problem: "off" })
    assert.deepEqual([fake.written.length, asks()], [0, []])
  })

  test("where nothing can be sealed, or under another name of the site", async () => {
    const cat = await writer()
    const id = question()
    assert.deepEqual(await cat.write(id, { text: "Hello?" }, server.app), { problem: "off" })

    const both = server.another({ posting: server.posting(), others: ["http://old.cohere.test"], renderPicture })
    const send = (site: string) =>
      both.request(`${site}/api/talk/${id}/post`, {
        method: "POST",
        headers: { ...headersOf(cat), "content-type": "application/json" },
        body: JSON.stringify({ key: newKey(), text: "Hello?" }),
      })
    assert.deepEqual(await (await send("http://old.cohere.test")).json(), { problem: "off" })
    assert.equal(fake.written.length, 0)
    written((await (await send(ORIGIN)).json()) as WriteReply)
  })

  test("before Bluesky has asked them, or after they have taken their yes back", async () => {
    const cat = await somebody()
    const id = question()
    assert.deepEqual(await cat.write(id, { text: "Hello." }), { problem: "ask" })
    assert.equal((await cat.allow()).news, "ready")
    const { post } = written(await cat.write(id, { text: "Hello." }))

    const stop = { method: "POST", headers: { ...headersOf(cat), "content-type": "application/json" }, body: "{}" }
    assert.equal((await app.request("/api/posting/stop", stop)).status, 200)
    assert.deepEqual(await cat.write(id, { text: "Hello again." }), { problem: "ask" })

    // Over at Bluesky, in the settings there. Here nobody knows until it is tried.
    for (const parent of [undefined, post.uri]) {
      assert.equal((await cat.allow()).news, "ready")
      fake.grants.clear()
      assert.deepEqual(await cat.write(id, { text: "Hello again.", parent }, second), { problem: "ask" })
      assert.deepEqual([await rows("posting"), await rows("written")], [0, 1], "and what was kept is gone")
    }
    assert.equal(fake.written.length, 1)
  })

  test("what they have not allowed: Bluesky has to ask them again", async () => {
    const cat = await writer()
    const id = question()
    // A server that has changed its mind about what the yes covers.
    const [grant] = fake.grants.values()
    grant!.scope = `atproto repo:${POST}?action=create`
    written(await cat.write(id, { text: "Without the picture, then." }))
    assert.equal(cardOf(fake.written[0]!).thumb, undefined)

    grant!.scope = "atproto blob:image/png"
    assert.deepEqual(await cat.write(id, { text: "May I?" }), { problem: "ask" })
    assert.deepEqual(
      [fake.written.length, await rows("posting"), await rows("written"), fake.grants.size],
      [1, 0, 1, 0],
    )
    assert.equal(fake.revoked.length, 1, "what is left of it has gone back to Bluesky")
  })
})

describe("there is only so much that somebody can write", () => {
  test("or try to: whoever keeps sending is not listened to for a while, and nobody else notices", async () => {
    const [cat, dan] = [await writer(), await writer()]
    const id = question()
    // Nothing of this is a post, so it is not what they have written that is counted here.
    const replies = await Promise.all(Array.from({ length: 26 }, () => cat.write(id, { text: " " })))
    const turned = replies.filter((reply) => "problem" in reply && reply.problem === "slow-down")
    assert.ok(turned.length >= 4 && turned.length <= 6, `${turned.length} of them were turned away`)
    assert.deepEqual(turned[0], { problem: "slow-down", wait: 10 })
    assert.deepEqual(
      replies.filter((reply) => !turned.includes(reply)).map((reply) => reply),
      Array.from({ length: 26 - turned.length }, () => ({ problem: "empty" })),
    )
    assert.deepEqual(await dan.write(id, { text: " " }), { problem: "empty" })
    assert.equal(fake.written.length, 0)
  })

  const slowed = async (reply: Promise<WriteReply>, [least, most]: [number, number]) => {
    const { problem, wait = 0 } = (await reply) as { problem?: string; wait?: number }
    assert.equal(problem, "slow-down")
    assert.ok(wait > least && wait <= most, `to wait for ${wait} seconds`)
  }

  test("in a minute and in an hour, on whichever server", async () => {
    const cat = await writer()
    const id = question()
    for (let n = 1; n <= 5; n++) written(await cat.write(id, { text: `Number ${n}.` }, n % 2 ? app : second))
    for (const at of [app, second]) await slowed(cat.write(id, { text: "One too many." }, at), [0, 60])
    assert.equal(fake.written.length, 5)

    await server.sql`update written set created_at = created_at - interval '2 minutes'`
    written(await cat.write(id, { text: "A while later." }, second))
    // And another two dozen, ten minutes ago: thirty in an hour.
    await server.sql`
      insert into written (did, key, rkey, cid, created_at)
      select ${cat.did}, 'earlier-' || lpad(n::text, 12, '0'), '3k' || lpad(n::text, 11, 'a'), 'bafy',
             now() - interval '10 minutes'
      from generate_series(1, 24) as n`
    for (const at of [app, second]) await slowed(cat.write(id, { text: "One too many." }, at), [60, 50 * 60])
    assert.equal(fake.written.length, 6)

    // It is for each of them alone.
    written(await (await writer()).write(id, { text: "My first." }))
  })

  test("in a day, wherever they wrote it: what would not be kept here is not posted from here", async () => {
    const cat = await writer()
    const id = question()
    // A busy day on Bluesky itself, and all of it about questions here.
    await server.sql`
      insert into posts (question_id, uri, author, posted_at, heard_at, look_at)
      select ${id}, 'at://' || ${cat.did} || '/app.bsky.feed.post/3k' || lpad(n::text, 11, 'a'), ${cat.did},
             now(), now() - interval '23 hours', now() + interval '1 day'
      from generate_series(1, ${MOST_A_DAY}) as n`
    await slowed(cat.write(id, { text: "One more." }), [0, 60 * 60])
    assert.deepEqual([fake.written.length, asks()], [0, []])

    await server.sql`update posts set heard_at = heard_at - interval '2 hours' where author = ${cat.did}`
    written(await cat.write(id, { text: "The next day." }))
    assert.equal((await server.sql`select from posts where uri = ${fake.written[0]!.uri}`).length, 1, "and it is kept")
  })

  test("and not one more if many arrive at the same moment, on two servers", async () => {
    const cat = await writer()
    const id = question()
    // None of them is written down when the others arrive. Only when its turn comes can each one be counted.
    const replies = await Promise.all(
      Array.from({ length: 8 }, (_, n) => cat.write(id, { text: `Number ${n + 1}.` }, n % 2 ? second : app)),
    )
    const turned = replies.filter((reply) => "problem" in reply)
    assert.deepEqual([replies.length - turned.length, fake.written.length, await rows("written")], [5, 5, 5])
    for (const reply of turned) await slowed(Promise.resolve(reply), [0, 60])
  })

  test("and a try that came to nothing does not count against itself", async () => {
    const cat = await writer()
    const id = question()
    for (let n = 1; n <= 4; n++) written(await cat.write(id, { text: `Number ${n}.` }))
    // Their server fails with the fifth, and writes nothing. The note of it stays, since nobody here can know that.
    const draft = { key: newKey(), text: "Number five." }
    fake.trouble = (what) => (what === "createRecord" ? 500 : undefined)
    assert.deepEqual(await cat.write(id, draft), { problem: "unreachable" })
    fake.trouble = null
    assert.deepEqual([fake.written.length, await rows("written")], [4, 5])
    // The same again is still the fifth of this minute, and not a sixth.
    written(await cat.write(id, draft, second))
    assert.equal(fake.written.length, 5)
    await slowed(cat.write(id, { text: "Number six." }), [0, 60])
  })

  test("but what is written is never held back: whoever asks again after an answer got lost gets the post", async () => {
    const [cat, dan] = [await writer(), await writer()]
    const id = question()
    /** Their server writes it, and what it says about that never arrives. */
    const lost = async (one: typeof cat, text: string) => {
      const draft = { key: newKey(), text }
      fake.trouble = (what) => (what === "created" ? 502 : undefined)
      assert.deepEqual(await one.write(id, draft), { problem: "unreachable" })
      fake.trouble = null
      const uri = fake.written.at(-1)!.uri
      await until(async () => (await server.sql`select from posts where uri = ${uri}`).length === 1, "it is kept here")
      return { draft, uri }
    }

    // A busy day on Bluesky itself, and this one is the last of theirs that is kept here today.
    await server.sql`
      insert into posts (question_id, uri, author, posted_at, heard_at, look_at)
      select ${id}, 'at://' || ${cat.did} || '/app.bsky.feed.post/3k' || lpad(n::text, 11, 'a'), ${cat.did},
             now(), now() - interval '1 hour', now() + interval '1 day'
      from generate_series(1, ${MOST_A_DAY - 1}) as n`
    const last = await lost(cat, "The last one for today.")
    for (const at of [app, second]) assert.equal(written(await cat.write(id, last.draft, at)).post.uri, last.uri)
    await slowed(cat.write(id, { text: "One more." }), [0, 24 * 60 * 60])

    // Or the page asks again late, and they have written all that fits into a minute since.
    const late = await lost(dan, "Did it arrive?")
    await server.sql`update written set created_at = created_at - interval '2 minutes' where did = ${dan.did}`
    for (let n = 1; n <= 5; n++) written(await dan.write(id, { text: `Another ${n}.` }))
    assert.equal(written(await dan.write(id, late.draft, second)).post.uri, late.uri)
    await slowed(dan.write(id, { text: "A seventh." }), [0, 60])
    assert.equal(fake.written.length, 1 + 6)
  })
})

describe("the same post is never written twice", () => {
  test("when the page sends it again, later or at the very same moment", async () => {
    const cat = await writer()
    const id = question()
    const draft = { key: newKey(), text: "Only once." }
    const first = written(await cat.write(id, draft))
    const again = written(await cat.write(id, draft, second))
    assert.equal(fake.written.length, 1)
    assert.deepEqual([again.post.uri, again.root, said(again.post)], [first.post.uri, null, "Only once."])
    // The key is the post, whatever comes with it the next time.
    const other = written(await cat.write(id, { ...draft, text: "Something else." }))
    assert.deepEqual([other.post.uri, said(other.post), fake.written.length], [first.post.uri, "Only once.", 1])

    const twin = { key: newKey(), text: "At once." }
    const replies = await Promise.all([cat.write(id, twin), cat.write(id, twin, second), cat.write(id, twin)])
    assert.equal(fake.written.length, 2)
    assert.deepEqual([...new Set(replies.map((reply) => written(reply).post.uri))], [fake.written[1]!.uri])

    // Two different ones at the same moment are two posts, one after the other.
    const two = await Promise.all([cat.write(id, { text: "This." }), cat.write(id, { text: "And that." }, second)])
    assert.equal(new Set(two.map((reply) => written(reply).post.uri)).size, 2)
    // And a key belongs to whoever made it up.
    const dan = await writer()
    assert.notEqual(written(await dan.write(id, draft)).post.uri, first.post.uri)
    assert.equal(fake.written.length, 5)

    await there(id, 5)
    await heard()
    assert.deepEqual([await count(id), await countMismatches(server.sql)], [5, 0])
  })

  test("when their server fails before it has written anything", async () => {
    const cat = await writer()
    const id = question()
    const draft = { key: newKey(), text: "Try, try again." }
    fake.trouble = (what) => (what === "createRecord" ? 500 : undefined)
    assert.deepEqual(await cat.write(id, draft), { problem: "unreachable" })
    assert.equal(fake.written.length, 0)
    const [note] = await server.sql`select key, cid, rkey from written where did = ${cat.did}`
    assert.deepEqual([note?.key, note?.cid], [draft.key, null], "it was written down before it was sent")

    fake.trouble = null
    fake.log.length = 0
    const { post } = written(await cat.write(id, draft, second))
    assert.deepEqual(asks(), ["getRecord", "uploadBlob", "createRecord"], "it asks first whether it is there")
    assert.deepEqual([fake.written.length, fake.written[0]!.uri], [1, post.uri])
    assert.ok(post.uri.endsWith(`/${note!.rkey}`), "at the address that it was to have the first time")
  })

  test("when the post is written, and the answer that says so gets lost", async () => {
    const [ann, cat] = [someone(), await writer()]
    const id = question()
    const top = ann.posts("A thread.", { link: page(id) })
    await there(id, 1)
    for (const [parent, n] of [
      [undefined, 1],
      [top, 2],
    ] as const) {
      const draft = { key: newKey(), text: "Did it arrive?", parent }
      fake.trouble = (what) => (what === "created" ? 502 : undefined)
      assert.deepEqual(await cat.write(id, draft), { problem: "unreachable" })
      assert.equal(fake.written.length, n, "it is there, and nobody here knows")

      fake.trouble = null
      fake.log.length = 0
      const { post, root } = written(await cat.write(id, draft, second))
      assert.deepEqual(asks(), ["getRecord"], "their server is asked, and nothing is sent again")
      assert.equal(fake.written.length, n)
      assert.deepEqual([post.uri, post.parent, root], [fake.written[n - 1]!.uri, parent, parent ?? null])
      assert.equal(said(post), "Did it arrive?")
    }
    await there(id, 3)
    assert.equal(await countMismatches(server.sql), 0)
  })

  test("when another server is still at it for them: this one waits a while, and then says that it got no answer", async () => {
    const cat = await writer()
    const id = question()
    // The part of a server that writes, with less patience than it has when people wait for it.
    const hasty = createWriter({
      ...{ sql: server.sql, bluesky, blocks: createBlocks(bluesky), talk: server.talk, posting: server.posting() },
      ...{ pictures: createPictures({ sql: server.sql, render }), origin: () => ORIGIN, host: () => hostsOf(ORIGIN) },
      waitMs: 300,
    })
    const me = { id: cat.id, did: cat.did, handle: handleOf(cat.did), name: null, avatar: null }
    const draft = { key: newKey(), text: "After you." }
    await server.sql`
      update posting set busy = 'another server', busy_until = now() + interval '1 minute' where did = ${cat.did}`
    assert.deepEqual(await hasty.write(me, id, draft), { problem: "unreachable" })
    assert.deepEqual([fake.written.length, asks(), await rows("written")], [0, [], 0])
    // That one has not been heard of for so long that it must have died. Then the next one takes over.
    await server.sql`update posting set busy_until = now() - interval '1 second'`
    assert.ok("post" in (await hasty.write(me, id, draft)))
    assert.equal(fake.written.length, 1)
  })

  test("when the server has lost its turn in the middle of it, or their yes: then it sends nothing", async () => {
    const cat = await writer()
    const id = question()
    const draft = { key: newKey(), text: "Not just yet." }
    // Drawing the picture has taken so long that another server writes for them by now.
    render = async () => {
      await server.sql`
        update posting set busy = 'another server', busy_until = now() + interval '1 minute' where did = ${cat.did}`
      return PICTURE
    }
    assert.deepEqual(await cat.write(id, draft), { problem: "unreachable" })
    assert.deepEqual([fake.written.length, asks(), await rows("written")], [0, [], 0])
    await server.sql`update posting set busy = null, busy_until = null`
    render = async () => PICTURE
    written(await cat.write(id, draft))
    assert.equal(fake.written.length, 1)

    // Or they have said stop meanwhile, in another browser. What Bluesky gave out before may still be good there.
    fake.log.length = 0
    render = async () => {
      const stop = { method: "POST", headers: { ...headersOf(cat), "content-type": "application/json" }, body: "{}" }
      assert.equal((await second.request("/api/posting/stop", stop)).status, 200)
      return PICTURE
    }
    // About another question, whose picture has yet to be drawn.
    assert.deepEqual(await cat.write(question(), { text: "Not after that." }), { problem: "ask" })
    assert.deepEqual([fake.written.length, asks(), await rows("written"), await rows("posting")], [1, [], 1, 0])
  })

  test("when their server takes its time, and writes the post after nobody waits for it any more", async () => {
    const hasty = server.another({ posting: server.posting({ patienceMs: 300 }), renderPicture })
    const [ann, cat] = [someone(), await writer()]
    const id = question()
    const top = ann.posts("A thread.", { link: page(id) })
    await there(id, 1)
    const draft = { key: newKey(), text: "Slowly.", parent: top }
    let tries = 0
    fake.trouble = async (what) => {
      if (what === "createRecord" && ++tries === 1) await sleep(1_000)
      return undefined
    }
    assert.deepEqual(await cat.write(id, draft, hasty), { problem: "unreachable" })
    assert.equal(fake.written.length, 0, "the first try is still on its way")
    // The page tries again at once.
    const { post } = written(await cat.write(id, draft, hasty))
    await sleep(1_000)
    assert.deepEqual(
      [tries, fake.written.length, fake.written[0]!.uri],
      [2, 1, post.uri],
      "both were for the same post",
    )
  })

  test("when their server writes it late, and says no to the try after that: the no is not about another post", async () => {
    const hasty = server.another({ posting: server.posting({ patienceMs: 300 }), renderPicture })
    for (const [n, status] of [400, 429].entries()) {
      const cat = await writer()
      const id = question()
      const draft = { key: newKey(), text: "Only once, please." }
      let tries = 0
      let arrive = () => {}
      const next = new Promise<void>((done) => {
        arrive = done
      })
      // The first try hangs for longer than anybody waits. It gets through when the second is on its way, and is
      // written just before their server refuses that one.
      fake.trouble = async (what) => {
        if (what !== "createRecord") return undefined
        const mine = ++tries
        if (mine === 1) await next
        if (mine !== 2) return undefined
        arrive()
        await sleep(100)
        return status
      }
      assert.deepEqual(await cat.write(id, draft, hasty), { problem: "unreachable" })
      assert.deepEqual(await cat.write(id, draft, hasty), { problem: "unreachable" })
      assert.deepEqual([tries, fake.written.length], [2, n + 1], "what the first try sent is there by now")

      // The note of the first try has outlived the refusal. So the third asks their server, and finds the post.
      fake.trouble = null
      fake.log.length = 0
      const { post } = written(await cat.write(id, draft, hasty))
      assert.deepEqual([asks(), fake.written.length, post.uri], [["getRecord"], n + 1, fake.written[n]!.uri])
    }
  })

  test("a token that has run out is renewed on the way, and what was to be sent is sent again", async () => {
    const cat = await writer()
    const id = question()
    fake.expire()
    const { post } = written(await cat.write(id, { text: "With its picture." }))
    assert.equal(cardOf(fake.written[0]!).thumb?.size, PICTURE.length)
    assert.deepEqual(asks(), ["refresh", "uploadBlob", "createRecord"])
    fake.log.length = 0
    fake.expire()
    written(await cat.write(id, { text: "And an answer.", parent: post.uri }, second))
    assert.deepEqual(asks(), ["refresh", "createRecord"])
    assert.equal(fake.written.length, 2)
  })
})

describe("a server that has sent nothing itself", () => {
  /** Another one, as after a deployment: it knows what is in the database, and not what the first one remembers. */
  const another = () => {
    const talk = createTalk({ sql: server.sql, bluesky, origin: () => ORIGIN, retryMs: 10 })
    return { talk, other: server.another({ posting: server.posting(), talk, renderPicture }) }
  }

  test("answers the page that asks again with what their own server has, and writes nothing", async () => {
    const { talk, other } = another()
    try {
      const cat = await writer()
      const id = question()
      // Bluesky's own pages do not show it yet, so nobody but their server can say what it is.
      fake.slow = Number.POSITIVE_INFINITY
      const draft = { key: newKey(), text: "Said once, and that is https://example.com/enough." }
      const first = written(await cat.write(id, draft))
      fake.log.length = 0
      assert.deepEqual(written(await cat.write(id, draft, other)), first)
      assert.deepEqual([fake.written.length, asks()], [1, ["getRecord"]])
      // The first one still knows what it sent, and asks nobody.
      assert.deepEqual(written(await cat.write(id, draft)), first)
      assert.deepEqual(asks(), ["getRecord"])

      // Then they delete it over at Bluesky. Sending it again does not bring it back.
      fake.arrive(first.post.uri)
      await heard()
      fake.remove(first.post.uri)
      await there(id, 0)
      fake.log.length = 0
      assert.deepEqual(await cat.write(id, draft), { problem: "gone" })
      assert.deepEqual([fake.written.length, asks(), await rows("written")], [1, ["getRecord"], 1])
    } finally {
      await talk.close()
    }
  })

  test("takes no failure of their server for the word that the post is gone", async () => {
    const { talk, other } = another()
    try {
      const cat = await writer()
      const id = question()
      fake.slow = Number.POSITIVE_INFINITY
      const draft = { key: newKey(), text: "Is it still there?" }
      const first = written(await cat.write(id, draft))
      fake.log.length = 0
      fake.trouble = (what) => (what === "getRecord" ? 503 : undefined)
      assert.deepEqual(await cat.write(id, draft, other), { problem: "unreachable" })
      fake.trouble = null
      assert.deepEqual(written(await cat.write(id, draft, other)), first)
      assert.deepEqual([fake.written.length, asks(), await rows("written")], [1, ["getRecord", "getRecord"], 1])
    } finally {
      await talk.close()
    }
  })

  test("lets somebody answer what they have just written elsewhere, on the word of their own server", async () => {
    const { talk, other } = another()
    try {
      const [cat, dan] = [await writer(), await writer()]
      const id = question()
      const named = (uri: string) => ({ uri, cid: fake.cid(uri) })
      fake.slow = Number.POSITIVE_INFINITY
      const top = written(await cat.write(id, { text: "A thread." })).post.uri
      fake.log.length = 0
      const more = written(await cat.write(id, { text: "And there is more to it.", parent: top }, other))
      assert.deepEqual([more.root, more.post.parent], [top, top])
      assert.deepEqual(fake.written[1]!.record.reply, { root: named(top), parent: named(top) })
      assert.deepEqual(asks(), ["getRecord", "createRecord"])

      // To anybody else it is not there before Bluesky shows it, or the server that they ask has sent it itself.
      assert.deepEqual(await dan.write(id, { text: "Me too.", parent: top }, other), { problem: "gone" })
      const too = written(await dan.write(id, { text: "Me too.", parent: top }))
      assert.deepEqual(fake.written[2]!.record.reply, { root: named(top), parent: named(top) })
      assert.equal(too.post.parent, top)
      // A few minutes later, a post that Bluesky still does not show is no longer taken on anybody's word.
      await server.sql`update written set created_at = now() - interval '3 minutes'`
      assert.deepEqual(await cat.write(id, { text: "Is anybody there?", parent: top }, other), { problem: "gone" })
      assert.equal(fake.written.length, 3)
    } finally {
      await talk.close()
    }
  })
})

describe("what was written is there at once", () => {
  const listed = ({ threads }: TalkResponse) =>
    threads.map((thread) => [thread.uri, thread.parent, thread.replies.map(({ uri, parent }) => [uri, parent])])

  test("before Bluesky shows it, and it is not counted again when Bluesky does", async () => {
    const [ann, cat] = [someone(), await writer()]
    const id = question()
    const top = ann.posts("What do you think?", { link: page(id) })
    await there(id, 1)

    fake.slow = Number.POSITIVE_INFINITY
    const answer = written(await cat.write(id, { text: "This.", parent: top })).post.uri
    const thread = written(await cat.write(id, { text: "And a thread of my own." })).post.uri
    const more = written(await cat.write(id, { text: "With an answer to myself.", parent: thread }, second)).post.uri
    assert.equal((await bluesky.posts([answer, thread, more])).size, 0, "Bluesky shows none of them yet")
    const expected = [
      [thread, undefined, [[more, thread]]],
      [top, undefined, [[answer, top]]],
    ]
    assert.equal(await count(id), 4)
    for (const reader of [cat, visitor()]) assert.deepEqual(listed(await reader.read(id)), expected)
    const mine = (await cat.read(id, second)).threads[0]!
    assert.deepEqual([said(mine), said(mine.replies[0]!)], ["And a thread of my own.", "With an answer to myself."])
    assert.deepEqual([mine.here, mine.by.did], [true, cat.did])
    assert.equal(fake.heard.length, 1, "and nobody who listens to Bluesky has heard of them")

    for (const uri of [answer, thread, more]) fake.arrive(uri)
    await heard()
    assert.equal(fake.heard.length, 5)
    assert.deepEqual(
      [await count(id), (await server.sql`select from posts where question_id = ${id}`).length],
      [4, 4],
      "they are the same posts, and there is nothing to add",
    )
    assert.equal(await countMismatches(server.sql), 0)
    assert.deepEqual(listed(await cat.read(id)), expected)
  })

  test("for whoever may see its author, and for nobody else", async () => {
    const [ben, cat] = [await somebody(), await writer()]
    const id = question()
    // Only for people who are signed in: that is what they have said at Bluesky, and it goes for this as well.
    await server.sql`update users set private = true where did = ${cat.did}`
    fake.slow = Number.POSITIVE_INFINITY
    const { post } = written(await cat.write(id, { text: "Not for everybody." }))
    assert.deepEqual(listed(await ben.read(id)), [[post.uri, undefined, []]])
    const forAll = await visitor().read(id)
    assert.deepEqual([forAll.threads, forAll.forMembers], [[], true])
  })

  test("on its writer's word, whoever asks Bluesky about it in the meantime", async () => {
    const cat = await writer()
    const id = question()
    fake.slow = Number.POSITIVE_INFINITY
    const { post } = written(await cat.write(id, { text: "Give it a moment." }))
    // The server looks after every post now and then, and asks Bluesky anew. This one it does not show yet.
    const seen = await server.talk.look([post.uri], { fresh: true })
    assert.equal(seen.posts.get(post.uri)?.cid, fake.cid(post.uri))
    await server.talk.settle([post.uri], seen)
    assert.deepEqual(listed(await cat.read(id)), [[post.uri, undefined, []]])
    assert.equal(await count(id), 1)
    // Nor does it matter if Bluesky cannot be asked at all.
    fake.trouble = (what) => (what.includes("getPosts") ? 500 : undefined)
    const unsure = await server.talk.look([post.uri], { fresh: true })
    assert.equal(unsure.posts.get(post.uri)?.cid, fake.cid(post.uri))
    fake.trouble = null
    assert.deepEqual(listed(await cat.read(id)), [[post.uri, undefined, []]])

    // If its turn to be looked after comes too early, the next one is when its writer's word has run out. A post is
    // otherwise left alone for a minute after somebody has looked, and for so long this one would count for nothing.
    await server.sql`update posts set look_at = now() - interval '1 second' where uri = ${post.uri}`
    someone().posts("Something else to look after.", { link: page(id) })
    const again = async () =>
      (
        await server.sql<{ soon: boolean }[]>`
        select look_at < now() + interval '35 seconds' as soon from posts where uri = ${post.uri} and look_at > now()`
      )[0]
    // Whoever looks after it puts it off for a minute first, like any other, in case they get no further. So what
    // counts is where it ends up.
    await until(async () => (await again())?.soon === true, "its next turn is when its writer's word has run out")
    assert.deepEqual(
      [(await cat.read(id)).threads.map(({ uri }) => uri).includes(post.uri), await count(id)],
      [true, 2],
    )
  })

  test("on every server: one that has not sent it, and finds nothing of it at Bluesky yet, leaves it where it is", async () => {
    // A second server, as during every deployment, which only knows what is in the database.
    const talk = createTalk({ sql: server.sql, bluesky, origin: () => ORIGIN, retryMs: 10 })
    try {
      const cat = await writer()
      const id = question()
      fake.slow = Number.POSITIVE_INFINITY
      const { post } = written(await cat.write(id, { text: "Seen from two sides." }))
      // Somebody reads the question there. It cannot show them the post, but it does not take it away from the others.
      const seen = await talk.look([post.uri], { fresh: true })
      assert.deepEqual([seen.posts.has(post.uri), seen.unknown.has(post.uri)], [false, false])
      await talk.settle([post.uri], seen)
      assert.deepEqual([await count(id), listed(await cat.read(id))], [1, [[post.uri, undefined, []]]])
      // Once its writer's word has had its time, what Bluesky shows is what counts there as well.
      await server.sql`update written set created_at = now() - interval '31 seconds'`
      await talk.settle([post.uri], seen)
      assert.equal(await count(id), 0)
    } finally {
      await talk.close()
    }
  })

  test("for a while: one that Bluesky still does not show after that is gone here as well", async () => {
    // A server of its own, which takes their word for it for less than half a second.
    const talk = createTalk({ sql: server.sql, bluesky, origin: () => ORIGIN, retryMs: 10, ownWordMs: 400 })
    const impatient = server.another({ posting: server.posting(), talk, renderPicture })
    try {
      const cat = await writer()
      const id = question()
      fake.slow = Number.POSITIVE_INFINITY
      const draft = { key: newKey(), text: "Is anybody there?" }
      const { post } = written(await cat.write(id, draft, impatient))
      assert.deepEqual(listed(await cat.read(id, impatient)), [[post.uri, undefined, []]])
      assert.equal(await count(id), 1)

      await sleep(500)
      assert.deepEqual(listed(await cat.read(id, impatient)), [])
      await there(id, 0)
      // Their word was good once. Sending the post again gets it back, and does not make it show here any longer.
      assert.equal(written(await cat.write(id, draft, impatient)).post.uri, post.uri)
      assert.deepEqual([listed(await cat.read(id, impatient)), await count(id), fake.written.length], [[], 0, 1])
      // And when it turns up after all, it is back.
      fake.arrive(post.uri)
      await there(id, 1)
      assert.deepEqual(listed(await cat.read(id)), [[post.uri, undefined, []]])
    } finally {
      await talk.close()
    }
  })
})

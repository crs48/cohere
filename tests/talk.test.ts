import assert from "node:assert/strict"
import { after, before, beforeEach, describe, test } from "node:test"
import { createBluesky } from "../server/bluesky.ts"
import { listen } from "../server/stream.ts"
import { createTalk } from "../server/talk.ts"
import type { SyncResponse } from "../shared/protocol.ts"
import { ENOUGH_REPORTS, type Post, type TalkResponse } from "../shared/talk.ts"
import { type Somebody, startBluesky } from "./bluesky.ts"
import {
  addQuestions,
  countMismatches,
  handleOf,
  newDid,
  ORIGIN,
  owner,
  person,
  signIn,
  startServer,
  type TestServer,
  until,
  untilSettled,
} from "./helpers.ts"

/** What people say about a question on Bluesky, and who gets to read it here. */

const REVIEW_KEY = "correct horse battery staple"
const MODERATORS = "did:plc:ar7c4by46qjdydhdevvrndac"

let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer
let ids: string[]
before(async () => {
  fake = await startBluesky()
  const bluesky = createBluesky(fake.url, { retryMs: 1 })
  server = await startServer({ bluesky, reviewKey: REVIEW_KEY, behindProxy: true })
  ids = await addQuestions(server.sql, 60, "talk")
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
  await server.sql`truncate kept_out`
  fake.people.length = fake.log.length = fake.heard.length = 0
  fake.posts.clear()
  fake.trouble = null
})

const page = (id: string) => `${ORIGIN}/q/${id}`

/** Somebody with an account at Bluesky, who has never been here. */
function someone(about: Partial<Somebody> = {}) {
  const did = newDid()
  const there: Somebody = { did, handle: handleOf(did), follows: [], ...about }
  fake.people.push(there)
  return {
    did,
    there,
    /** Posts something about a question, with a link to its page. */
    write: (question: string, text: string, says: Parameters<typeof fake.post>[2] = {}) =>
      fake.post(did, text, { link: page(question), ...says }),
    post: (text: string, says: Parameters<typeof fake.post>[2] = {}) => fake.post(did, text, says),
  }
}

/** And somebody who has signed in here. */
async function somebody(about: Partial<Somebody> = {}) {
  const other = someone(about)
  const account = signIn(server.sql, { did: other.did })
  await account.ready
  return { ...other, ...account, ...asking(person(server.app, account)) }
}
type Here = Awaited<ReturnType<typeof somebody>>

function asking(browser: ReturnType<typeof person>) {
  const request = (path: string, body?: unknown, extra: Record<string, string> = {}) =>
    server.app.request(`/api/talk/${path}`, {
      headers: { ...browser.headers(), ...(body !== undefined && { "content-type": "application/json" }), ...extra },
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    })
  return {
    browser,
    request,
    read: async (question: string, before?: string): Promise<TalkResponse> => {
      const response = await request(`${question}${before ? `?${new URLSearchParams({ before })}` : ""}`)
      assert.equal(response.status, 200)
      return (await response.json()) as TalkResponse
    },
    report: async (question: string, uri: string) => (await request(`${question}/report`, { uri })).status,
  }
}
const visitor = () => asking(person(server.app, null))

const said = ({ words }: Post) => words.map((part) => (typeof part === "string" ? part : part[0])).join("")
/** What a page shows, with whatever has been said below something in a list of its own. */
const shown = ({ threads }: TalkResponse) =>
  threads.map((thread) => (thread.replies.length > 0 ? [said(thread), thread.replies.map(said)] : said(thread)))
/** What browsers hear about how many there are. */
const counted = (pulled: SyncResponse, id: string) => pulled.stats.find((row) => row[0] === id)?.[8]
const count = async (id: string) =>
  (await server.sql<{ posts: number }[]>`select posts from question_stats where question_id = ${id}`)[0]!.posts
const there = (id: string, posts: number) =>
  until(async () => (await count(id)) === posts, `there are ${posts} about ${id}`)
/** Asks Bluesky right now, and not only when it is its turn. */
const lookAt = async (uri: string) => server.talk.settle([uri], await server.talk.look([uri], { fresh: true }))
/** Until everything that has been posted so far has been heard. */
async function heard(): Promise<void> {
  const last = someone()
  last.write(ids[59]!, "That was all.")
  const isThere = async () => (await server.sql`select from posts where author = ${last.did}`).length === 1
  await until(isThere, "everything has been heard")
}

describe("a post that links to a question", () => {
  test("shows up on its page, with what it says and who says so, for everybody", async () => {
    const [ann, bob] = [someone({ name: "Ann" }), await somebody()]
    const uri = ann.write(ids[0]!, "I grew up near one of these.", { likes: 3, at: Date.now() - 60_000 })
    bob.write(ids[0]!, "And I would like to hear more about that!")
    await there(ids[0]!, 2)
    const reply = await bob.read(ids[0]!)
    assert.deepEqual([reply.next, reply.incomplete, reply.forMembers], [null, false, false])
    // Visitors read the same, except that they do not hear who else has an account here.
    const threads = reply.threads.map(({ here: _, ...thread }) => thread)
    assert.deepEqual(await visitor().read(ids[0]!), { ...reply, threads })
    assert.deepEqual(
      reply.threads.map(({ by, here, likes, more }) => [by.did, here, likes, more]),
      [
        [bob.did, true, 0, 0],
        [ann.did, undefined, 3, 0],
      ],
    )
    const { at, ...first } = reply.threads[1]!
    assert.deepEqual(first, {
      uri,
      by: { did: ann.did, handle: ann.there.handle, name: "Ann", avatar: null },
      words: ["I grew up near one of these."],
      lang: "en",
      likes: 3,
      replies: [],
      more: 0,
    })
    assert.ok(Math.abs(Date.now() - 60_000 - at) < 5_000)
    assert.deepEqual(shown(await bob.read(ids[1]!)), [], "nobody has said anything about the other one")
  })

  test("is known in every browser at once, along with the tallies", async () => {
    const [ann, bob] = [someone(), await somebody()]
    assert.ok((await bob.browser.sync()).reset)
    ann.write(ids[0]!, "Hello!")
    await there(ids[0]!, 1)
    await untilSettled(async () => counted(await bob.browser.sync(), ids[0]!) === 1, "it is in the tallies")
    assert.equal(counted(await person(server.app, null).sync(), ids[0]!), 1)
  })

  test("is about that one and no other, up to four at once", async () => {
    const ann = someone()
    const facet = (id: string, at: number) => ({
      index: { byteStart: at, byteEnd: at + 1 },
      features: [{ $type: "app.bsky.richtext.facet#link", uri: page(id) }],
    })
    ann.post("abcdefgh", { record: { facets: ids.slice(0, 8).map(facet) } })
    ann.post("Nothing to do with it")
    ann.post("Somewhere else", { link: `https://elsewhere.example/q/${ids[0]}` })
    ann.post("No such question", { link: page("talk-999") })
    ann.write(ids[9]!, "Look", { record: { embed: undefined } })
    await heard()
    await there(ids[9]!, 1)
    assert.deepEqual(await Promise.all(ids.slice(0, 10).map(count)), [1, 1, 1, 1, 0, 0, 0, 0, 0, 1])
  })

  test("brings its card, its pictures and what it quotes along, but not the way to where one is", async () => {
    const [ann, bob] = [someone({ name: "Ann" }), someone()]
    const card = { uri: "https://news.example/story", title: "A story\u202E", description: "" }
    const first = ann.write(ids[0]!, "Read this", {
      record: { embed: { $type: "app.bsky.embed.external", external: card } },
    })
    bob.write(ids[0]!, "Look at this", { record: { embed: { $type: "app.bsky.embed.images", images: [] } } })
    bob.write(ids[0]!, "And at this", { record: { embed: { $type: "app.bsky.embed.video" } } })
    await there(ids[0]!, 3)
    bob.post("Ann is right", { quotes: first })
    await there(ids[0]!, 4)
    const { threads } = await visitor().read(ids[0]!)
    assert.deepEqual(
      threads.map(({ link, media, quotes }) => ({ link, media, quotes })),
      [
        { link: undefined, media: undefined, quotes: { uri: first, name: "Ann" } },
        { link: undefined, media: "video", quotes: undefined },
        { link: undefined, media: "picture", quotes: undefined },
        { link: { url: card.uri, title: "A story" }, media: undefined, quotes: undefined },
      ],
    )
    // Visitors read this as well, and not everybody wants to be seen by them.
    ann.there.labels = [{ src: ann.did, val: "!no-unauthenticated" }]
    bob.post("Ann is still right", { quotes: first })
    await there(ids[0]!, 5)
    assert.equal((await visitor().read(ids[0]!)).threads[0]!.quotes, undefined)
    const long = { ...card, title: `${"x".repeat(299)}😀${"y".repeat(100_000)}` }
    bob.write(ids[0]!, "Read this, too", {
      record: { embed: { $type: "app.bsky.embed.external", external: long } },
    })
    await there(ids[0]!, 6)
    assert.equal((await visitor().read(ids[0]!)).threads[0]!.link?.title, `${"x".repeat(299)}…`)
  })

  test("is left out if it is far longer than anybody writes, and the others are not", async () => {
    const [ann, bob] = [someone(), someone()]
    // Bluesky shows none of that, but whoever asks for a few of them gets megabytes.
    const junk = { text: "So short.", junk: "x".repeat(900_000) }
    const heavy = [1, 2, 3].map(() => ann.write(ids[0]!, "", { record: junk }))
    const light = bob.write(ids[0]!, "Mine is shorter.")
    // What is quoted comes along.
    const quote = bob.post("Look at that!", { quotes: heavy[0]! })
    const seen = await server.talk.look([...heavy, light, quote], { fresh: true })
    assert.deepEqual([[...seen.posts.keys()], seen.unknown.size], [[light], 0])
    await heard()
    await there(ids[0]!, 1)
    assert.deepEqual(shown(await visitor().read(ids[0]!)), ["Mine is shorter."])
  })

  test("is never mentioned about a question that nobody gets to see", async () => {
    await server.sql`update questions set status = 'review' where id = ${ids[20]!}`
    const uri = someone().write(ids[20]!, "Too early")
    await heard()
    assert.equal((await server.sql`select from posts where uri = ${uri}`).length, 0)
    await server.sql`update questions set status = 'live' where id = ${ids[20]!}`
    someone().write(ids[20]!, "Now it is time")
    await there(ids[20]!, 1)
    await server.sql`update questions set status = 'hidden' where id = ${ids[20]!}`
    assert.deepEqual(shown(await visitor().read(ids[20]!)), [])
  })
})

describe("what somebody answers", () => {
  test("belongs to the thread, in the order in which it was said, also what answers an answer", async () => {
    const [ann, bob, cleo] = [someone(), someone(), someone()]
    const start = Date.now() - 60_000
    const top = ann.write(ids[0]!, "What do you think?", { at: start })
    const first = bob.post("I am not sure.", { answers: top, at: start + 1_000 })
    cleo.post("Why not?", { answers: first, at: start + 3_000 })
    cleo.post("I am!", { answers: top, at: start + 2_000 })
    ann.write(ids[0]!, "Another thought", { at: start + 4_000 })
    await there(ids[0]!, 5)
    assert.deepEqual(shown(await visitor().read(ids[0]!)), [
      "Another thought",
      ["What do you think?", ["I am not sure.", "I am!", "Why not?"]],
    ])
  })

  test("comes in part, and says how much more there is", async () => {
    const [ann, bob] = [someone(), someone()]
    const start = Date.now() - 60_000
    const top = ann.write(ids[0]!, "Let us count", { at: start })
    for (let i = 1; i <= 7; i++) bob.post(String(i), { answers: top, at: start + i })
    await there(ids[0]!, 8)
    const [thread] = (await visitor().read(ids[0]!)).threads
    assert.deepEqual([thread!.replies.map(said), thread!.more], [["1", "2", "3", "4"], 3])
  })

  test("a quote begins a thread of its own, unless whoever is quoted does not want it", async () => {
    const [ann, bob] = [someone(), someone()]
    const first = ann.write(ids[0]!, "I say so.", { at: Date.now() - 60_000 })
    const quote = bob.post("They say so!", { quotes: first })
    await there(ids[0]!, 2)
    assert.deepEqual(shown(await visitor().read(ids[0]!)), ["They say so!", "I say so."])
    fake.posts.get(quote)!.detached = true
    await lookAt(quote)
    assert.deepEqual([shown(await visitor().read(ids[0]!)), await count(ids[0]!)], [["I say so."], 1])
    // One that is about the question anyway may stay.
    const other = bob.write(ids[0]!, "I say so too.", {
      record: { embed: { $type: "app.bsky.embed.record", record: { uri: first } } },
    })
    fake.posts.get(other)!.detached = true
    await there(ids[0]!, 2)
    // Nor does one that answers something here have to go because of what it quotes.
    const answer = bob.post("See above.", { answers: first, quotes: first })
    fake.posts.get(answer)!.detached = true
    await lookAt(answer)
    await there(ids[0]!, 3)
    assert.deepEqual(shown(await visitor().read(ids[0]!)), ["I say so too.", ["I say so.", ["See above."]]])
    assert.equal(await count(ids[0]!), 3)
  })

  test("nobody sees an answer that whoever began the thread has hidden", async () => {
    const [ann, bob] = [someone(), someone()]
    const top = ann.write(ids[0]!, "Be kind.")
    const rude = bob.post("No!", { answers: top })
    bob.post("All right.", { answers: top })
    fake.posts.get(top)!.hides = [rude]
    await there(ids[0]!, 3)
    assert.deepEqual(shown(await visitor().read(ids[0]!)), [["Be kind.", ["All right."]]])
  })
})

describe("whatever changes on Bluesky", () => {
  test("changes here: what is deleted there is gone, with everything below it", async () => {
    const [ann, bob] = [someone(), someone()]
    const top = ann.write(ids[0]!, "On second thought…")
    const reply = bob.post("Yes?", { answers: top })
    bob.post("Never mind.", { answers: reply })
    await there(ids[0]!, 3)
    fake.remove(reply)
    await there(ids[0]!, 2)
    assert.deepEqual(shown(await visitor().read(ids[0]!)), [["On second thought…", ["Never mind."]]])
    fake.remove(top)
    await there(ids[0]!, 0)
    assert.deepEqual(shown(await visitor().read(ids[0]!)), [])
    assert.equal((await server.sql`select from posts`).length, 0)
  })

  test("a post can be changed, and then be about something else", async () => {
    const ann = someone()
    const uri = ann.write(ids[0]!, "Typo hear")
    await there(ids[0]!, 1)
    assert.deepEqual(shown(await visitor().read(ids[0]!)), ["Typo hear"])
    fake.edit(uri, "No typo here", { link: page(ids[0]!) })
    await until(async () => shown(await visitor().read(ids[0]!))[0] === "No typo here", "it says what it says now")
    fake.edit(uri, "I meant that one", { link: page(ids[1]!) })
    await there(ids[1]!, 1)
    assert.equal(await count(ids[0]!), 0)
    fake.edit(uri, "Forget it")
    await there(ids[1]!, 0)
    fake.edit(uri, "Or not", { link: page(ids[2]!) })
    await there(ids[2]!, 1)
  })

  test("nobody hears of one before Bluesky shows it, nor after", async () => {
    const [ann, bob] = [someone(), someone()]
    const uri = ann.write(ids[0]!, "Patience", { unseen: true })
    bob.post("Is there anybody?", { answers: uri })
    await heard()
    assert.deepEqual([shown(await visitor().read(ids[0]!)), await count(ids[0]!)], [[], 0])
    fake.posts.get(uri)!.unseen = false
    await there(ids[0]!, 2)
    // They close their account for a while. Whoever looks at the page first finds out.
    ann.there.gone = "AccountDeactivated"
    await server.talk.look([uri], { fresh: true })
    assert.deepEqual(shown(await visitor().read(ids[0]!)), [])
    await there(ids[0]!, 0)
    delete ann.there.gone
    await there(ids[0]!, 2)
  })

  test("one that nobody has been able to see for a month is forgotten", async () => {
    const ann = someone()
    const uri = ann.write(ids[0]!, "Gone fishing")
    await there(ids[0]!, 1)
    ann.there.gone = "AccountDeactivated"
    await lookAt(uri)
    assert.equal(await count(ids[0]!), 0)
    assert.equal((await server.sql`select from posts`).length, 1)
    await server.sql`update posts set away_since = now() - interval '31 days'`
    await lookAt(uri)
    assert.equal((await server.sql`select from posts`).length, 0)
  })

  test("whatever Bluesky’s moderators have marked stays out, and so does whoever they have", async () => {
    const mark = [{ src: MODERATORS, val: "spam" }]
    const [ann, bob] = [someone({ labels: mark }), someone()]
    ann.write(ids[0]!, "Buy this")
    bob.write(ids[0]!, "Buy that", { labels: mark })
    bob.write(ids[0]!, "This is fine", { labels: [{ src: bob.did, val: "sexual" }] })
    bob.write(ids[0]!, "And this", { labels: [{ src: MODERATORS, val: "spam", neg: true }] })
    await there(ids[0]!, 2)
    await heard()
    assert.deepEqual(shown(await visitor().read(ids[0]!)), ["And this", "This is fine"])
  })
})

describe("who gets to read them", () => {
  test("somebody who only shows themselves to whoever is signed in is left out for visitors, who hear of it", async () => {
    const [ann, bob] = [someone({ labels: [{ src: "", val: "!no-unauthenticated" }] }), await somebody()]
    ann.there.labels![0]!.src = ann.did
    ann.write(ids[0]!, "Only for members")
    bob.write(ids[0]!, "For everybody")
    await there(ids[0]!, 2)
    const theirs = await visitor().read(ids[0]!)
    assert.deepEqual([shown(theirs), theirs.forMembers], [["For everybody"], true])
    const mine = await bob.read(ids[0]!)
    assert.deepEqual([shown(mine), mine.forMembers], [["For everybody", "Only for members"], false])
  })

  test("whoever blocks somebody reads nothing of theirs, and they read nothing either", async () => {
    const [ann, bob, cleo] = [await somebody(), await somebody(), await somebody()]
    ann.there.blocks = [bob.did]
    ann.write(ids[0]!, "This is Ann.")
    bob.write(ids[0]!, "This is Bob.")
    await there(ids[0]!, 2)
    assert.deepEqual(shown(await ann.read(ids[0]!)), ["This is Ann."])
    assert.deepEqual(shown(await bob.read(ids[0]!)), ["This is Bob."])
    assert.equal((await cleo.read(ids[0]!)).threads.length, 2)
  })

  test("nobody sees what somebody has written below a post of whoever they block, or who blocks them", async () => {
    const [ann, bob, cleo] = [someone(), someone(), await somebody()]
    const top = ann.write(ids[0]!, "This is Ann.")
    bob.post("This is Bob.", { answers: top })
    bob.there.blocks = [ann.did]
    await there(ids[0]!, 2)
    assert.deepEqual(shown(await cleo.read(ids[0]!)), ["This is Ann."])
    assert.deepEqual(shown(await visitor().read(ids[0]!)), ["This is Ann."])
  })

  test("if Bluesky does not say who blocks whom, those are left out, and the page says so", async () => {
    const [ann, bob] = [await somebody(), someone()]
    ann.write(ids[0]!, "This is Ann.")
    bob.write(ids[0]!, "This is Bob.")
    await there(ids[0]!, 2)
    fake.trouble = (what) => (what.includes("getRelationships") ? 500 : undefined)
    const unsure = await ann.read(ids[0]!)
    assert.deepEqual([shown(unsure), unsure.incomplete], [["This is Ann."], true])
    fake.trouble = null
    const sure = await ann.read(ids[0]!)
    assert.deepEqual([sure.threads.length, sure.incomplete], [2, false])
  })

  test("if Bluesky does not answer at all, the page says so, and they are still there afterwards", async () => {
    const ann = someone()
    const uri = ann.write(ids[0]!, "Still here")
    await there(ids[0]!, 1)
    fake.trouble = () => 500
    await server.talk.look([uri], { fresh: true })
    const reply = await visitor().read(ids[0]!)
    assert.deepEqual([shown(reply), reply.incomplete, await count(ids[0]!)], [[], true, 1])
    fake.trouble = null
    assert.deepEqual(shown(await visitor().read(ids[0]!)), ["Still here"])
  })

  test("what is posted while Bluesky does not answer shows up soon after it does", async () => {
    fake.trouble = (what) => (what.includes("getPosts") ? 500 : undefined)
    someone().write(ids[0]!, "Hello?")
    await until(() => fake.log.some((what) => what.includes("getPosts")), "it has asked in vain")
    fake.trouble = null
    await there(ids[0]!, 1)
  })

  test("a page that is out of date, or an address that makes no sense, gets nothing", async () => {
    const { request, browser } = visitor()
    for (const path of ["x", `${"y".repeat(65)}`]) assert.equal((await request(path)).status, 400, path)
    const uri = "at://did:plc:abc234/app.bsky.feed.post/3kabc"
    for (const before of ["", "yesterday", "1e9", "1700000000", "1700000000,x", `x,${uri}`, uri, `1,${uri}\u0000`])
      assert.equal((await request(`${ids[0]}?${new URLSearchParams({ before })}`)).status, 400, before)
    assert.deepEqual(shown(await visitor().read(ids[0]!, `1700000000.123456,${uri}`)), [], "there may be none")
    const headers = { ...browser.headers(), "x-cohere-protocol": "1" }
    assert.equal((await server.app.request(`/api/talk/${ids[0]}`, { headers })).status, 409)
    const reply = await request(ids[0]!)
    assert.equal(reply.headers.get("cache-control"), "no-store")
  })
})

test("a long conversation comes in parts, and each post is in one of them, whenever they were written", async () => {
  const people = Array.from({ length: 5 }, () => someone())
  const start = Date.now() - 1_000_000
  // Three at a time in the same instant, so that some of them are at the edge of a part. The last twenty do not even
  // fit into one.
  const at = (i: number) => start + Math.min(10, Math.floor(i / 3)) * 1_000
  for (let i = 0; i < 50; i++) people[i % 5]!.write(ids[0]!, String(i), { at: at(i) })
  await there(ids[0]!, 50)
  const seen: string[] = []
  let [before, parts]: [string | undefined, number] = [undefined, 0]
  do {
    const { threads, next } = await visitor().read(ids[0]!, before)
    seen.push(...threads.map(said))
    const times = threads.map(({ at }) => at)
    assert.deepEqual(
      times,
      [...times].sort((a, b) => b - a),
    )
    before = next ?? undefined
    parts++
  } while (before && parts < 10)
  assert.deepEqual(
    seen.map(Number).sort((a, b) => a - b),
    Array.from({ length: 50 }, (_, i) => i),
  )
  assert.equal(parts, 4)
})

test("nobody can fill the site: after fifty in a day, more of them stay out", async () => {
  const [ann, bob] = [someone(), someone()]
  for (let i = 0; i < 60; i++) ann.write(ids[i % 3]!, String(i))
  bob.write(ids[0]!, "Is there still room?")
  await heard()
  const { count } = await server.sql`select from posts where author = ${ann.did}`
  assert.equal(count, 50)
  assert.equal((await server.sql`select from posts where author = ${bob.did}`).count, 1)
  await server.sql`update posts set heard_at = heard_at - interval '1 day'`
  ann.write(ids[0]!, "Another day")
  await heard()
  assert.equal((await server.sql`select from posts where author = ${ann.did}`).count, 51)
})

describe("reporting one", () => {
  const reportAll = async (question: string, uri: string, people: Here[]) => {
    for (const one of people) assert.equal(await one.report(question, uri), 200)
  }

  test("nobody sees it any more once enough people have", async () => {
    const [ann, ...others] = await Promise.all(Array.from({ length: ENOUGH_REPORTS + 1 }, () => somebody()))
    const uri = ann!.write(ids[0]!, "Something awful.")
    await there(ids[0]!, 1)
    await reportAll(ids[0]!, uri, others.slice(1))
    await reportAll(ids[0]!, uri, others.slice(1))
    assert.equal(await ann!.report(ids[0]!, uri), 200, "her own does not count")
    assert.equal(await count(ids[0]!), 1)
    assert.equal((await others[1]!.read(ids[0]!)).threads[0]!.reported, true)
    assert.equal((await others[0]!.read(ids[0]!)).threads[0]!.reported, undefined)
    await reportAll(ids[0]!, uri, others.slice(0, 1))
    assert.deepEqual([shown(await visitor().read(ids[0]!)), await count(ids[0]!)], [[], 0])
  })

  test("counts for the post, whichever question it was seen with", async () => {
    const [ann, ...others] = await Promise.all(Array.from({ length: ENOUGH_REPORTS + 1 }, () => somebody()))
    const card = { external: { uri: page(ids[1]!), title: "", description: "" } }
    const uri = ann!.write(ids[0]!, "Something awful, twice.", { record: { embed: card } })
    await there(ids[0]!, 1)
    await there(ids[1]!, 1)
    await reportAll(ids[0]!, uri, others.slice(1))
    // Nobody counts twice.
    await reportAll(ids[1]!, uri, others.slice(1))
    assert.deepEqual([await count(ids[0]!), await count(ids[1]!)], [1, 1])
    await reportAll(ids[1]!, uri, others.slice(0, 1))
    assert.deepEqual([await count(ids[0]!), await count(ids[1]!)], [0, 0])
    const [reported, ...more] = (await owner(server.app, REVIEW_KEY).queue()).reported
    assert.deepEqual([reported!.uri, reported!.reports, reported!.held, more.length], [uri, ENOUGH_REPORTS, true, 0])
  })

  test("is marked for whoever did, wherever they see it", async () => {
    const [ann, bob] = [someone(), await somebody()]
    const card = { external: { uri: page(ids[1]!), title: "", description: "" } }
    const uri = ann.write(ids[0]!, "Here and there", { record: { embed: card } })
    await there(ids[1]!, 1)
    await bob.report(ids[0]!, uri)
    assert.equal((await bob.read(ids[1]!)).threads[0]!.reported, true)
  })

  test("is not forgotten if everybody who did is gone, as long as nobody else gets to see it", async () => {
    const [ann, bob, ...others] = await Promise.all(Array.from({ length: ENOUGH_REPORTS + 2 }, () => somebody()))
    const [uri, other] = [ann!.write(ids[0]!, "Something awful."), ann!.write(ids[0]!, "Something else.")]
    await there(ids[0]!, 2)
    await bob!.report(ids[0]!, other)
    await reportAll(ids[0]!, uri, others)
    for (const one of [bob!, ...others]) assert.equal((await one.browser.forget()).status, 200)
    const boss = owner(server.app, REVIEW_KEY)
    const { reported } = await boss.queue()
    assert.deepEqual(
      reported.map((each) => [each.uri, each.questionId, each.reports, each.held]),
      [[uri, ids[0], 0, true]],
    )
    assert.equal(await count(ids[0]!), 1)
    assert.equal((await boss.settlePost(uri, "keep")).done, "kept")
    assert.equal(await count(ids[0]!), 2)
  })

  test("only whoever is signed in can, and only what makes sense", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    const uri = ann.write(ids[0]!, "Leave me alone.")
    await there(ids[0]!, 1)
    assert.equal(await visitor().report(ids[0]!, uri), 401)
    for (const body of [{}, { uri: 7 }, { uri: "https://bsky.app/" }, null, [uri]])
      assert.equal((await bob.request(`${ids[0]}/report`, body)).status, 400)
    assert.equal((await bob.request("x/report", { uri })).status, 400)
    assert.equal((await bob.request(`${ids[0]}/report`, { uri }, { "content-type": "text/plain" })).status, 415)
    assert.equal(await bob.report(ids[1]!, uri), 200, "there is none, and that is all right")
    assert.equal((await server.sql`select from reports`).length, 0)
  })

  test("an owner can keep it, and then it stays, whoever else reports it, until it says something else", async () => {
    const [ann, ...others] = await Promise.all(Array.from({ length: ENOUGH_REPORTS + 2 }, () => somebody()))
    const uri = ann!.write(ids[0]!, "Somebody has to say it.")
    const other = ann!.write(ids[1]!, "Nobody minds this one.")
    await there(ids[0]!, 1)
    await there(ids[1]!, 1)
    await reportAll(ids[1]!, other, others.slice(0, 1))
    await reportAll(ids[0]!, uri, others.slice(0, ENOUGH_REPORTS))
    const boss = owner(server.app, REVIEW_KEY)
    const { reported } = await boss.queue()
    assert.deepEqual(
      reported.map((each) => [each.uri, each.questionId, each.reports, each.held, each.post && said(each.post)]),
      [
        [uri, ids[0], ENOUGH_REPORTS, true, "Somebody has to say it."],
        [other, ids[1], 1, false, "Nobody minds this one."],
      ],
    )
    assert.deepEqual(await boss.settlePost(uri, "keep"), { done: "kept", already: false })
    assert.deepEqual(await boss.settlePost(uri, "keep"), { done: "kept", already: true })
    await reportAll(ids[0]!, uri, others)
    assert.equal(await count(ids[0]!), 1)
    assert.deepEqual(
      (await boss.queue()).reported.map((each) => each.uri),
      [other],
    )
    fake.edit(uri, "And now something awful.", { link: page(ids[0]!) })
    await until(async () => (await boss.queue()).reported.length === 2, "it is to be looked at once more")
  })

  test("an owner can take it away for good, whatever becomes of it on Bluesky", async () => {
    const [ann, bob] = [someone(), await somebody()]
    const uri = ann.write(ids[0]!, "Buy cheap watches!")
    ann.post("Really cheap!", { answers: uri })
    await there(ids[0]!, 2)
    await bob.report(ids[0]!, uri)
    const boss = owner(server.app, REVIEW_KEY)
    assert.deepEqual(await boss.settlePost(uri, "remove"), { done: "removed", already: false })
    assert.deepEqual(await boss.settlePost(uri, "remove"), { done: "removed", already: true })
    assert.deepEqual([shown(await visitor().read(ids[0]!)), await count(ids[0]!)], [[], 0])
    fake.edit(uri, "Buy cheaper watches!", { link: page(ids[0]!) })
    ann.post("Even cheaper!", { answers: uri })
    ann.post("As I said", { quotes: uri })
    await heard()
    assert.deepEqual([(await boss.queue()).reported, await count(ids[0]!)], [[], 0])
    assert.equal((await server.sql`select from posts where author = ${ann.did}`).length, 2)
    fake.remove(uri)
    await until(async () => (await boss.settlePost(uri, "keep")).done === "gone", "it is gone")
  })

  test("whatever nobody gets to see stays out of sight, also if it is about something else by then", async () => {
    const [ann, ...others] = await Promise.all(Array.from({ length: ENOUGH_REPORTS + 1 }, () => somebody()))
    const boss = owner(server.app, REVIEW_KEY)
    const [held, removed] = [ann!.write(ids[0]!, "Buy this!"), ann!.write(ids[0]!, "Buy that!")]
    await there(ids[0]!, 2)
    await reportAll(ids[0]!, held, others)
    await boss.settlePost(removed, "remove")
    for (const uri of [held, removed]) fake.edit(uri, "Buy both!", { link: page(ids[1]!) })
    await heard()
    assert.deepEqual([await count(ids[0]!), await count(ids[1]!)], [0, 0])
    const { reported } = await boss.queue()
    assert.deepEqual(
      reported.map((each) => [each.uri, each.questionId, each.held]),
      [[held, ids[1], true]],
    )
    for (const uri of [held, removed]) fake.edit(uri, "Buy nothing!", { link: page(ids[0]!) })
    await heard()
    assert.deepEqual([await count(ids[0]!), await count(ids[1]!)], [0, 0])
    assert.deepEqual(shown(await visitor().read(ids[0]!)), [])
    assert.equal((await boss.settlePost(held, "keep")).done, "kept")
    assert.deepEqual([await count(ids[0]!), await count(ids[1]!)], [1, 0])
  })

  test("an owner can keep somebody out, with everything of theirs", async () => {
    const [ann, bob] = [someone(), await somebody()]
    const uri = ann.write(ids[0]!, "One")
    ann.write(ids[1]!, "Two")
    bob.write(ids[1]!, "Three")
    await there(ids[0]!, 1)
    await there(ids[1]!, 2)
    await bob.report(ids[0]!, uri)
    const boss = owner(server.app, REVIEW_KEY)
    assert.deepEqual(await boss.settlePost(uri, "keep out"), { done: "kept out", already: false })
    assert.deepEqual(await boss.settlePost(uri, "keep out"), { done: "kept out", already: true })
    assert.deepEqual([await count(ids[0]!), await count(ids[1]!)], [0, 1])
    ann.write(ids[2]!, "I am back!")
    await heard()
    assert.deepEqual([await count(ids[2]!), (await boss.queue()).reported], [0, []])
    assert.equal((await server.sql`select from posts where author = ${ann.did}`).length, 2)
  })

  test("the owners hear of it even while Bluesky does not answer, and can still decide", async () => {
    const [ann, bob] = [someone(), await somebody()]
    const uri = ann.write(ids[0]!, "Hm")
    await there(ids[0]!, 1)
    await bob.report(ids[0]!, uri)
    fake.trouble = () => 500
    await server.talk.look([uri], { fresh: true })
    const boss = owner(server.app, REVIEW_KEY)
    assert.deepEqual((await boss.queue()).reported, [{ uri, questionId: ids[0], post: null, reports: 1, held: false }])
    assert.equal((await boss.settlePost(uri, "remove")).done, "removed")
    fake.trouble = null
  })

  test("only an owner decides, and only what makes sense", async () => {
    const ann = someone()
    const uri = ann.write(ids[0]!, "Leave me alone.")
    await there(ids[0]!, 1)
    assert.equal((await owner(server.app, "a wrong key, that nobody has").request("posts", { uri })).status, 403)
    const boss = owner(server.app, REVIEW_KEY)
    assert.equal((await boss.request("posts", { uri, action: "explode" })).status, 400)
    assert.equal((await boss.request("posts", { uri: "x", action: "remove" })).status, 400)
    assert.equal(await count(ids[0]!), 1)
  })

  test("deleting your account here takes your reports along, and leaves what you say on Bluesky alone", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    const uri = bob.write(ids[0]!, "I am staying.")
    ann.write(ids[0]!, "I am leaving.")
    await there(ids[0]!, 2)
    await ann.report(ids[0]!, uri)
    assert.equal((await ann.browser.forget()).status, 200)
    assert.equal((await server.sql`select from reports`).length, 0)
    const { threads } = await bob.read(ids[0]!)
    assert.deepEqual(
      threads.map((thread) => [said(thread), thread.here]),
      [
        ["I am leaving.", undefined],
        ["I am staying.", true],
      ],
    )
  })
})

describe("listening", () => {
  test("goes on after the line was cut, and nothing gets lost in between", async () => {
    const ann = someone()
    ann.write(ids[0]!, "One")
    await there(ids[0]!, 1)
    fake.hangUp()
    ann.write(ids[0]!, "Two")
    ann.write(ids[0]!, "Three")
    await there(ids[0]!, 3)
    await until(() => fake.listeners === 1, "it listens again")
  })

  test("goes on after a post that nobody can make sense of", async () => {
    const [heard, lines]: [string[], string[]] = [[], []]
    const stream = listen({
      streams: [fake.url.replace("http", "ws")],
      from: null,
      hear({ uri }) {
        heard.push(uri)
        if (heard.length === 1) throw new Error("What is this?")
      },
      log: (line) => lines.push(line),
    })
    try {
      await until(() => fake.listeners === 2, "it listens")
      const posts = [someone().post("One"), someone().post("Two")]
      await until(() => heard.length === 2, "both are heard")
      assert.deepEqual([heard, lines], [posts, ["Could not make sense of a post on Bluesky: What is this?"]])
    } finally {
      await stream.close()
    }
  })

  test("goes on where the server before has stopped, and knows what that one knew", async () => {
    const [ann, bob] = [someone(), someone()]
    const top = ann.write(ids[0]!, "One")
    await there(ids[0]!, 1)
    const now = Date.now()
    await heard()
    const noted = () => server.sql`select from heard where until >= ${new Date(now)}`
    await until(async () => (await noted()).length === 1, "it is written down")
    // Another one on the same database, while this one is still there. It does everything twice, and no harm.
    const bluesky = createBluesky(fake.url, { retryMs: 1 })
    const other = createTalk({ sql: server.sql, bluesky, origin: () => ORIGIN, noteMs: 20, retryMs: 10 })
    other.start()
    await until(() => fake.listeners === 2, "both of them listen")
    bob.post("Two", { answers: top })
    await there(ids[0]!, 2)
    await heard()
    await other.close()
    await until(() => fake.listeners === 1, "one of them has left")
    assert.equal((await server.sql`select from posts where question_id = ${ids[0]!}`).length, 2)
    assert.equal(await countMismatches(server.sql), 0)
  })

  test("waits for a database that is only just starting up, but not for one that says no", async () => {
    const other = await startServer()
    const [id] = await addQuestions(other.sql, 1, "talk")
    // Each post is noted in a transaction of its own.
    let problems: string[] = []
    const sql = new Proxy(other.sql, {
      get(target, name) {
        const code = name === "begin" && problems.shift()
        if (!code) return Reflect.get(target, name)
        return () => Promise.reject(Object.assign(new Error("Not now"), { name: "PostgresError", code }))
      },
    })
    const [log, lines]: [typeof console.error, unknown[]] = [console.error, []]
    console.error = (...line) => lines.push(line.join(" "))
    const talk = createTalk({ sql, bluesky: createBluesky(fake.url), origin: () => ORIGIN, retryMs: 0.01 })
    try {
      talk.start()
      await until(() => fake.listeners === 2, "it listens")
      const posts = () => other.sql`select uri from posts order by heard_at`
      problems = Array(12).fill("57P03")
      const first = someone().write(id!, "Good morning")
      await until(async () => (await posts()).length === 1, "it has waited")
      problems = Array(5).fill("22P05")
      someone().write(id!, "It does not like this one")
      const last = someone().write(id!, "But this one")
      await until(async () => (await posts()).length === 2, "it goes on")
      assert.deepEqual(
        (await posts()).map(({ uri }) => uri),
        [first, last],
      )
      assert.deepEqual(lines, Array(3).fill("Could not make a note of what is on Bluesky: Not now"))
    } finally {
      console.error = log
      await talk.close()
      await other.close()
    }
  })

  test("a server that is told to stop does so at once, whatever it is waiting for", async () => {
    const nowhere = createBluesky("http://127.0.0.1:9", { retryMs: 1 })
    const other = createTalk({ sql: server.sql, bluesky: nowhere, origin: () => ORIGIN, retryMs: 60_000 })
    const never = createTalk({ sql: server.sql, bluesky: nowhere, origin: () => ORIGIN })
    other.start()
    await new Promise((done) => setTimeout(done, 100))
    const began = Date.now()
    await Promise.all([other.close(), never.close()])
    assert.ok(Date.now() - began < 1_000)
  })
})

test("in a crowd of writers, reporters and leavers, nobody ever gets stuck", async () => {
  const crowd = await Promise.all(Array.from({ length: 12 }, () => somebody()))
  const boss = owner(server.app, REVIEW_KEY)
  const any = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)]!
  const some = ids.slice(0, 4)
  const uris = () => [...fake.posts.keys()]
  await Promise.all(
    crowd.map(async (one, i) => {
      for (let round = 0; round < 6; round++) {
        const uri = one.write(any(some), `Round ${round} of ${i}.`)
        one.post("Yes!", { answers: any(uris()) })
        one.post("Look!", { quotes: any(uris()) })
        await one.browser.push({ [any(some)]: any([1, 0, -1]), [any(some)]: any([1, 0, -1]) })
        const statuses = await Promise.all([one.report(any(some), any(uris())), any(crowd).report(any(some), uri)])
        assert.ok(
          // They may be gone by now, or have reported too many.
          statuses.every((status) => [200, 401, 429].includes(status)),
          String(statuses),
        )
        await one.read(any(some))
        if (round % 3 === 1) fake.remove(any(uris()))
        if (round % 3 === 2) fake.edit(any(uris()), "Something else", { link: page(any(some)) })
        if (round === 3 && i % 4 === 0) one.there.gone = "AccountDeactivated"
        if (round === 4 && i % 3 === 0) await boss.settlePost(any(uris()), any(["keep", "remove", "keep out"]))
      }
    }),
  )
  await Promise.all(crowd.slice(0, 6).map((one) => one.browser.forget()))
  await server.sql`truncate kept_out`
  await heard()
  assert.equal(await countMismatches(server.sql), 0)
})

test("the tallies go back to nothing when an owner empties the table", async () => {
  someone().write(ids[0]!, "Not for long.")
  await there(ids[0]!, 1)
  await server.sql`truncate posts cascade`
  assert.equal(await count(ids[0]!), 0)
})

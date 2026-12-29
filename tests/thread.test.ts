import assert from "node:assert/strict"
import { after, before, beforeEach, describe, test } from "node:test"
import { setTimeout } from "node:timers/promises"
import { createBluesky } from "../server/bluesky.ts"
import { MOST_ANSWERS, type TalkResponse, type Thread, type ThreadResponse, type WriteReply } from "../shared/talk.ts"
import { type Somebody, startBluesky } from "./bluesky.ts"
import {
  addQuestions,
  allowPosting,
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

/** One whole thread about a question: everything below its first post, and which post each of them answers. */

let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer
let ids: string[]
before(async () => {
  fake = await startBluesky()
  server = await startServer({ bluesky: createBluesky(fake.url, { retryMs: 1 }) })
  ids = await addQuestions(server.sql, 12, "thread")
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
  fake.people.length = fake.log.length = fake.heard.length = 0
  fake.posts.clear()
  fake.trouble = null
})

let asked = 0
/** A question that no test before this one has said anything about. */
const question = () => ids[asked++]!
const page = (id: string) => `${ORIGIN}/q/${id}`
const NOTHING: ThreadResponse = { thread: null, incomplete: false, forMembers: false }

/** What a page asks about the conversations, for whoever is signed in. */
function reading(account: SignedIn | null) {
  const request = (path: string, body?: unknown) =>
    server.app.request(`/api/talk/${path}`, {
      headers: { ...headersOf(account), ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    })
  const read = async <Reply>(path: string): Promise<Reply> => {
    const response = await request(path)
    assert.equal(response.status, 200)
    return (await response.json()) as Reply
  }
  return {
    request,
    list: (id: string) => read<TalkResponse>(id),
    /** The thread that this post is in. */
    thread: (id: string, post: string) => read<ThreadResponse>(`${id}/thread?${new URLSearchParams({ post })}`),
  }
}
const visitor = () => reading(null)

/** Somebody with an account at Bluesky, who has never been here. */
function someone(about: Partial<Somebody> = {}) {
  const did = newDid()
  const there: Somebody = { did, handle: handleOf(did), follows: [], ...about }
  fake.people.push(there)
  return { did, there, posts: (text: string, says: Parameters<typeof fake.post>[2] = {}) => fake.post(did, text, says) }
}
/** And somebody who has signed in here. */
async function somebody(about: Partial<Somebody> = {}) {
  const other = someone(about)
  const account = signIn(server.sql, { did: other.did })
  await account.ready
  return { ...other, ...account, ...reading(account) }
}

const count = async (id: string) =>
  (await server.sql<{ posts: number }[]>`select posts from question_stats where question_id = ${id}`)[0]?.posts ?? 0
const there = (id: string, posts: number, ms?: number) =>
  until(async () => (await count(id)) === posts, `there are ${posts} about ${id}`, ms)
/** Which posts a thread shows, and what each of them answers. */
const nested = ({ replies }: Thread) => replies.map(({ uri, parent }) => [uri, parent])

describe("a whole thread", () => {
  test("comes with everything below it, the oldest first, and each answer says what it answers", async () => {
    const [ann, ben, cat] = [someone(), someone(), await somebody()]
    const id = question()
    const top = ann.posts("The beginning.", { link: page(id) })
    const one = ben.posts("An answer.", { answers: top })
    const two = ann.posts("To the answer.", { answers: one })
    const three = ben.posts("And to that.", { answers: two })
    const four = ann.posts("To the beginning again.", { answers: top })
    const five = ben.posts("Below that.", { answers: four })
    const six = ann.posts("And one more at the top.", { answers: top })
    await there(id, 7)
    const all = [
      [one, top],
      [two, one],
      [three, two],
      [four, top],
      [five, four],
      [six, top],
    ]

    // Whichever of its posts the page knows, it is the same thread.
    for (const post of [top, three, six]) {
      const { thread, incomplete, forMembers } = await cat.thread(id, post)
      assert.deepEqual([thread?.uri, thread?.parent, thread?.more], [top, undefined, 0])
      assert.deepEqual(nested(thread!), all)
      assert.deepEqual([incomplete, forMembers], [false, false])
    }
    assert.deepEqual(
      await visitor().thread(id, two),
      await cat.thread(id, top),
      "nobody of them is here, so it is the same",
    )

    // The list has the first few of them, with the same to say about each.
    const [listed] = (await cat.list(id)).threads
    assert.deepEqual([nested(listed!), listed!.more, listed!.parent], [all.slice(0, 4), 2, undefined])
    const whole = (await cat.thread(id, top)).thread!
    assert.deepEqual(listed!.replies, whole.replies.slice(0, 4))
    assert.deepEqual({ ...listed, replies: [], more: 0 }, { ...whole, replies: [], more: 0 })
  })

  test("that begins with an answer to something that is not here has nothing above it", async () => {
    const [ann, ben] = [someone(), someone()]
    const id = question()
    const elsewhere = ann.posts("Nothing to do with the question.")
    const top = ben.posts("But this has.", { answers: elsewhere, link: page(id) })
    const below = ann.posts("So it has.", { answers: top })
    await there(id, 2)
    const { thread } = await visitor().thread(id, below)
    assert.deepEqual([thread?.uri, thread?.parent, nested(thread!)], [top, undefined, [[below, top]]])
    assert.equal((await visitor().list(id)).threads[0]!.parent, undefined)
    assert.deepEqual(await visitor().thread(id, elsewhere), NOTHING)
  })

  test("has so many answers at most, and says how many more there are", async () => {
    const [ann, ...others] = Array.from({ length: 6 }, () => someone())
    const id = question()
    const top = ann!.posts("Everybody has something to say about this.", { link: page(id) })
    // Nobody gets to write all of them: a day's worth of each is all that is kept.
    const answers = Array.from({ length: MOST_ANSWERS + 5 }, (_, n) =>
      others[n % others.length]!.posts(`Answer ${n + 1}.`, { answers: top }),
    )
    await there(id, answers.length + 1, 30_000)
    const { thread, incomplete } = await visitor().thread(id, answers.at(-1)!)
    assert.deepEqual(
      thread!.replies.map(({ uri }) => uri),
      answers.slice(0, MOST_ANSWERS),
    )
    assert.deepEqual([thread!.more, incomplete], [5, false])
  })

  test("has room for later answers if many of the oldest are not for whoever asks", async () => {
    const [ann, ...others] = Array.from({ length: 6 }, () => someone())
    const cat = await somebody()
    const loud = someone({ blocks: [cat.did] })
    const id = question()
    const top = ann!.posts("Everybody has something to say about this.", { link: page(id) })
    // The first to answer blocks Cat, and has a lot to say. All of that is there for everybody else.
    const early = Array.from({ length: 25 }, (_, n) => loud.posts(`First of all ${n + 1}.`, { answers: top }))
    const later = Array.from({ length: MOST_ANSWERS + 5 }, (_, n) =>
      others[n % others.length]!.posts(`Answer ${n + 1}.`, { answers: top }),
    )
    await there(id, 1 + early.length + later.length, 60_000)

    const forAll = (await visitor().thread(id, top)).thread!
    assert.deepEqual(
      forAll.replies.map(({ uri }) => uri),
      [...early, ...later].slice(0, MOST_ANSWERS),
    )
    assert.equal(forAll.more, 30)
    // Cat gets as many, and none of them is missing in between: only what was written last has to wait on Bluesky.
    const { thread, incomplete } = await cat.thread(id, top)
    assert.deepEqual(
      thread!.replies.map(({ uri }) => uri),
      later.slice(0, MOST_ANSWERS),
    )
    assert.deepEqual([thread!.more, incomplete], [30, false], "what is not for them is among the rest")

    // An answer that Cat writes from here now is the newest of all, so it is among the rest as well. Whoever wrote it
    // has it from the reply to that, and the thread does not bring it again.
    const app = server.another({ posting: server.posting() })
    assert.equal((await allowPosting(app, fake, cat)).news, "ready")
    // So many posts at once are a little ahead of the clock here, because no two of them have the same time.
    const latest = Math.max(...fake.heard.map(({ at }) => at))
    while (Date.now() <= latest) await setTimeout(5)
    const sent = await app.request(`/api/talk/${id}/post`, {
      method: "POST",
      headers: { ...headersOf(cat), "content-type": "application/json" },
      body: JSON.stringify({ key: "the-key-of-one-more-answer", text: "And here is mine.", parent: top }),
    })
    const reply = (await sent.json()) as WriteReply
    assert.ok("post" in reply, JSON.stringify(reply))
    assert.deepEqual([reply.root, reply.post.parent], [top, top])
    const after = (await cat.thread(id, reply.post.uri)).thread!
    assert.deepEqual(
      [after.uri, after.replies.length, after.more, after.replies.some(({ uri }) => uri === reply.post.uri)],
      [top, MOST_ANSWERS, 31, false],
    )
  })

  test("shows nobody what the list would not show them", async () => {
    const [ann, ben] = [someone(), someone()]
    const shy = someone({ labels: [{ src: "", val: "!no-unauthenticated" }] })
    shy.there.labels![0]!.src = shy.did
    const cat = await somebody()
    const dan = someone({ blocks: [cat.did] })
    const eve = someone({ blocks: [ann.did] })
    const id = question()
    const top = ann.posts("The beginning.", { link: page(id) })
    const fine = ben.posts("Fine.", { answers: top })
    const forMembers = shy.posts("Only for whoever is signed in.", { answers: top })
    const notForCat = dan.posts("By somebody who blocks Cat.", { answers: top })
    // Below a post of somebody whom its author blocks, an answer is for nobody.
    eve.posts("By somebody who blocks Ann.", { answers: top })
    const unwanted = ben.posts("Ann has hidden this.", { answers: top })
    fake.posts.get(top)!.hides = [unwanted]
    const held = ben.posts("Reported by many.", { answers: top })
    const removed = ben.posts("Taken away by an owner.", { answers: top })
    const away = ben.posts("Bluesky does not show it any more.", { answers: top })
    const reported = ben.posts("Reported by Cat alone.", { answers: top })
    const below = ann.posts("An answer to the one that is held.", { answers: held })
    await there(id, 11)
    await server.sql`update posts set status = 'held' where uri = ${held}`
    await server.sql`update posts set status = 'hidden' where uri = ${removed}`
    await server.sql`update posts set away_since = now() where uri = ${away}`
    assert.equal((await cat.request(`${id}/report`, { uri: reported })).status, 200)

    // First of all, while Bluesky does not say who blocks whom: then nobody is shown of whom that is not known.
    fake.trouble = (what) => (what.includes("getRelationships") ? 500 : undefined)
    const unsure = await cat.thread(id, top)
    assert.deepEqual([unsure.thread, unsure.incomplete], [null, true])
    fake.trouble = null

    const forCat = await cat.thread(id, fine)
    assert.deepEqual(nested(forCat.thread!), [
      [fine, top],
      [forMembers, top],
      [reported, top],
      // What it answers is not among them, so the page puts it right below the first post.
      [below, held],
    ])
    assert.deepEqual(
      forCat.thread!.replies.map(({ reported }) => reported),
      [undefined, undefined, true, undefined],
    )
    assert.deepEqual([forCat.incomplete, forCat.forMembers], [false, false])

    const forAll = await visitor().thread(id, fine)
    assert.deepEqual(nested(forAll.thread!), [
      [fine, top],
      [notForCat, top],
      [reported, top],
      [below, held],
    ])
    assert.deepEqual([forAll.incomplete, forAll.forMembers], [false, true])

    // The list says the same, to each of them. It has room for four answers, and that is how many there are.
    for (const [reader, whole] of [
      [cat, forCat],
      [visitor(), forAll],
    ] as const) {
      const list = await reader.list(id)
      assert.deepEqual(list.threads[0]!.replies, whole.thread!.replies)
      assert.deepEqual([list.threads[0]!.more, list.forMembers], [whole.thread!.more, whole.forMembers])
    }
    // Seven of the ten are there for somebody. What is held or taken away or gone from Bluesky is there for nobody.
    assert.equal(forAll.thread!.more, 7 - 4)
  })

  test("is not there if its first post is not, or if nobody has said which one is meant", async () => {
    const [ann, ben, cat] = [someone(), someone(), await somebody()]
    const [id, other] = [question(), question()]
    const top = ann.posts("The beginning.", { link: page(id) })
    const below = ben.posts("An answer.", { answers: top })
    const elsewhere = ann.posts("About another question.", { link: page(other) })
    await there(id, 2)
    await there(other, 1)
    assert.equal((await cat.thread(id, below)).thread?.uri, top)

    assert.deepEqual(await cat.thread(id, elsewhere), NOTHING, "it is about another question")
    assert.deepEqual(await cat.thread(other, below), NOTHING)
    assert.deepEqual(await cat.thread(id, `at://${ann.did}/app.bsky.feed.post/3kaaaaaaaaaaa`), NOTHING)
    assert.deepEqual(await cat.thread("thread-999", top), NOTHING)
    for (const wrong of [`${id}/thread`, `${id}/thread?post=`, `${id}/thread?post=nonsense`, `no/thread?post=${top}`])
      assert.equal((await cat.request(wrong)).status, 400, wrong)

    const becomes = {
      "reported by many": () => server.sql`update posts set status = 'held' where uri = ${top}`,
      "taken away by an owner": () => server.sql`update posts set status = 'hidden' where uri = ${top}`,
      "gone from Bluesky": () => server.sql`update posts set away_since = now() where uri = ${top}`,
    }
    for (const [what, change] of Object.entries(becomes)) {
      await change()
      for (const post of [top, below]) assert.deepEqual(await cat.thread(id, post), NOTHING, what)
      await server.sql`update posts set status = 'live', away_since = null where uri = ${top}`
    }
    await server.sql`update questions set status = 'hidden' where id = ${id}`
    assert.deepEqual(await cat.thread(id, below), NOTHING, "the question is gone")
    await server.sql`update questions set status = 'live' where id = ${id}`
    assert.equal((await cat.thread(id, below)).thread?.uri, top)
  })
})

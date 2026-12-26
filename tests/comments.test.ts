import assert from "node:assert/strict"
import { after, before, beforeEach, describe, test } from "node:test"
import { createBluesky } from "../server/bluesky.ts"
import {
  type Comment,
  type CommentReply,
  type CommentsResponse,
  checkComment,
  ENOUGH_REPORTS,
  MAX_COMMENT,
  newCommentId,
  tidyComment,
} from "../shared/comments.ts"
import type { SyncResponse } from "../shared/protocol.ts"
import { type Somebody, startBluesky } from "./bluesky.ts"
import {
  addQuestions,
  handleOf,
  heldUp,
  newQuestion,
  owner,
  person,
  signIn,
  startServer,
  type TestServer,
  until,
} from "./helpers.ts"

/** What people have to say about a question, and who gets to read it. */

const REVIEW_KEY = "correct horse battery staple"

let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer
let ids: string[]
before(async () => {
  fake = await startBluesky()
  server = await startServer({ bluesky: createBluesky(fake.url, { retryMs: 1 }), reviewKey: REVIEW_KEY })
  ids = await addQuestions(server.sql, 60, "talk")
})
after(async () => {
  await server.close()
  await fake.close()
})
beforeEach(async () => {
  await server.sql`delete from users`
  fake.people.length = fake.log.length = 0
  fake.trouble = null
})

async function somebody() {
  const account = signIn(server.sql)
  await account.ready
  const there: Somebody = { did: account.did, handle: handleOf(account.did), follows: [] }
  fake.people.push(there)
  const browser = person(server.app, account)
  const request = (method: string, path: string, body?: unknown) =>
    server.app.request(`/api/comments/${path}`, {
      method,
      headers: { ...browser.headers(), ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    })
  const send = async (question: string, body: string, id = newCommentId()): Promise<CommentReply> => {
    const response = await request("POST", question, { id, body })
    assert.equal(response.status, 200)
    return (await response.json()) as CommentReply
  }
  return {
    ...account,
    there,
    browser,
    request,
    send,
    write: async (question: string, body: string): Promise<Comment> => {
      const reply = await send(question, body)
      assert.ok("comment" in reply, JSON.stringify(reply))
      return reply.comment
    },
    read: async (question: string, before?: string): Promise<CommentsResponse> => {
      const response = await request("GET", `${question}${before ? `?before=${before}` : ""}`)
      assert.equal(response.status, 200)
      return (await response.json()) as CommentsResponse
    },
    remove: async (id: string) => (await request("DELETE", id)).status,
    report: async (id: string) => (await request("POST", `${id}/report`)).status,
  }
}
type Here = Awaited<ReturnType<typeof somebody>>

const words = ({ comments }: CommentsResponse) => comments.map(({ body }) => body)
/** What browsers hear about how many there are. */
const counted = (pulled: SyncResponse, id: string) => pulled.stats.find((row) => row[0] === id)?.[8]
const count = async (id: string) =>
  (await server.sql<{ comments: number }[]>`select comments from question_stats where question_id = ${id}`)[0]!.comments

test("everybody who is signed in reads them, the newest first, with a name but not with an answer", async () => {
  const [ann, bob] = [await somebody(), await somebody()]
  await ann.browser.push({ [ids[0]!]: 1 })
  await ann.write(ids[0]!, "I grew up near one of these.")
  await bob.write(ids[0]!, "And I would like to hear more about that!")
  const { comments, next, incomplete } = await bob.read(ids[0]!)
  assert.deepEqual([next, incomplete], [null, false])
  assert.deepEqual(
    comments.map(({ body, by }) => [body, by.did]),
    [
      ["And I would like to hear more about that!", bob.did],
      ["I grew up near one of these.", ann.did],
    ],
  )
  assert.deepEqual(Object.keys(comments[1]!).sort(), ["at", "body", "by", "id"])
  assert.deepEqual(comments[1]!.by, { did: ann.did, handle: handleOf(ann.did), name: null, avatar: null })
  assert.ok(Math.abs(Date.now() - comments[1]!.at) < 60_000)
  assert.deepEqual(words(await ann.read(ids[1]!)), [], "nobody has said anything about the other one")
})

test("nobody else gets to read or write any, and nothing keeps a copy", async () => {
  const ann = await somebody()
  const { id } = await ann.write(ids[0]!, "Only for those who are here.")
  const visitor = person(server.app, null).headers()
  const json = { ...visitor, "content-type": "application/json" }
  const body = JSON.stringify({ id: newCommentId(), body: "Hello?" })
  for (const [method, path, init] of [
    ["GET", ids[0]!, { headers: visitor }],
    ["POST", ids[0]!, { headers: json, body }],
    ["DELETE", id, { headers: visitor }],
    ["POST", `${id}/report`, { headers: visitor }],
  ] as const)
    assert.equal((await server.app.request(`/api/comments/${path}`, { method, ...init })).status, 401, method + path)
  assert.equal((await ann.request("GET", ids[0]!)).headers.get("cache-control"), "no-store")
  assert.deepEqual(words(await ann.read(ids[0]!)), ["Only for those who are here."])
})

describe("writing one", () => {
  test("its words are tidied, but it may have paragraphs", () => {
    assert.equal(tidyComment("  One   thing.\r\n\r\n\r\n\n And\tanother\u200b. \n"), "One thing.\n\nAnd another.")
    assert.equal(tidyComment("a\u2028b"), "a\nb")
    assert.deepEqual(
      ["", " \n ", "\u200b", "👍", "?", "a".repeat(MAX_COMMENT), "a".repeat(MAX_COMMENT + 1)].map((text) =>
        checkComment(tidyComment(text)),
      ),
      ["empty", "empty", "empty", null, null, null, "long"],
    )
    assert.equal(checkComment("👍".repeat(MAX_COMMENT)), null, "characters are counted the way people do")
  })

  test("nothing that is empty, too long or makes no sense gets in", async () => {
    const ann = await somebody()
    assert.deepEqual(await ann.send(ids[0]!, "  \n "), { problem: "empty" })
    assert.deepEqual(await ann.send(ids[0]!, "a".repeat(MAX_COMMENT + 1)), { problem: "long" })
    assert.deepEqual(await ann.send("no-such-question", "Hello."), { problem: "gone" })
    for (const body of [{}, { id: "short", body: "Hi." }, { id: `${newCommentId()}'`, body: "Hi." }, [], null])
      assert.equal((await ann.request("POST", ids[0]!, body)).status, 400)
    assert.equal((await ann.request("POST", "a b", { id: newCommentId(), body: "Hi." })).status, 400)
    assert.equal(await count(ids[0]!), 0)
  })

  test("sending it twice does it once, also at the same moment", async () => {
    const ann = await somebody()
    const id = newCommentId()
    const replies = await Promise.all([1, 2, 3].map(() => ann.send(ids[0]!, "Is this on?", id)))
    for (const reply of [...replies, await ann.send(ids[0]!, "Is this on?", id)])
      assert.equal("comment" in reply && reply.comment.id, id)
    assert.deepEqual([words(await ann.read(ids[0]!)), await count(ids[0]!)], [["Is this on?"], 1])
  })

  test("nobody can take the place of somebody else's", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    const { id } = await ann.write(ids[0]!, "This is mine.")
    assert.deepEqual(await bob.send(ids[0]!, "This is mine now.", id), { problem: "gone" })
    assert.deepEqual(words(await bob.read(ids[0]!)), ["This is mine."])
  })

  test("only about questions that everybody can see", async () => {
    const ann = await somebody()
    const reviewing = server.another({ reviewQuestions: true })
    const question = newQuestion("May I ask you something?")
    await person(reviewing, ann).push({}, [question])
    assert.deepEqual(await ann.send(question.id, "First!"), { problem: "gone" })
    await ann.write(ids[59]!, "Soon nobody can read this.")
    await server.sql`update questions set status = 'hidden' where id = ${ids[59]!}`
    assert.deepEqual(words(await ann.read(ids[59]!)), [])
    assert.deepEqual(await ann.send(ids[59]!, "Hello?"), { problem: "gone" })
  })

  test("after ten at once, somebody has to wait for a while, and nobody else does", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    for (let i = 0; i < 10; i++) await ann.write(ids[i]!, `This is number ${i}.`)
    assert.deepEqual(await ann.send(ids[11]!, "One more!"), { problem: "limit" })
    await bob.write(ids[11]!, "Hello.")
  })
})

test("a long conversation comes in parts, and nothing gets lost in between", async () => {
  const ann = await somebody()
  await server.sql`
    insert into comments (id, question_id, author_id, body, created_at)
    select 'comment' || lpad(n::text, 9, '0'), ${ids[0]!}, ${ann.id}::bigint, n::text,
           -- Three at a time in the same instant.
           now() - interval '1 day' - (n / 3) * interval '1.234567 seconds'
    from generate_series(0, 119) n`
  const seen: string[] = []
  let next: string | undefined
  for (let i = 0; i < 3; i++) {
    const page = await ann.read(ids[0]!, next)
    seen.push(...words(page))
    next = page.next ?? undefined
  }
  assert.equal(next, undefined)
  assert.deepEqual(
    [...new Set(seen)].map(Number).sort((a, b) => a - b),
    [...Array(120).keys()],
  )
  assert.ok(seen.length <= 124, "hardly any of them come twice")
  assert.equal((await ann.request("GET", `${ids[0]!}?before=soon`)).status, 400)
})

describe("how many there are", () => {
  test("goes to everybody along with the tallies, whether they are signed in or not", async () => {
    const [ann, visitor] = [await somebody(), person(server.app, null)]
    assert.equal(counted(await visitor.sync(), ids[3]!), 0)
    const comment = await ann.write(ids[3]!, "One.")
    assert.equal(counted(await visitor.sync(), ids[3]!), 1)
    await ann.write(ids[3]!, "Two.")
    assert.equal(counted(await visitor.sync(), ids[3]!), 2)
    assert.equal(await ann.remove(comment.id), 200)
    assert.equal(counted(await visitor.sync(), ids[3]!), 1)
    const quiet = await visitor.sync()
    assert.deepEqual(quiet.stats, [])
  })

  test("is right after many people have written at the same moment", async () => {
    const crowd = await Promise.all(Array.from({ length: 12 }, somebody))
    await Promise.all(crowd.flatMap((one) => [0, 1, 2].map((i) => one.write(ids[i]!, `Here is ${one.did}.`))))
    assert.deepEqual(await Promise.all([0, 1, 2].map((i) => count(ids[i]!))), [12, 12, 12])
  })

  test("goes back to nothing when an owner empties the table", async () => {
    const ann = await somebody()
    await ann.write(ids[0]!, "Not for long.")
    await server.sql`truncate comments cascade`
    assert.equal(await count(ids[0]!), 0)
  })
})

describe("taking one back", () => {
  test("only whoever wrote it can do that, and they can do it twice", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    const { id } = await ann.write(ids[0]!, "On second thought…")
    assert.equal(await bob.remove(id), 200)
    assert.equal((await bob.read(ids[0]!)).comments.length, 1)
    assert.deepEqual([await ann.remove(id), await ann.remove(id)], [200, 200])
    assert.deepEqual([(await bob.read(ids[0]!)).comments, await count(ids[0]!)], [[], 0])
  })

  test("deleting everything takes all of them along, and what they have reported", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    const { id } = await bob.write(ids[0]!, "I am staying.")
    await ann.write(ids[0]!, "I am leaving.")
    await ann.write(ids[1]!, "Goodbye!")
    await ann.report(id)
    assert.equal((await ann.browser.forget()).status, 200)
    assert.deepEqual(words(await bob.read(ids[0]!)), ["I am staying."])
    assert.deepEqual([await count(ids[0]!), await count(ids[1]!)], [1, 0])
    assert.equal((await server.sql`select from reports`).length, 0)
  })

  test("whoever is gone from Bluesky is gone here with everything they wrote, until they are back", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    await ann.write(ids[0]!, "See you later.")
    await ann.write(ids[1]!, "Maybe.")
    const setGone = (gone_at: Date | null) => server.sql`update users set gone_at = ${gone_at} where id = ${ann.id}`
    await setGone(new Date())
    assert.deepEqual([words(await bob.read(ids[0]!)), await count(ids[0]!), await count(ids[1]!)], [[], 0, 0])
    assert.deepEqual(words(await ann.read(ids[0]!)), ["See you later."], "they still see it themselves")
    await setGone(null)
    assert.deepEqual([words(await bob.read(ids[0]!)), await count(ids[0]!)], [["See you later."], 1])
  })
})

describe("whoever blocks somebody on Bluesky", () => {
  test("reads nothing of theirs here, and they read nothing either", async () => {
    const [ann, bob, cleo] = [await somebody(), await somebody(), await somebody()]
    ann.there.blocks = [bob.did]
    await ann.write(ids[0]!, "This is Ann.")
    await bob.write(ids[0]!, "This is Bob.")
    assert.deepEqual(words(await ann.read(ids[0]!)), ["This is Ann."])
    assert.deepEqual(words(await bob.read(ids[0]!)), ["This is Bob."])
    assert.deepEqual(words(await cleo.read(ids[0]!)), ["This is Bob.", "This is Ann."])
  })

  test("is not found out if Bluesky does not say, so those are left out, and the page says so", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    await ann.write(ids[0]!, "This is Ann.")
    await bob.write(ids[0]!, "This is Bob.")
    fake.trouble = () => 500
    const unsure = await ann.read(ids[0]!)
    assert.deepEqual([words(unsure), unsure.incomplete], [["This is Ann."], true])
    fake.trouble = null
    const sure = await ann.read(ids[0]!)
    assert.deepEqual([words(sure), sure.incomplete], [["This is Bob.", "This is Ann."], false])
    fake.trouble = () => 500
    assert.equal((await ann.read(ids[0]!)).incomplete, false, "it remembers that for a while")
  })
})

describe("reporting one", () => {
  const reportAll = async (id: string, people: Here[]) => {
    for (const one of people) assert.equal(await one.report(id), 200)
  }

  test("nobody sees it any more once enough people have, except whoever wrote it", async () => {
    const [ann, ...others] = await Promise.all(Array.from({ length: ENOUGH_REPORTS + 1 }, somebody))
    const { id } = await ann!.write(ids[0]!, "Something awful.")
    await reportAll(id, others.slice(1))
    await reportAll(id, others.slice(1))
    assert.equal(await ann!.report(id), 200, "her own does not count")
    assert.deepEqual([(await others[0]!.read(ids[0]!)).comments.length, await count(ids[0]!)], [1, 1])
    assert.equal((await others[1]!.read(ids[0]!)).comments[0]!.reported, true)
    await reportAll(id, others.slice(0, 1))
    assert.deepEqual([(await others[0]!.read(ids[0]!)).comments, await count(ids[0]!)], [[], 0])
    assert.deepEqual(
      (await ann!.read(ids[0]!)).comments.map(({ held }) => held),
      [true],
    )
  })

  test("an owner can keep it, and then it stays, whoever else reports it", async () => {
    const [ann, ...others] = await Promise.all(Array.from({ length: ENOUGH_REPORTS + 2 }, somebody))
    const { id } = await ann!.write(ids[0]!, "Somebody has to say it.")
    const other = await ann!.write(ids[1]!, "Nobody minds this one.")
    await reportAll(other.id, others.slice(0, 1))
    await reportAll(id, others.slice(0, ENOUGH_REPORTS))
    const boss = owner(server.app, REVIEW_KEY)
    const { reported } = await boss.queue()
    assert.deepEqual(
      reported.map((each) => [each.id, each.questionId, each.reports, each.held, each.by.did]),
      [
        [id, ids[0], ENOUGH_REPORTS, true, ann!.did],
        [other.id, ids[1], 1, false, ann!.did],
      ],
    )
    assert.deepEqual(await boss.settleComment(id, "keep"), { done: "kept", already: false })
    assert.deepEqual(await boss.settleComment(id, "keep"), { done: "kept", already: true })
    await reportAll(id, others)
    assert.deepEqual([words(await others[0]!.read(ids[0]!)), await count(ids[0]!)], [["Somebody has to say it."], 1])
    assert.deepEqual(
      (await boss.queue()).reported.map((each) => each.id),
      [other.id],
    )
  })

  test("an owner can take it away for good, and can think better of it", async () => {
    const [ann, bob] = [await somebody(), await somebody()]
    const { id } = await ann.write(ids[0]!, "Buy cheap watches!")
    await bob.report(id)
    const boss = owner(server.app, REVIEW_KEY)
    assert.deepEqual(await boss.settleComment(id, "remove"), { done: "removed", already: false })
    assert.deepEqual(await boss.settleComment(id, "remove"), { done: "removed", already: true })
    assert.deepEqual([(await ann.read(ids[0]!)).comments, await count(ids[0]!)], [[], 0])
    assert.deepEqual(await ann.send(ids[0]!, "Buy cheap watches!", id), { problem: "gone" })
    assert.deepEqual((await boss.queue()).reported, [])
    assert.deepEqual(await boss.settleComment(id, "keep"), { done: "kept", already: false })
    assert.equal(await count(ids[0]!), 1)
    await ann.remove(id)
    assert.deepEqual(await boss.settleComment(id, "keep"), { done: "gone", already: true })
  })

  test("only an owner decides, and only what makes sense", async () => {
    const ann = await somebody()
    const { id } = await ann.write(ids[0]!, "Leave me alone.")
    assert.equal((await owner(server.app, "a wrong key, that nobody has").request(`comments/${id}`, {})).status, 403)
    const boss = owner(server.app, REVIEW_KEY)
    assert.equal((await boss.request(`comments/${id}`, { action: "explode" })).status, 400)
    assert.equal((await boss.request("comments/x", { action: "remove" })).status, 400)
    assert.equal(await count(ids[0]!), 1)
  })
})

test("in a crowd of writers, reporters and leavers, nobody ever gets stuck", async () => {
  const crowd = await Promise.all(Array.from({ length: 16 }, somebody))
  const written: string[] = []
  const boss = owner(server.app, REVIEW_KEY)
  const any = <T>(list: T[]): T => list[Math.floor(Math.random() * list.length)]!
  await Promise.all(
    crowd.map(async (one, i) => {
      for (let round = 0; round < 6; round++) {
        const reply = await one.send(any(ids.slice(0, 4)), `Round ${round} of ${i}.`)
        if ("comment" in reply) written.push(reply.comment.id)
        await one.browser.push({ [any(ids.slice(0, 4))]: any([1, 0, -1]) })
        const statuses = await Promise.all([one.report(any(written)), any(crowd).report(any(written))])
        assert.ok(
          statuses.every((status) => status === 200 || status === 401),
          String(statuses),
        )
        if (round % 3 === 1) await one.remove(any(written))
        if (round === 3 && i % 4 === 0)
          await server.sql`update users set gone_at = case when gone_at is null then now() end where id = ${one.id}`
        if (round === 4 && i % 3 === 0) await boss.settleComment(any(written), any(["keep", "remove"]))
      }
    }),
  )
  await Promise.all(crowd.slice(0, 8).map((one) => one.browser.forget()))
  const wrong = await server.sql`
    select question_id from question_stats s where comments <> (
      select count(*) from comments c join users u on u.id = c.author_id
      where c.question_id = s.question_id and c.status = 'live' and u.gone_at is null)`
  assert.equal(wrong.length, 0)
})

test("somebody who deletes everything while they send one leaves nothing behind", async () => {
  const ann = await somebody()
  const leaving = server.sql.begin(async (tx) => {
    await tx`select from users where id = ${ann.id} for update`
    const sent = ann.request("POST", ids[0]!, { id: newCommentId(), body: "One last thing." })
    await until(async () => (await heldUp(server.sql)) === 1, "it waits")
    await tx`delete from users where id = ${ann.id}`
    return { sent }
  })
  const response = await (await leaving).sent
  assert.deepEqual([response.status, await response.json()], [200, { problem: "gone" }])
  assert.equal(await count(ids[0]!), 0)
})

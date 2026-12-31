import assert from "node:assert/strict"
import { readFile } from "node:fs/promises"
import { join } from "node:path"
import { after, afterEach, before, test } from "node:test"
import type { Sql } from "../server/db.ts"
import type { Choice } from "../shared/protocol.ts"
import { browser, closeAll, offline, online, type Tab } from "./browser.ts"
import {
  countMismatches,
  newDid,
  newEpoch,
  newQuestion,
  owner,
  person,
  root,
  signIn,
  startServer,
  type TestServer,
} from "./helpers.ts"

/** Going back to an earlier moment, the way the README says. */

const KEY = "correct horse battery staple"

let server: TestServer
before(async () => {
  server = await startServer({ reviewQuestions: true, reviewKey: KEY, behindProxy: true })
})
afterEach(closeAll)
after(() => server.close())

/** Keeps everything as it is now, and gives back the way to get there again. */
async function backUp(sql: Sql): Promise<() => Promise<void>> {
  const tables = ["topics", "users", "sessions", "questions", "votes", "posts", "reports", "kept_out", "heard"]
  for (const table of tables) await sql.unsafe(`create table backup_${table} as table ${table}`)
  return async () => {
    for (const table of ["users", "questions", "topics", "removed", "forgotten", "kept_out", "heard"])
      await sql`delete from ${sql(table)}`
    await sql`insert into topics select * from backup_topics`
    await sql`insert into users overriding system value select * from backup_users`
    await sql`insert into sessions select * from backup_sessions`
    const columns = sql(["id", "topic_id", "body", "author_id", "status", "created_at"])
    await sql`insert into questions (${columns}) select ${columns} from backup_questions`
    await sql`insert into votes select * from backup_votes`
    await sql`insert into posts select * from backup_posts order by root is not null`
    await sql`insert into reports select * from backup_reports`
    await sql`insert into kept_out select * from backup_kept_out`
    await sql`insert into heard select * from backup_heard`
  }
}

/** What the old database writes down for the copy. The lines with a backslash are for psql. */
async function writeDown(sql: Sql, since: Date): Promise<string> {
  const script = await readFile(join(root, "scripts/since.sql"), "utf8")
  const results = await sql.unsafe(script.replace(/^\\.*$/gm, "").replaceAll(":'since'", `'${since.toISOString()}'`))
  return [results].flat(2).flatMap(Object.values).join("\n")
}

test("whoever goes back to a backup loses none of the answers that browsers still have", async () => {
  const { sql, app } = server
  const publish = async (id: string, body: string, topicId = "topic-a") => {
    const settled = await owner(app, KEY).settle(id, { action: "publish", body, topicId })
    assert.deepEqual(settled, { done: "live", already: false })
  }
  const ask = async ({ engine }: Tab, body: string, choice: Choice | null) => {
    const question = newQuestion(body)
    engine.ask(question)
    if (choice !== null) engine.answer(question.id, choice)
    await engine.flush()
    return question.id
  }
  const [ann, bob, eve] = [browser(app), browser(app), browser(app)]
  const device = browser(app)
  device.use(signIn(sql, ann.account))
  const phone = await device.visit()
  const same = await ask(ann, "Is this one fine as it is?", 1)
  const passed = await ask(ann, "Is this one hard to answer?", 0)
  const other = await ask(ann, "is this one ok like taht??", 1)
  const late = await ask(phone, "Is anybody without a connection?", null)
  await Promise.all([bob, eve].map((page) => page.engine.flush()))
  // One question is there for everybody already, and they talk about it on Bluesky.
  const open = await ask(ann, "Is there anything to say about this?", null)
  await publish(open, "Is there anything to say about this?")
  let posts = 0
  const post = async (author: string, root: string | null = null) => {
    const uri = `at://${author}/app.bsky.feed.post/3k${++posts}`
    await sql`
      insert into posts (question_id, uri, author, root, away_since, posted_at, heard_at)
      values (${open}, ${uri}, ${author}, ${root}, null, now(), now())`
    return uri
  }
  const listened = (until: string) => sql`
    insert into heard (until) values (${until}) on conflict (id) do update set until = excluded.until`
  const seller = newDid()
  const stays = await post(ann.account.did)
  const goes = await post(bob.account.did, stays)
  const wrong = await post(seller)
  await listened("2026-12-24 12:00:00Z")
  const [moment] = await sql<{ now: Date }[]>`select now()`
  const goBack = await backUp(sql)

  // Since then she has said something that did not arrive before the words changed, and everybody sees all four.
  device.state.network = offline
  phone.engine.answer(late, 1)
  await publish(same, "Is this one fine as it is?")
  await publish(passed, "Is this one hard to answer?")
  await publish(other, "Is this one fine like that?")
  await publish(late, "Is anybody without electricity?")
  // Somebody was new, and has asked something as well. Somebody else has deleted everything.
  const dora = browser(app)
  const asked = await ask(dora, "Is this from somebody new?", -1)
  await sql`insert into topics (id, parent_id, name) values ('topic-new', 'area', 'New topic')`
  await publish(asked, "Is this from somebody new?", "topic-new")
  await sql`insert into questions (id, topic_id, body, refines, spicy, priority)
    values ('variation', 'topic-new', 'Is this from a new visitor today?', ${asked}, true, 'low')`
  for (const { engine } of [ann, bob, dora]) await engine.flush()
  ann.engine.answer(other, -1)
  for (const { engine } of [bob, dora]) for (const id of [same, passed, other, late]) engine.answer(id, 1)
  for (const { engine } of [ann, bob, dora]) await engine.flush()
  await eve.engine.forget()
  const top = await post(eve.account.did)
  const newer = await post(dora.account.did, top)
  const reported = await app.request(`/api/talk/${open}/report`, {
    method: "POST",
    headers: { ...person(app, bob.account).headers(), "content-type": "application/json" },
    body: JSON.stringify({ uri: newer }),
  })
  assert.equal(reported.status, 200)
  await sql`delete from posts where uri = ${goes}`
  await owner(app, KEY).settlePost(wrong, "keep out")
  await listened("2026-12-26 12:00:00Z")

  const since = await writeDown(sql, moment!.now)
  await goBack()
  await sql.unsafe(since)
  await newEpoch(sql)

  assert.equal((await sql`select from users where did = ${eve.account.did}`).length, 0, "gone is gone")
  // Whoever has signed in since then has to do it once more, and is the same person.
  await dora.engine.flush()
  assert.equal(dora.store.connection.signedOut, true)
  const [found] = await sql<{ id: string }[]>`select id::text from users where did = ${dora.account.did}`
  assert.equal(found?.id, dora.account.id)
  dora.use(signIn(sql, dora.account))
  device.state.network = online
  for (const { engine } of [ann, phone, bob, await dora.visit()]) await engine.flush()
  const { stats, questions } = await person(app, null).sync()
  const variation = questions.find((q) => q.id === "variation")
  assert.equal(variation?.refines, asked)
  assert.equal(variation?.spicy, true)
  assert.equal(variation?.priority, "low")
  const totals = Object.entries({ same, passed, other, late, asked }).map(([name, id]) => [
    name,
    stats.find((row) => row[0] === id)?.slice(1, 4),
  ])
  assert.deepEqual(Object.fromEntries(totals), {
    same: [3, 0, 0],
    passed: [2, 0, 0],
    other: [2, 0, 1],
    late: [2, 0, 0],
    asked: [0, 0, 1],
  })
  assert.equal(await countMismatches(sql), 0)

  const left = await sql<{ uri: string; status: string }[]>`select uri, status from posts`
  assert.deepEqual(Object.fromEntries(left.map(({ uri, status }) => [uri, status])), {
    [stays]: "live",
    [top]: "live",
    [newer]: "live",
    [wrong]: "hidden",
  })
  assert.equal(stats.find((row) => row[0] === open)?.[8], 3)
  assert.deepEqual([...(await sql`select uri from reports`)], [{ uri: newer }])
  assert.deepEqual([...(await sql`select did from kept_out`)], [{ did: seller }])
  assert.deepEqual([...(await sql`select until from heard`)], [{ until: new Date("2026-12-26T12:00:00Z") }])
})

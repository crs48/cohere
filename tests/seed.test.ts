import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { seed } from "../server/migrate.ts"
import { askedByVisitor, checkBody, tidyBody } from "../shared/ask.ts"
import type { Background, BackgroundsResponse, SourceKind } from "../shared/background.ts"
import { arrange, SORTS } from "../src/lib/arrange.ts"
import { Store } from "../src/sync/store.ts"
import { newQuestion, person, root, said, startServer, type TestServer } from "./helpers.ts"

let server: TestServer
before(async () => {
  server = await startServer({ reviewQuestions: false })
})
after(() => server.close())

interface Area {
  id: string
  topics: { id: string; questions: { id: string; body: string; spicy?: boolean }[] }[]
}
const readSeed = async (): Promise<Area[]> => JSON.parse(await readFile(join(root, "seed", "questions.json"), "utf8"))

/** Seed from an edited copy of the file, as if you had changed it and deployed. */
async function seedWith(edit: (areas: Area[]) => void): Promise<void> {
  const directory = await mkdtemp(join(tmpdir(), "cohere-seed-"))
  const areas = await readSeed()
  edit(areas)
  await mkdir(join(directory, "seed"))
  await writeFile(join(directory, "seed", "questions.json"), JSON.stringify(areas))
  await seed(server.sql, directory)
}
const live = async (id: string) =>
  (await server.sql`select body, status, changed_xid::text from questions where id = ${id}`)[0]

test("every starter question follows the rules everybody else has to follow", async () => {
  const questions = (await readSeed()).flatMap((area) => area.topics.flatMap((topic) => topic.questions))
  assert.ok(questions.length >= 400)
  for (const { id, body, spicy } of questions) {
    if (spicy !== undefined) assert.equal(typeof spicy, "boolean", id)
    assert.equal(checkBody(body), null, id)
    assert.equal(tidyBody(body), body, id)
    assert.equal(askedByVisitor(id), false, id)
  }
  assert.equal(new Set(questions.map((q) => q.id)).size, questions.length)
})

/** So many letters there is room for on the card beside a question. What is known has a place only on its own page. */
const ROOM = { about: 270, agree: 245, disagree: 245, origin: 330, facts: 500 }

test("whatever it says about a starter question is complete, and every number in it leads somewhere", async () => {
  const kinds: Record<SourceKind, true> = {
    wiki: true,
    news: true,
    study: true,
    data: true,
    law: true,
    opinion: true,
    read: true,
    video: true,
    post: true,
  }
  const topics = new Map((await readSeed()).flatMap((area) => area.topics.map((topic) => [topic.id, topic])))
  const directory = join(root, "seed", "background")
  // The guide for whoever writes them is in the same folder, and it is no topic.
  const files = (await readdir(directory)).filter((file) => file.endsWith(".json"))
  for (const file of files) {
    const topic = topics.get(file.replace(/\.json$/, ""))
    assert.ok(topic, `${file} is not called like a topic`)
    const texts = JSON.parse(await readFile(join(directory, file), "utf8")) as Record<string, Background>
    for (const [id, { links, ...about }] of Object.entries(texts)) {
      assert.ok(
        topic.questions.some((question) => question.id === id),
        `${id} is not a question in ${topic.id}`,
      )
      assert.deepEqual(Object.keys(about).sort(), ["about", "agree", "disagree", "facts", "origin"], id)
      for (const [name, text] of Object.entries(about)) {
        assert.ok(text.trim() === text && text.length >= 40 && text.length <= 600, `${id}: how long ${name} is`)
        // The card beside a question shows all of it at once, and nobody can scroll there (see src/components/peek.tsx).
        const { length } = text.replace(/\[\d+\]/g, "")
        assert.ok(length <= ROOM[name as keyof typeof ROOM], `${id}: ${name} has ${length} letters`)
        for (const [mark, number] of text.matchAll(/\[(\d+)\]/g))
          assert.ok(links[Number(number) - 1], `${id}: ${mark} in ${name} leads nowhere`)
      }
      assert.ok(links.length > 0, `${id} has no links`)
      assert.equal(new Set(links.map(({ url }) => url)).size, links.length, `${id} has the same link twice`)
      for (const { kind, title, url, from, date } of links) {
        assert.ok(kinds[kind], `${id}: "${kind}" is not a kind of link`)
        assert.ok(title && from, `${id}: ${url} has no name`)
        assert.match(url, /^https?:\/\/[^\s]+$/, id)
        assert.equal(new URL(url).href, url, id)
        if (date !== undefined) assert.match(date, /^\d{4}(-\d\d(-\d\d)?)?$/, `${id}: ${url}`)
      }
    }
  }
})

test("a visitor gets a background for every starter question, including the spicy ones", async (t) => {
  const fresh = await startServer()
  t.after(() => fresh.close())
  await seed(fresh.sql, root)
  const response = await fresh.app.request("/api/background", { headers: person(fresh.app, null).headers() })
  assert.equal(response.status, 200)
  const { rows } = (await response.json()) as BackgroundsResponse
  const got = new Map(rows)
  const starters = (await readSeed()).flatMap((area) => area.topics.flatMap((topic) => topic.questions))
  const missing = starters.filter(({ id }) => !got.get(id)).map(({ id }) => id)
  assert.deepEqual(missing, [], "See npm run background todo for missing statements")
  assert.equal(rows.length, starters.length)
})

test("every starter reaches the right lists when you turn the pepper on and off", async (t) => {
  const fresh = await startServer()
  t.after(() => fresh.close())
  await seed(fresh.sql, root)
  const store = new Store()
  store.applyResponse(await person(fresh.app, null).sync())
  const starters = (await readSeed()).flatMap((area) => area.topics.flatMap((topic) => topic.questions))

  for (const on of [false, true, false]) {
    store.setSpicy(on)
    const expected = starters
      .filter((q) => on || !q.spicy)
      .map((q) => q.id)
      .sort()
    for (const sort of SORTS) {
      const { ids } = arrange(store, { sort, topicId: null, show: "all", search: "", seed: 0 })
      assert.deepEqual(ids.sort(), expected, sort)
    }
    for (const { id, body, spicy } of starters) {
      assert.equal(store.question(id)?.body, on || !spicy ? body : undefined, id)
    }
  }
})

test("somebody who already asked the same thing keeps their question", async () => {
  const first = (await readSeed())[0]!.topics[0]!.questions[0]!
  const theirs = newQuestion(first.body.toUpperCase())
  await person(server.app).push([said(theirs.id, 1)], [theirs])
  await seed(server.sql, root)
  assert.equal(await live(first.id), undefined)
  assert.equal((await live(theirs.id))?.status, "live")
  const [count] = await server.sql`select count(*)::int as n from questions`
  assert.equal(count!.n, (await readSeed()).flatMap((a) => a.topics.flatMap((t) => t.questions)).length)
})

test("starting again changes nothing", async () => {
  const before =
    await server.sql`select id, changed_xid::text from questions union all select id, changed_xid::text from topics order by 1`
  await Promise.all([seed(server.sql, root), seed(server.sql, root)])
  const after =
    await server.sql`select id, changed_xid::text from questions union all select id, changed_xid::text from topics order by 1`
  assert.deepEqual([...after], [...before])
})

test("a matching starter changes only the pepper on a question somebody already asked", async () => {
  const author = person(server.app)
  const body = "Couples should have separate bank accounts."
  const theirs = newQuestion(body.toUpperCase())
  await author.push([said(theirs.id, 1)], [theirs])
  const id = "spicy-duplicate"
  const add = (spicy?: boolean) =>
    seedWith((areas) => {
      areas[0]!.topics[0]!.questions.push({ id, body, spicy })
    })
  const read = async () => (await author.sync()).questions.find((q) => q.id === theirs.id)
  await add(true)
  const marked = await read()
  assert.equal(marked?.spicy, true)
  assert.equal(marked?.body, theirs.body)
  assert.equal(marked?.topicId, theirs.topicId)
  assert.equal(marked?.by?.did, author.account!.did)
  assert.equal(await live(id), undefined)
  const before = await live(theirs.id)
  await add(true)
  assert.deepEqual(await live(theirs.id), before)
  await add()
  const unmarked = await read()
  assert.ok(unmarked && !("spicy" in unmarked))
  const { stats } = await person(server.app, null).sync()
  assert.equal(stats.find((row) => row[0] === theirs.id)?.[1], 1)
})

test("marking and unmarking a question as spicy reaches browsers without changing any answers", async () => {
  const id = "spicy-test"
  const add = (spicy?: boolean) =>
    seedWith((areas) => {
      areas[0]!.topics[0]!.questions.push({ id, body: "Some things are better left unsaid.", spicy })
    })
  await add(true)
  const reader = person(server.app)
  const read = async () => (await reader.sync()).questions.find((question) => question.id === id)
  assert.equal((await read())?.spicy, true)
  await reader.push({ [id]: 1 })
  await add()
  const unmarked = await read()
  assert.ok(unmarked && !("spicy" in unmarked))
  await add(true)
  assert.equal((await read())?.spicy, true)
  const { stats } = await person(server.app, null).sync()
  assert.equal(stats.find((row) => row[0] === id)?.[1], 1)
})

test("what you delete stays away", async () => {
  const last = (await readSeed()).at(-1)!
  const [topic, neighbour] = last.topics as [Area["topics"][0], Area["topics"][0]]
  const single = neighbour.questions[0]!
  await server.sql`delete from questions where id = ${single.id} or topic_id = ${topic.id}`
  await server.sql`delete from topics where id = ${topic.id}`
  // Not even something new in the file can bring back the topic it belongs to.
  await seedWith((areas) => {
    areas.at(-1)!.topics[0]!.questions.push({ id: "new-one-001", body: "Is there still a place for this one?" })
  })
  assert.equal(await live(single.id), undefined)
  assert.equal(await live("new-one-001"), undefined)
  assert.equal((await server.sql`select from topics where id = ${topic.id}`).length, 0)
  assert.equal((await live(neighbour.questions[1]!.id))?.status, "live")
})

test("fixing the wording keeps the answers, and a hidden question stays hidden", async () => {
  const [area] = await readSeed()
  const reworded = area!.topics[1]!.questions[0]!
  const hidden = area!.topics[1]!.questions[1]!
  await person(server.app).push({ [reworded.id]: 1 })
  await server.sql`update questions set status = 'hidden' where id = ${hidden.id}`
  await seedWith((areas) => {
    areas[0]!.topics[1]!.questions[0]!.body = "This wording is a good deal clearer than before."
    areas[0]!.topics[1]!.questions[1]!.body = "A new wording does not bring it back."
  })
  assert.equal((await live(reworded.id))?.body, "This wording is a good deal clearer than before.")
  assert.equal((await live(hidden.id))?.status, "hidden")
  const [stats] = await server.sql`select agree from question_stats where question_id = ${reworded.id}`
  assert.equal(stats!.agree, 1)
})

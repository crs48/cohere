import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { createBackgrounds } from "../server/backgrounds.ts"
import { seed } from "../server/migrate.ts"
import type { Background, BackgroundsResponse } from "../shared/background.ts"
import { newEpoch, person, startServer, type TestServer, untilSettled } from "./helpers.ts"

/** What there is to know about a question, on its way from the files to the browser. */

let server: TestServer
let directory: string
before(async () => {
  server = await startServer()
  directory = await mkdtemp(join(tmpdir(), "cohere-background-"))
  await mkdir(join(directory, "seed", "background"), { recursive: true })
})
after(async () => {
  await server.close()
  await rm(directory, { recursive: true })
})

const about = (what: string): Background => ({
  about: `This is about ${what}.`,
  origin: "Somebody thought of it.",
  agree: "It is true.",
  disagree: "It is not.",
  facts: "Nobody knows for sure.[1]",
  links: [{ kind: "wiki", title: what, url: "https://en.wikipedia.org/wiki/Main_Page", from: "Wikipedia" }],
})

/** Deploy with these questions and what there is to know about them, one topic for each letter. */
async function deploy(topics: Record<string, Record<string, Background | null>>): Promise<void> {
  const areas = [
    {
      id: "sky",
      name: "Sky",
      description: "",
      topics: Object.entries(topics).map(([id, questions]) => ({
        id: `topic-${id}`,
        name: id,
        description: "",
        questions: Object.keys(questions).map((id) => ({ id, body: `This is the question with the name ${id}.` })),
      })),
    },
  ]
  await writeFile(join(directory, "seed", "questions.json"), JSON.stringify(areas))
  for (const [id, questions] of Object.entries(topics)) {
    const known = Object.entries(questions).filter(([, background]) => background)
    await writeFile(
      join(directory, "seed", "background", `topic-${id}.json`),
      JSON.stringify(Object.fromEntries(known)),
    )
  }
  await seed(server.sql, directory)
}

const visitor = () => person(server.app, null).headers()
const get = (path = "", headers: Record<string, string> = {}, app = server.app) =>
  app.request(`/api/background${path}`, { headers: { ...visitor(), ...headers } })
const changes = async (known?: BackgroundsResponse, app = server.app): Promise<BackgroundsResponse> => {
  const query = known ? `?since=${known.cursor}&epoch=${encodeURIComponent(known.epoch)}` : ""
  const response = await get(query, {}, app)
  assert.equal(response.status, 200)
  return (await response.json()) as BackgroundsResponse
}
/** Whoever keeps asking hears of a change again until every older transaction has ended, and then not any more. */
async function caughtUp(known: BackgroundsResponse): Promise<BackgroundsResponse> {
  let last = known
  await untilSettled(async () => {
    last = await changes(last)
    return last.rows.length === 0
  }, "nothing is new")
  return last
}

test("everybody gets all of them once, and then only what is new", async () => {
  await deploy({
    a: { "sky-1": about("clouds"), "sky-2": about("rain") },
    b: { "sky-3": about("snow"), "sky-4": null },
  })
  const all = await changes()
  assert.equal(all.reset, true)
  assert.deepEqual(all.rows, [
    ["sky-1", about("clouds")],
    ["sky-2", about("rain")],
    ["sky-3", about("snow")],
  ])
  const known = await caughtUp(all)

  await deploy({ a: { "sky-1": about("clouds"), "sky-2": about("heavy rain") }, b: { "sky-3": null, "sky-4": null } })
  const news = await changes(known)
  assert.equal(news.reset, false)
  assert.deepEqual(news.rows, [
    ["sky-2", about("heavy rain")],
    ["sky-3", null],
  ])
  const later = await caughtUp(news)

  await deploy({
    a: { "sky-1": about("clouds"), "sky-2": about("heavy rain") },
    b: { "sky-3": about("snow"), "sky-4": null },
  })
  assert.deepEqual((await changes(later)).rows, [["sky-3", about("snow")]], "it can come back")
})

test("deploying without any change sends nobody anything", async () => {
  const topics = { a: { "sky-1": about("clouds"), "sky-2": about("heavy rain") }, b: { "sky-3": about("snow") } }
  await deploy(topics)
  const before = await server.sql`select question_id, changed_xid::text from backgrounds order by 1`
  await deploy(topics)
  assert.deepEqual(
    [...(await server.sql`select question_id, changed_xid::text from backgrounds order by 1`)],
    [...before],
  )
})

test("what somebody has written in the database about a question of a visitor stays", async () => {
  await server.sql`insert into questions (id, topic_id, body) values ('u_ofavisitor123', 'topic-a', 'Is this mine?')`
  await server.sql`insert into backgrounds (question_id, body) values ('u_ofavisitor123', ${server.sql.json({ ...about("me") })})`
  await deploy({ a: { "sky-1": about("clouds"), "sky-2": about("heavy rain") }, b: { "sky-3": about("snow") } })
  assert.deepEqual(await (await get("/u_ofavisitor123")).json(), about("me"))
})

test("one on its own, for whoever does not have them yet", async () => {
  assert.deepEqual(await (await get("/sky-1")).json(), about("clouds"))
  for (const id of ["sky-4", "nothing", "x'--"]) assert.equal((await get(`/${encodeURIComponent(id)}`)).status, 404, id)
})

test("nobody hears about a question that nobody can see, until they can", async () => {
  // Another server has none of the replies that this one keeps.
  const all = await changes(undefined, server.another())
  await server.sql`update questions set status = 'hidden' where id = 'sky-1'`
  assert.equal((await get("/sky-1")).status, 404)
  const hidden = await changes(undefined, server.another())
  assert.equal(
    hidden.rows.some(([id]) => id === "sky-1"),
    false,
  )
  const known = await caughtUp(all)
  await server.sql`update questions set status = 'live' where id = 'sky-1'`
  assert.deepEqual((await changes(known)).rows, [["sky-1", about("clouds")]])
})

test("after a restore, everybody gets all of them again", async () => {
  const known = await changes(undefined, server.another())
  await newEpoch(server.sql)
  const again = await changes(known, server.another())
  assert.deepEqual([again.reset, again.rows.length], [true, known.rows.length])
  assert.notEqual(again.epoch, known.epoch)
  // A cursor from the future belongs to a database that is not there any more.
  const lost = await changes({ ...again, cursor: again.cursor + 1_000_000 }, server.another())
  assert.equal(lost.reset, true)
})

test("it comes as small as the browser can take it", async () => {
  // Each of them is read on its own, and where the database stands may be another number by then.
  const rows = (text: Buffer | string) => (JSON.parse(String(text)) as BackgroundsResponse).rows
  const app = server.another()
  const plain = rows(await (await get("", {}, app)).text())
  const br = await get("", { "accept-encoding": "gzip, deflate, br, zstd" }, app)
  assert.equal(br.headers.get("content-encoding"), "br")
  assert.deepEqual(rows(brotliDecompressSync(new Uint8Array(await br.arrayBuffer()))), plain)
  const gzip = await get("", { "accept-encoding": "gzip" }, app)
  assert.equal(gzip.headers.get("content-encoding"), "gzip")
  assert.deepEqual(rows(gunzipSync(new Uint8Array(await gzip.arrayBuffer()))), plain)
  assert.equal(gzip.headers.get("cache-control"), "no-store")
  assert.match(gzip.headers.get("content-type") ?? "", /^application\/json/)
})

test("all of it is only put together once in a while, but never forgets what comes after", async () => {
  let asked = 0
  let now = 0
  const sql = new Proxy(server.sql, {
    get(target, name) {
      if (name === "begin") asked++
      return Reflect.get(target, name)
    },
  })
  const backgrounds = createBackgrounds(sql, () => now)
  const read = async () =>
    JSON.parse(new TextDecoder().decode(await backgrounds.everything("identity"))) as BackgroundsResponse
  const [first] = await Promise.all([read(), read(), read()])
  assert.equal(asked, 1)
  await server.sql`update backgrounds set body = ${server.sql.json({ ...about("fog") })} where question_id = 'sky-1'`
  now = 10 * 60_000 - 1
  assert.deepEqual(await read(), first)
  assert.deepEqual((await backgrounds.since({ epoch: first.epoch, since: first.cursor }))?.rows, [
    ["sky-1", about("fog")],
  ])
  now += 1
  assert.deepEqual((await read()).rows[0], ["sky-1", about("fog")])
})

test("if it goes wrong once, it is tried again", async () => {
  let broken = true
  const sql = new Proxy(server.sql, {
    get(target, name) {
      if (name === "begin" && broken) return () => Promise.reject(new Error("not now"))
      return Reflect.get(target, name)
    },
  })
  const backgrounds = createBackgrounds(sql)
  await assert.rejects(backgrounds.everything("identity"), /not now/)
  broken = false
  assert.ok((await backgrounds.everything("identity")).length > 100)
})

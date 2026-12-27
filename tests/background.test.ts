import assert from "node:assert/strict"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, afterEach, before, beforeEach, describe, mock, test } from "node:test"
import { brotliDecompressSync, gunzipSync } from "node:zlib"
import { deleteDB, openDB } from "idb"
import { createBackgrounds } from "../server/backgrounds.ts"
import { preferredEncoding } from "../server/encode.ts"
import { seed } from "../server/migrate.ts"
import type { Background, BackgroundsResponse } from "../shared/background.ts"
import { plain, sayDate, split } from "../src/lib/citing.ts"
import { Backgrounds } from "../src/sync/backgrounds.ts"
import { closeAll, offline, online, browser as openBrowser } from "./browser.ts"
import { newEpoch, person, startServer, type TestServer, until, untilSettled } from "./helpers.ts"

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
  const cases: [accepted: string | undefined, encoding: string][] = [
    [undefined, "identity"],
    ["", "identity"],
    ["zstd, deflate", "identity"],
    ["gzip;q=1.0, br;q=0", "gzip"],
    ["GZIP ; q=0.5", "gzip"],
    ["gzip, BR;q=0.001", "br"],
    ["br; q=0.000, gzip;q=0", "identity"],
  ]
  for (const [accepted, encoding] of cases) assert.equal(preferredEncoding(accepted), encoding, accepted)
})

test("what has changed since then is only read so often, because it is put together for each of them", async () => {
  await deploy({ s: Object.fromEntries(Array.from({ length: 25 }, (_, i) => [`star-${i}`, about(String(i))])) })
  const app = server.another()
  const { epoch } = await changes(undefined, app)
  const statuses: number[] = []
  while (!statuses.includes(429) && statuses.length < 1_500) {
    const some = Array.from({ length: 25 }, () => get(`?since=1&epoch=${encodeURIComponent(epoch)}`, {}, app))
    statuses.push(...(await Promise.all(some)).map(({ status }) => status))
  }
  assert.deepEqual([...new Set(statuses)].sort(), [200, 429], `after ${statuses.length}`)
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

describe("a browser", () => {
  const HOUR = 60 * 60_000
  let now = 0
  let app: TestServer["app"]
  beforeEach(async () => {
    now = Date.now()
    app = server.another()
    await deploy({ x: { "sea-1": about("one"), "sea-2": about("two"), "sea-3": null } })
  })
  afterEach(async () => {
    closeAll()
    await deleteDB("cohere:backgrounds")
  })

  /** It notes what it asks for. Pages opened later share what the first one has kept. */
  function reader(edition = "the first") {
    // The server from before may still have what was there before.
    const { engine, state } = openBrowser(app)
    const asked: string[] = []
    let network = online
    state.network = (path, init, go) => {
      asked.push(path.replace(/epoch=[^&]+&/, "").replace(/since=\d+/, "since"))
      return network(path, init, go)
    }
    const backgrounds = new Backgrounds(engine, edition, () => now)
    return {
      asked,
      backgrounds,
      connect: (to: typeof online) => {
        network = to
      },
      read: async (id: string) => {
        await backgrounds.look(id)
        const { state, background } = backgrounds.of(id).get()
        return background?.about ?? state
      },
    }
  }

  test("asks for one at a time, until it has all of them", async () => {
    const page = reader()
    assert.equal(page.backgrounds.of("sea-1").get().state, "loading")
    assert.deepEqual(await Promise.all([page.read("sea-1"), page.read("sea-1")]), [
      "This is about one.",
      "This is about one.",
    ])
    assert.deepEqual([await page.read("sea-3"), await page.read("u_somebody")], ["none", "none"])
    await page.read("sea-1")
    assert.deepEqual(page.asked.splice(0), [
      "/api/background/sea-1",
      "/api/background/sea-3",
      "/api/background/u_somebody",
    ])

    await page.backgrounds.keep()
    assert.deepEqual([await page.read("sea-2"), await page.read("sea-3")], ["This is about two.", "none"])
    assert.deepEqual(page.asked, ["/api/background"])
  })

  test("needs no connection once it has them", async () => {
    await reader().backgrounds.keep()
    const later = reader()
    later.connect(offline)
    assert.deepEqual([await later.read("sea-1"), await later.read("sea-3")], ["This is about one.", "none"])
    assert.deepEqual(later.asked, [])
  })

  test("does not keep anybody waiting while it saves all of them", async () => {
    await reader().backgrounds.keep()
    const database = await openDB("cohere:backgrounds")
    const saving = database.transaction(["rows", "meta"], "readwrite")
    let isBusy = true
    const busy = (async () => {
      while (isBusy) await saving.objectStore("meta").get("position")
      await saving.done
      database.close()
    })()
    const page = reader()
    assert.equal(await page.read("sea-1"), "This is about one.")
    assert.deepEqual(page.asked, ["/api/background/sea-1"])
    // Without a connection there is nobody else to ask, so it is worth the wait.
    page.connect(offline)
    const reading = page.read("sea-2")
    await until(() => page.asked.length === 2, "it has asked in vain")
    isBusy = false
    assert.equal(await reading, "This is about two.")
    await busy
  })

  test("says so if it can’t find out, and finds out later", async () => {
    const page = reader()
    page.connect(offline)
    await page.backgrounds.keep()
    assert.equal(await page.read("sea-1"), "offline")
    page.connect(async () => new Response("{}", { status: 503 }))
    assert.equal(await page.read("sea-1"), "offline")
    page.connect(online)
    assert.equal(await page.read("sea-1"), "This is about one.")
  })

  test("asks for news once an hour, and what is on the screen changes with them", async () => {
    const page = reader()
    await page.backgrounds.keep()
    await page.read("sea-1")
    now += HOUR - 1
    await page.backgrounds.keep()
    assert.deepEqual(page.asked.splice(0), ["/api/background"])

    await deploy({ x: { "sea-1": about("one, but better"), "sea-2": null, "sea-3": about("three") } })
    now += 1
    await page.backgrounds.keep()
    assert.deepEqual(page.asked.splice(0), ["/api/background?since"])
    assert.equal(page.backgrounds.of("sea-1").get().background?.about, "This is about one, but better.")
    assert.deepEqual([await page.read("sea-2"), await page.read("sea-3")], ["none", "This is about three."])
    assert.deepEqual(page.asked, [])
  })

  test("asks at once if an update of the site has changed them", async () => {
    await reader().backgrounds.keep()
    await deploy({ x: { "sea-1": about("one, but better"), "sea-2": about("two"), "sea-3": about("three") } })
    const page = reader("the second")
    // What it has is still something to read, but it can’t say any more that there is none.
    assert.deepEqual(
      [await page.read("sea-1"), await page.read("sea-3")],
      ["This is about one.", "This is about three."],
    )
    await page.backgrounds.keep()
    assert.equal(page.backgrounds.of("sea-1").get().background?.about, "This is about one, but better.")
    await page.backgrounds.keep()
    assert.deepEqual(page.asked, ["/api/background/sea-3", "/api/background?since"])
  })

  test("begins anew after a restore", async () => {
    await reader().backgrounds.keep()
    await server.sql`delete from backgrounds where question_id = 'sea-2'`
    await newEpoch(server.sql)
    app = server.another()
    const page = reader()
    assert.equal(await page.read("sea-2"), "This is about two.")
    now += HOUR
    await page.backgrounds.keep()
    assert.deepEqual([await page.read("sea-1"), await page.read("sea-2")], ["This is about one.", "none"])
  })

  test("that has to save data only asks for the ones somebody looks at", async () => {
    const page = reader()
    await page.backgrounds.keep({ sparing: true })
    assert.deepEqual(page.asked, [])
    assert.equal(await page.read("sea-1"), "This is about one.")
    // Once it has all of them, the news are only a little.
    await page.backgrounds.keep()
    now += HOUR
    await page.backgrounds.keep({ sparing: true })
    assert.deepEqual(page.asked, ["/api/background/sea-1", "/api/background", "/api/background?since"])
  })

  test("that has no room for all of them does not ask for them again and again", async () => {
    const refuse = mock.method(IDBObjectStore.prototype, "put", () => {
      throw new DOMException("Full", "QuotaExceededError")
    })
    try {
      const page = reader()
      await page.read("sea-1")
      await deploy({ x: { "sea-1": about("one, but better"), "sea-2": about("two"), "sea-3": null } })
      await page.backgrounds.keep()
      await page.backgrounds.keep()
      assert.deepEqual(page.asked.splice(0), ["/api/background/sea-1", "/api/background"])
      assert.equal(page.backgrounds.of("sea-1").get().background?.about, "This is about one, but better.")
      assert.equal(await page.read("sea-2"), "This is about two.")
      now += HOUR
      await page.backgrounds.keep()
      assert.deepEqual(page.asked, ["/api/background/sea-2", "/api/background"])
    } finally {
      refuse.mock.restore()
    }
  })

  test("whose storage never answers says so if there is no connection either", async () => {
    const hang = mock.method(indexedDB, "open", () => new IDBOpenDBRequest())
    try {
      const page = reader()
      assert.equal(await page.read("sea-1"), "This is about one.")
      page.connect(offline)
      assert.equal(await page.read("sea-2"), "offline")
      page.connect(online)
      assert.equal(await page.read("sea-2"), "This is about two.")
    } finally {
      hang.mock.restore()
    }
  })

  test("that keeps nothing asks each time", async () => {
    const refuse = mock.method(indexedDB, "open", () => {
      throw new DOMException("Not here", "SecurityError")
    })
    try {
      const page = reader()
      await page.backgrounds.keep()
      assert.equal(await page.read("sea-1"), "This is about one.")
      assert.equal(await reader().read("sea-3"), "none")
      assert.deepEqual(page.asked, ["/api/background/sea-1"])
    } finally {
      refuse.mock.restore()
    }
  })
})

test("a number in brackets stands for a link, and nobody hears it", () => {
  assert.deepEqual(split("One.[1] Two,[12] and [three].[2]"), ["One.", 1, " Two,", 12, " and [three].", 2])
  assert.deepEqual(split(""), [])
  assert.equal(plain("One.[1] Two,[12] and [three].[2]"), "One. Two, and [three].")
})

test("a date says as much as is known of it", () => {
  assert.deepEqual(["2026", "2026-08", "2026-08-02", "1789"].map(sayDate), ["2026", "Aug 2026", "Aug 2, 2026", "1789"])
})

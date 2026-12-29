import assert from "node:assert/strict"
import { mkdtemp, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { after, before, test } from "node:test"
import { inflateSync } from "node:zlib"
import { Hono } from "hono"
import { createPictures, type PictureOptions } from "../server/pictures.ts"
import { addQuestions, person, startServer, type TestServer, until } from "./helpers.ts"

let server: TestServer
let app: TestServer["app"]
let directory: string
before(async () => {
  directory = await mkdtemp(join(tmpdir(), "cohere-pictures-"))
  await writeFile(
    join(directory, "index.html"),
    `<!doctype html><html><head><!--meta--><title>Dev</title><!--/meta--></head><body><div id="root"><div data-page="home"><h2><!--heading--></h2></div></div><!--snapshot--></body></html>`,
  )
  await writeFile(join(directory, "og.png"), "the picture of the site")
  server = await startServer()
  app = server.another({ site: directory })
})
after(() => server.close())

/** What a link preview is told to show for an address: where the picture is, and what it shows in words. */
async function previewOf(path: string, on = app): Promise<{ picture: string; alt: string; html: string }> {
  const html = await (await on.request(`https://cohere.test${path}`)).text()
  const said = (property: string) => html.match(new RegExp(`<meta property="${property}" content="([^"]*)">`))?.[1]
  return { picture: said("og:image")!, alt: said("og:image:alt")!, html }
}
const pathOf = (address: string) => address.replace("https://cohere.test", "")
/** A page for visitors is made once and handed out for up to a second. A moment later it names the new picture. */
async function previewAfter(path: string, before: string) {
  let preview = await previewOf(path)
  await until(async () => {
    preview = await previewOf(path)
    return preview.picture !== before
  }, "the page names the new picture")
  return preview
}
/** One more person, and what they say. */
const answer = (id: string, choice: 1 | 0 | -1) => person(app).push({ [id]: choice })

const paeth = (left: number, up: number, upLeft: number): number => {
  const [l, u, ul] = [Math.abs(up - upLeft), Math.abs(left - upLeft), Math.abs(left + up - 2 * upLeft)]
  return l <= u && l <= ul ? left : u <= ul ? up : upLeft
}
/** Reads a PNG the long way, to see what is really in it. */
function pixelsOf(png: Uint8Array) {
  const bytes = Buffer.from(png)
  assert.equal(bytes.toString("latin1", 0, 8), "\x89PNG\r\n\x1a\n")
  let [width, height, channels] = [0, 0, 0]
  const packed: Buffer[] = []
  for (let at = 8; at < bytes.length; ) {
    const length = bytes.readUInt32BE(at)
    const chunk = bytes.subarray(at + 8, at + 8 + length)
    const kind = bytes.toString("latin1", at + 4, at + 8)
    if (kind === "IHDR") {
      ;[width, height] = [chunk.readUInt32BE(0), chunk.readUInt32BE(4)]
      assert.equal(chunk[8], 8, "eight bits for each colour")
      channels = chunk[9] === 6 ? 4 : chunk[9] === 2 ? 3 : 0
      assert.ok(channels, `colours of kind ${chunk[9]}`)
    }
    if (kind === "IDAT") packed.push(chunk)
    at += 12 + length
  }
  const rows = inflateSync(Buffer.concat(packed))
  const row = width * channels
  const pixels = Buffer.alloc(row * height)
  for (let y = 0; y < height; y++) {
    const how = rows[y * (row + 1)]
    for (let x = 0; x < row; x++) {
      const left = x >= channels ? pixels[y * row + x - channels]! : 0
      const up = y ? pixels[(y - 1) * row + x]! : 0
      const upLeft = y && x >= channels ? pixels[(y - 1) * row + x - channels]! : 0
      const guess = [0, left, up, (left + up) >> 1, paeth(left, up, upLeft)][how!]!
      pixels[y * row + x] = (rows[y * (row + 1) + 1 + x]! + guess) & 255
    }
  }
  const at = (x: number, y: number) =>
    `#${pixels.toString("hex", (y * width + x) * channels, (y * width + x) * channels + 3)}`
  const counts = new Map<string, number>()
  for (let i = 0; i < width * height; i++) {
    const colour = pixels.toString("hex", i * channels, i * channels + 3)
    counts.set(`#${colour}`, (counts.get(`#${colour}`) ?? 0) + 1)
  }
  return { width, height, at, count: (colour: string) => counts.get(colour) ?? 0 }
}

const [PAGE, INK, AGREE, DISAGREE, BUTTON] = ["#101113", "#eeeff2", "#338ced", "#ea6420", "#2a2c31"]

test("a link to a question shows the question itself, in a picture of its own", async () => {
  const [id] = (await addQuestions(server.sql, 1, "pic")) as [string]
  const { picture, alt, html } = await previewOf(`/q/${id}`)
  assert.match(picture, new RegExp(`^https://cohere\\.test/q/${id}\\.png\\?v=[\\w-]{10}$`))
  assert.equal(alt, "Is this pic-001 a question? Agree, pass or disagree?")
  assert.match(html, /<meta property="og:image:type" content="image\/png">/)
  assert.match(
    html,
    /<meta property="og:image:width" content="1200">\s*<meta property="og:image:height" content="630">/,
  )
  assert.match(html, /<meta name="twitter:card" content="summary_large_image">/)

  const response = await app.request(picture)
  assert.equal(response.status, 200)
  assert.equal(response.headers.get("content-type"), "image/png")
  assert.equal(response.headers.get("cache-control"), "public, max-age=31536000, immutable")
  const drawn = pixelsOf(new Uint8Array(await response.arrayBuffer()))
  assert.deepEqual([drawn.width, drawn.height], [1200, 630])
  assert.deepEqual([drawn.at(0, 0), drawn.at(1199, 629), drawn.at(600, 20)], [PAGE, PAGE, PAGE])
  assert.ok(drawn.count(PAGE) > 1200 * 630 * 0.6, "most of it is the night")
  assert.ok(drawn.count(INK) > 5_000, `the letters of the question: ${drawn.count(INK)}`)
  assert.ok(drawn.count(AGREE) > 300 && drawn.count(DISAGREE) > 300, "the logo and the signs of the answers")
  assert.ok(drawn.count(BUTTON) > 50_000, "three answers to choose from")
})

test("once enough people have answered, the picture tells how, and has a new address", async () => {
  const [id] = (await addQuestions(server.sql, 1, "tell")) as [string]
  const asking = await previewOf(`/q/${id}`)
  for (const choice of [1, 1, 0, -1] as const) await answer(id, choice)
  const still = await previewOf(`/q/${id}`)
  assert.equal(still.picture, asking.picture, "four answers say too little to be shown")
  assert.match(
    (await app.request(asking.picture)).headers.get("cache-control")!,
    /immutable/,
    "the address from before is still its own",
  )

  await answer(id, 1)
  const telling = await previewAfter(`/q/${id}`, asking.picture)
  assert.equal(telling.alt, "Is this tell-001 a question? Of 5 answers, 60% agree, 20% pass and 20% disagree.")
  const drawn = pixelsOf(new Uint8Array(await (await app.request(telling.picture)).arrayBuffer()))
  assert.equal(drawn.count(BUTTON), 0)
  // The bar: three of five are a little over half of it.
  assert.deepEqual([drawn.at(120, 466), drawn.at(680, 466), drawn.at(1100, 466)], [AGREE, AGREE, DISAGREE])

  await answer(id, -1)
  const next = await previewAfter(`/q/${id}`, telling.picture)
  assert.equal(next.alt, "Is this tell-001 a question? Of 6 answers, 50% agree, 17% pass and 33% disagree.")
})

test("an address from before gets the picture of now, but only for a while", async () => {
  const [id] = (await addQuestions(server.sql, 1, "old")) as [string]
  const before = pathOf((await previewOf(`/q/${id}`)).picture)
  const asked = Buffer.from(await (await app.request(before)).arrayBuffer())
  for (const choice of [1, 1, 1, 1, -1] as const) await answer(id, choice)
  const now = pathOf((await previewAfter(`/q/${id}`, `https://cohere.test${before}`)).picture)

  const [old, bare, current] = await Promise.all([before, `/q/${id}.png`, now].map((path) => app.request(path)))
  for (const response of [old!, bare!]) {
    assert.equal(response.status, 200)
    assert.equal(response.headers.get("cache-control"), "public, max-age=300")
  }
  assert.equal(current!.headers.get("cache-control"), "public, max-age=31536000, immutable")
  const pictures = await Promise.all([old!, bare!, current!].map(async (r) => Buffer.from(await r.arrayBuffer())))
  assert.ok(pictures[0]!.equals(pictures[2]!) && pictures[1]!.equals(pictures[2]!))
  assert.ok(!asked.equals(pictures[2]!), "it shows something else now")

  // Whoever has it already is told so, and does not get it again.
  const etag = current!.headers.get("etag")!
  assert.match(etag, /^"[\w-]{10}"$/)
  const again = await app.request(now, { headers: { "if-none-match": etag } })
  assert.equal(again.status, 304)
  assert.equal(await again.text(), "")
  const stale = await app.request(before, { headers: { "if-none-match": etag } })
  assert.deepEqual([stale.status, stale.headers.get("cache-control")], [304, "public, max-age=300"])
  assert.equal((await app.request(now, { headers: { "if-none-match": '"something-else"' } })).status, 200)
})

test("what is not a question for everybody to see has no picture", async () => {
  const [waiting, hidden, there] = (await addQuestions(server.sql, 3, "none")) as [string, string, string]
  await server.sql`update questions set status = 'review' where id = ${waiting}`
  await server.sql`update questions set status = 'hidden' where id = ${hidden}`
  for (const path of [
    `/q/${waiting}.png`,
    `/q/${hidden}.png`,
    "/q/nobody.png",
    "/q/.png",
    "/q/a/b.png",
    "/q/%00.png",
    `/q/${"a".repeat(65)}.png`,
  ]) {
    const response = await app.request(path)
    assert.equal(response.status, 404, path)
    assert.notEqual(response.headers.get("content-type"), "image/png", path)
    assert.ok(!(await response.text()).includes("none-00"), path)
  }
  assert.equal((await app.request(`/q/${there}.png`)).status, 200)
  // And as soon as it is taken away, so is its picture, however many have it by then.
  await server.sql`update questions set status = 'hidden' where id = ${there}`
  assert.equal((await app.request(`/q/${there}.png`)).status, 404)
})

test("other sites may show these pictures, and nothing else of ours", async () => {
  const [id] = (await addQuestions(server.sql, 1, "shown")) as [string]
  const mayLoad = async (path: string) => (await app.request(path)).headers.get("cross-origin-resource-policy")
  // A page somewhere else that shows the picture itself is told by its browser whether it may.
  for (const path of [`/q/${id}.png`, "/og.png", "/q/emoji-000.png", "/q/nobody.png"]) {
    assert.equal(await mayLoad(path), "cross-origin", path)
  }
  for (const path of ["/", `/q/${id}`, "/index.html", "/api/sync", "/healthz", "/q/a/b.png", "/t/og.png"]) {
    assert.equal(await mayLoad(path), "same-origin", path)
  }
  assert.equal((await app.request("/og.png")).status, 200)
})

test("every other page shows the picture of the site", async () => {
  for (const path of ["/", "/topics", "/t/topic-a", "/q/nobody", "/privacy", "/terms"]) {
    const { picture, alt, html } = await previewOf(path)
    assert.equal(picture, "https://cohere.test/og.png", path)
    assert.equal(alt, "Cohere. Agree, disagree or pass, and see where everyone stands.")
    assert.match(html, /<meta property="og:image:width" content="1200">/)
  }
})

test("a spicy question stays out of link previews and the page shown while the app loads", async () => {
  const body = "Some things are better left unsaid."
  await server.sql`insert into questions (id, topic_id, body, spicy) values ('spicy-001', 'topic-a', ${body}, true)`
  const { picture, html } = await previewOf("/q/spicy-001", server.another({ site: directory }))
  assert.equal(picture, "https://cohere.test/og.png")
  assert.match(html, /<meta property="og:title" content="Spicy question">/)
  assert.ok(!html.split("<script")[0]!.includes(body))
  assert.match(html, /"spicy":true/)
  const response = await app.request("/q/spicy-001.png")
  assert.deepEqual([response.status, response.headers.get("location")], [302, "/og.png"])
})

test("a question in letters that cannot be drawn shows the picture of the site", async () => {
  await server.sql`insert into questions (id, topic_id, body) values ('emoji-001', 'topic-a', 'Does pineapple belong on pizza? 🍍')`
  const { picture, alt } = await previewOf("/q/emoji-001")
  assert.equal(picture, "https://cohere.test/og.png")
  assert.equal(alt, "Cohere. Agree, disagree or pass, and see where everyone stands.")
  const response = await app.request("/q/emoji-001.png")
  assert.deepEqual([response.status, response.headers.get("location")], [302, "/og.png"])
  assert.equal(response.headers.get("cache-control"), "no-store")
})

test("a topic that is hidden is not named in the picture of its question", async () => {
  await server.sql`insert into topics (id, parent_id, name, hidden) values ('secret', 'area', 'Secret', true)`
  await server.sql`insert into topics (id, parent_id, name, hidden) values ('gone', null, 'Gone', true)`
  await server.sql`insert into topics (id, parent_id, name) values ('left', 'gone', 'Left behind'), ('top', null, 'Top')`
  await server.sql`insert into questions (id, topic_id, body) values
    ('named-001', 'topic-a', 'Is this named a question?'), ('named-002', 'secret', 'Is this unnamed a question?'),
    ('named-003', 'left', 'Is this left behind a question?'), ('named-004', 'top', 'Is this on top a question?')`
  const { pictures } = alone()
  const whereOf = async (id: string) => {
    const card = await pictures.cardOf(id)
    assert.ok(card && card !== "spicy")
    return [card.area, card.topic]
  }
  assert.deepEqual(await whereOf("named-001"), ["Area", "Topic A"])
  assert.deepEqual(await whereOf("named-002"), [null, null])
  assert.deepEqual(await whereOf("named-003"), [null, "Left behind"])
  assert.deepEqual(await whereOf("named-004"), [null, "Top"])
  assert.deepEqual(await pictures.cardOf("named-001"), {
    body: "Is this named a question?",
    area: "Area",
    topic: "Topic A",
    agree: 0,
    pass: 0,
    disagree: 0,
  })
})

/** The pictures alone, with a clock and a way of making them that the test decides about. */
function alone(options: Partial<PictureOptions> = {}, mayMake: () => boolean = () => true) {
  const made: string[] = []
  const render = async (svg: string) => {
    made.push(svg)
    return new Uint8Array(Buffer.from(`a picture of ${svg.length} letters`))
  }
  const pictures = createPictures({ sql: server.sql, render, ...options })
  const lone = new Hono()
  lone.get("/q/:picture{[\\w-]{1,64}\\.png}", (c) => pictures.serve(c, c.req.param("picture").slice(0, -4), mayMake))
  return { lone, made, pictures }
}

test("a picture is made once, however many ask for it, and again only when it changes", async () => {
  const [id] = (await addQuestions(server.sql, 1, "once")) as [string]
  let finish = () => {}
  const waiting = new Promise<void>((resolve) => (finish = resolve))
  const made: string[] = []
  const { lone } = alone({
    render: async (svg) => {
      made.push(svg)
      await waiting
      return new Uint8Array(Buffer.from("made"))
    },
  })
  const asked = Array.from({ length: 12 }, () => lone.request(`/q/${id}.png`))
  await new Promise((resolve) => setTimeout(resolve, 100))
  finish()
  for (const response of await Promise.all(asked)) assert.equal(await response.text(), "made")
  assert.equal(made.length, 1, "twelve at once")
  assert.equal(await (await lone.request(`/q/${id}.png`)).text(), "made")
  assert.equal(made.length, 1, "and one more after")

  for (const choice of [1, 1, 1, 1, 1] as const) await answer(id, choice)
  await lone.request(`/q/${id}.png`)
  await lone.request(`/q/${id}.png`)
  assert.equal(made.length, 2, "it shows something else now")
  assert.notEqual(made[0], made[1])
})

test("only the picture that a question has now is kept", async () => {
  const [id] = (await addQuestions(server.sql, 1, "kept")) as [string]
  const { lone, made } = alone()
  const votes = person(app)
  for (const choice of [1, 1, 1, 1] as const) await answer(id, choice)
  await votes.push({ [id]: 1 })
  await lone.request(`/q/${id}.png`)
  await votes.push({ [id]: -1 })
  await lone.request(`/q/${id}.png`)
  await votes.push({ [id]: 1 })
  await lone.request(`/q/${id}.png`)
  assert.equal(made.length, 3, "the first one was not kept when the second came")
  assert.equal(made[0], made[2])
})

test("a picture that is finished after a newer one of its question does not take its place", async () => {
  const [id] = (await addQuestions(server.sql, 1, "overtaken")) as [string]
  for (const choice of [1, 1, 1, 1, 1] as const) await answer(id, choice)
  let finish = () => {}
  const held = new Promise<void>((resolve) => (finish = resolve))
  let makings = 0
  const { lone } = alone({
    render: async () => {
      const making = ++makings
      if (making === 1) await held
      return new Uint8Array(Buffer.from(`making ${making}`))
    },
  })
  const early = lone.request(`/q/${id}.png`)
  await until(async () => makings === 1, "the picture of five answers is being made")
  await answer(id, -1)
  assert.equal(await (await lone.request(`/q/${id}.png`)).text(), "making 2", "six answers by now")
  finish()
  assert.equal(await (await early).text(), "making 1", "whoever asked first gets what was true then")
  assert.equal(await (await lone.request(`/q/${id}.png`)).text(), "making 2")
  assert.equal(makings, 2, "the picture of now was kept")
})

test("no more than two pictures are made at a time", async () => {
  const ids = await addQuestions(server.sql, 7, "turn")
  let [running, most] = [0, 0]
  const { lone } = alone({
    render: async () => {
      most = Math.max(most, ++running)
      await new Promise((resolve) => setTimeout(resolve, 30))
      running--
      return new Uint8Array(Buffer.from("made"))
    },
  })
  const responses = await Promise.all(ids.map((id) => lone.request(`/q/${id}.png`)))
  assert.deepEqual(
    responses.map((response) => response.status),
    ids.map(() => 200),
  )
  assert.equal(most, 2)
})

test("the server makes only so many new pictures in a second, and the picture of the site stands in", async () => {
  const ids = await addQuestions(server.sql, 43, "many")
  let time = 1_000_000
  const { lone, made } = alone({ now: () => time })
  const statusOf = async (id: string) => (await lone.request(`/q/${id}.png`)).status
  assert.equal(await statusOf(ids[0]!), 200)
  for (let i = 0; i < 50; i++) assert.equal(await statusOf(ids[0]!), 200)
  for (const id of ids.slice(1, 40)) assert.equal(await statusOf(id), 200, "what is there already costs nothing")
  assert.equal(made.length, 40)

  const refused = await lone.request(`/q/${ids[40]}.png`)
  assert.deepEqual([refused.status, refused.headers.get("location")], [302, "/og.png"])
  assert.equal(refused.headers.get("cache-control"), "no-store", "nobody is to remember the wrong picture")
  assert.equal(await statusOf(ids[0]!), 200, "those that are made already are still there for everybody")
  assert.equal(made.length, 40)

  time += 250
  assert.equal(await statusOf(ids[40]!), 200, "four a second: one more after a quarter of one")
  assert.equal(await statusOf(ids[41]!), 302)
  time += 60_000
  assert.equal(await statusOf(ids[41]!), 200)
})

test("one address cannot have all the new pictures there are", async (t) => {
  const ids = await addQuestions(server.sql, 22, "mine")
  // On a busy runner the next picture can be allowed again before the first twenty have been drawn.
  const now = Date.now()
  t.mock.method(Date, "now", () => now)
  const proxied = server.another({
    site: directory,
    behindProxy: true,
    renderPicture: async () => new Uint8Array(Buffer.from("made")),
  })
  const statusOf = async (id: string, ip: string) =>
    (await proxied.request(`/q/${id}.png`, { headers: { "x-real-ip": ip } })).status
  assert.equal(await statusOf(ids[0]!, "203.0.113.1"), 200)
  for (let i = 0; i < 30; i++) assert.equal(await statusOf(ids[0]!, "203.0.113.1"), 200)
  for (const id of ids.slice(1, 20))
    assert.equal(await statusOf(id, "203.0.113.1"), 200, "what is there already costs nothing")
  assert.equal(await statusOf(ids[20]!, "203.0.113.1"), 302, "the twenty-first in a row")
  for (let i = 0; i < 40; i++) await statusOf(ids[21]!, "203.0.113.1")
  assert.equal(await statusOf(ids[20]!, "203.0.113.2"), 200, "somebody else is not kept waiting")
  assert.equal(await statusOf(ids[20]!, "203.0.113.1"), 200, "and what is made is there for everybody")
})

test("when a picture cannot be made, the picture of the site stands in until it can", async () => {
  const [id] = (await addQuestions(server.sql, 1, "fail")) as [string]
  let broken = true
  const { lone } = alone({
    render: async () => {
      if (broken) throw new Error("no program for this computer")
      return new Uint8Array(Buffer.from("made"))
    },
  })
  const complaints: unknown[] = []
  const { error } = console
  console.error = (...said) => complaints.push(said)
  try {
    for (let i = 0; i < 3; i++) {
      const response = await lone.request(`/q/${id}.png`)
      assert.deepEqual([response.status, response.headers.get("location")], [302, "/og.png"])
      assert.equal(response.headers.get("cache-control"), "no-store")
    }
  } finally {
    console.error = error
  }
  assert.equal(complaints.length, 1, "it says so, but not every time")
  broken = false
  assert.equal(await (await lone.request(`/q/${id}.png`)).text(), "made")
})

test("without the database there is the picture of the site", async () => {
  const { lone } = alone({ sql: (() => Promise.reject(new Error("no database"))) as unknown as TestServer["sql"] })
  const { error } = console
  console.error = () => {}
  try {
    const response = await lone.request("/q/anything.png")
    assert.deepEqual([response.status, response.headers.get("location")], [302, "/og.png"])
  } finally {
    console.error = error
  }
})

test("asking for pictures counts as asking for anything else", async () => {
  const [id] = (await addQuestions(server.sql, 1, "rush")) as [string]
  const busy = server.another({ site: directory, behindProxy: true })
  const ask = () => busy.request(`/q/${id}.png`, { headers: { "x-real-ip": "203.0.113.9" } })
  assert.equal((await ask()).status, 200)
  const answers = await Promise.all(Array.from({ length: 2_100 }, ask))
  const turnedAway = answers.filter((response) => response.status === 429)
  assert.ok(turnedAway.length > 0 && turnedAway.length < 400, `${turnedAway.length} were turned away`)
  assert.ok(turnedAway[0]!.headers.get("retry-after"))
})

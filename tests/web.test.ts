import assert from "node:assert/strict"
import { once } from "node:events"
import { mkdtemp, rm } from "node:fs/promises"
import { createServer } from "node:http"
import type { AddressInfo, LookupFunction } from "node:net"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { page } from "../scripts/background/pages.ts"
import { ask, Unhelpful } from "../scripts/background/places.ts"
import { get, Inside, isText, memoryIn, offline, prepare } from "../scripts/background/web.ts"

/**
 * A made-up internet in the place of the careful fetch. `answer` speaks for the sites that a test makes up: it is
 * told the address, and how often that address has been asked for before. Where it says nothing, the careful fetch
 * itself is asked, and for that one every name leads to this computer here. So nothing ever leaves it.
 */
async function internet(answer: (url: URL, before: number) => Response | undefined) {
  const { createUnicastFetch } = await import("@atproto-labs/fetch-node")
  const here: LookupFunction = (_name, options, found) =>
    options.all ? found(null, [{ address: "127.0.0.1", family: 4 }]) : found(null, "127.0.0.1", 4)
  const careful = createUnicastFetch({ lookup: here })
  const asked: { address: string; name: string; at: number }[] = []
  const ask: typeof fetch = async (address, init) => {
    const url = new URL(String(address))
    const before = asked.filter((each) => each.address === url.href).length
    asked.push({ address: url.href, name: url.hostname, at: Date.now() })
    return answer(url, before) ?? careful(address, init)
  }
  return { made: Promise.resolve(ask), asked }
}

const sends = (status: number, body: BodyInit = "", kind = "text/html"): Response =>
  new Response(body, { status, headers: { "content-type": kind } })
const sendsOn = (status: number, location: string): Response => new Response(null, { status, headers: { location } })
/** What Node's fetch throws when there is no such name, or no network. */
const silence = (): never => {
  throw new TypeError("fetch failed", {
    cause: Object.assign(new Error("getaddrinfo ENOTFOUND"), { code: "ENOTFOUND" }),
  })
}

test("what asks other sites is installed and knows this Node, and says so plainly if it is not", async () => {
  await prepare()
  const missing = Promise.reject(new Error("Cannot find package"))
  await assert.rejects(
    prepare(missing),
    /^Error: The commands that ask other sites cannot start\. Has “npm install” run\? \(Cannot find package\)\nIf it cannot run here, open each page with a reader of your own, and say so in the pull request\.$/,
  )
})

test("where the one way out is a proxy, it says that the commands do not use it", () => {
  assert.equal(
    offline({}),
    "If this computer keeps the commands off the network, open each page with a reader of your own, and say so in the pull request.",
  )
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "ALL_PROXY"])
    assert.match(
      offline({ [name]: "http://127.0.0.1:3128" }),
      /pull request\. A proxy is set here, and the commands do not use it/,
    )
  assert.equal(offline({ HTTPS_PROXY: "" }), offline({}))
})

test("the tool asks nothing of this computer, under whatever name a page sends it there", async () => {
  let asked = 0
  const server = createServer((_, response) => {
    asked++
    response.end("What only this computer should see.")
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  try {
    for (const name of ["localhost", "127.0.0.1", "[::1]", "2130706433"])
      await assert.rejects(get(`http://${name}:${port}/inside`), /not a public address/, name)
    // With its dot it is a name like any other, and leads to the same place. Not every computer knows it, though.
    await assert.rejects(get(`http://localhost.:${port}/inside`), /not a public address|ENOTFOUND|fetch failed/)
    // A public site sends whoever asks on to this computer. The tool goes there no more than it would by itself.
    const { made, asked: heard } = await internet(({ hostname, pathname, searchParams }) =>
      hostname.endsWith(".example.org") ? sendsOn(Number(pathname.slice(1)), searchParams.get("to")!) : undefined,
    )
    // Each time it is another site that sends it on, so that none of them has to be left alone for a second.
    let sites = 0
    /** Where the tool says it was sent, and whom it asked after the site that sent it on. */
    const sentOn = async (status: number, to: string): Promise<{ host: string; after: string[] }> => {
      const first = `shops-${sites++}.example.org`
      const refused = await get(`https://${first}/${status}?to=${encodeURIComponent(to)}`, undefined, made).catch(
        (error: unknown) => error,
      )
      assert.ok(refused instanceof Inside, `${status} to ${to}: ${refused}`)
      assert.deepEqual([refused.message, refused.first], ["not a public address", first])
      const [site, ...after] = heard.splice(0).map(({ name }) => name)
      assert.equal(site, first)
      return { host: refused.host, after }
    }
    for (const status of [301, 302, 303, 307, 308]) {
      // What the rule for names knows is not even asked for. Each hop is held against it, and not only the first.
      for (const name of ["127.0.0.1", "localhost", "[::1]", "printer.local"])
        assert.deepEqual(await sentOn(status, `http://${name}:${port}/inside`), { host: name, after: [] }, name)
      assert.deepEqual(await sentOn(status, "file:///etc/hosts"), { host: "file:", after: [] })
      // What only leads here goes to the careful fetch, as the first address does, and that one sees where it leads.
      for (const name of ["localhost.", "router", "100.64.0.1", "inside.example.net"])
        assert.deepEqual(await sentOn(status, `http://${name}:${port}/inside`), { host: name, after: [name] }, name)
    }
    assert.equal(asked, 0)
  } finally {
    server.close()
  }
  // An address that some networks keep for themselves, and that the rule for names does not know. Nothing is sent.
  await assert.rejects(get("http://100.64.0.1/inside"), /^Error: not a public address$/)
  // A name without a dot, or one that ends like a name for tests, is no public name. Nothing is looked up for it.
  for (const name of ["router", "shops.test"])
    await assert.rejects(get(`http://${name}/inside`), /^Error: not a public address$/, name)
})

test("a site has a second to itself between two of its pages", async () => {
  const { made, asked } = await internet(() => sends(200, "<p>Words.</p>"))
  const pages = ["https://slow.example.org/a", "https://slow.example.org/b", "https://other.example.org/a"]
  await Promise.all(pages.map((address) => get(address, undefined, made)))
  const at = (address: string) => asked.find((each) => each.address === address)!.at
  // A timer may be a moment early by the clock.
  assert.ok(at(pages[1]!) - at(pages[0]!) >= 950, `${at(pages[1]!) - at(pages[0]!)} ms`)
  // Another site does not wait for this one.
  assert.ok(at(pages[2]!) - at(pages[0]!) < 950, `${at(pages[2]!) - at(pages[0]!)} ms`)
})

test("what says nothing about a page is asked for again, and what a site said of it is kept for a day", async () => {
  const folder = await mkdtemp(join(tmpdir(), "cohere-kept-"))
  const words = `<title>Shops</title><p>${"Of 40 shops, 22 sold more. ".repeat(20)}</p>`
  // What each site answers the first time. The second time, all of them send the page, but for the last.
  const first: Record<string, () => Response> = {
    "busy.example.org": () => sends(503),
    "away.example.org": () => sends(404),
    "gone.example.org": () => sends(410),
    "silent.example.org": silence,
    "walled.example.org": () => sends(403),
    "there.example.org": () => sends(200, words),
  }
  const { made, asked } = await internet(({ hostname }, before) =>
    before === 0 ? first[hostname]!() : sends(hostname === "there.example.org" ? 404 : 200, words),
  )
  // A memory of its own for each run, in the same folder: what one run has kept, the next one finds.
  const run = () => Promise.all(Object.keys(first).map((name) => page(`https://${name}/shops`, made, memoryIn(folder))))
  try {
    assert.deepEqual(
      (await run()).map(({ status }) => status),
      [503, 404, 410, 0, 403, 200],
    )
    // A site that had trouble, a page that was away for a moment, and a site that was silent get another chance.
    // A wall and a page that came are not asked for twice in a day.
    assert.deepEqual(
      (await run()).map(({ status }) => status),
      [200, 200, 200, 200, 403, 200],
    )
    assert.deepEqual(
      Object.keys(first).map((name) => asked.filter((each) => each.name === name).length),
      [2, 2, 2, 2, 1, 1],
    )
    // An address that is not on the public internet is not asked, and says where it would have led.
    const inside = await page(
      "https://shops.example.org/302",
      Promise.resolve(async () => sendsOn(302, "http://127.0.0.1/a")),
      memoryIn(folder),
    )
    assert.deepEqual([inside.status, inside.problem, inside.inside], [0, "not a public address", "127.0.0.1"])
  } finally {
    await rm(folder, { recursive: true })
  }
})

test("a spreadsheet is a file and no text, and a page may name its alphabet in its own head", async () => {
  const sheet = "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
  const texts = ["text/html", "text/html; charset=utf-8", "TEXT/PLAIN", "application/json", "application/xml"]
  for (const kind of [...texts, "application/xhtml+xml", "application/rss+xml", "application/ld+json; charset=utf-8"])
    assert.equal(isText(kind), true, kind)
  // The kinds of a spreadsheet, a Word file and a file of OpenOffice have “xml” or “text” in their names.
  const word = "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
  for (const kind of ["", "application/pdf", sheet, word, "application/vnd.oasis.opendocument.text", "image/svg+xml"])
    assert.equal(isText(kind), false, kind)
  const old = (head: string) =>
    new Uint8Array(Buffer.from(`<html><head>${head}<title>Z\xfcrich</title></head></html>`, "latin1"))
  const answers: Record<string, () => Response> = {
    "sheet.example.org": () => sends(200, "PK\u0003\u0004 40 22", sheet),
    "tag.example.org": () => sends(200, old('<meta charset="windows-1252">')),
    "older.example.org": () =>
      sends(200, old('<meta http-equiv="Content-Type" content="text/html; charset=windows-1252">')),
    "said.example.org": () => sends(200, old(""), "text/html; charset=windows-1252"),
    // What its site sends with a page counts before the page, and a name that is no alphabet counts for nothing.
    "both.example.org": () =>
      sends(200, '<meta charset="windows-1252"><title>Zürich</title>', "text/html; charset=utf-8"),
    "none.example.org": () => sends(200, '<meta charset="no-such-alphabet"><title>Zürich</title>'),
  }
  const { made } = await internet(({ hostname }) => answers[hostname]!())
  const body = async (name: string) => (await get(`https://${name}/a`, undefined, made)).body
  // Of a file, not a byte is taken for text.
  assert.equal(await body("sheet.example.org"), "")
  for (const name of Object.keys(answers).slice(1)) assert.match(await body(name), /<title>Zürich<\/title>/, name)
})

test("a place that answers, but not what it was asked, is told apart from one that nobody reached", async () => {
  const { made } = await internet(({ pathname, searchParams }) =>
    pathname === "/0"
      ? silence()
      : sends(Number(pathname.slice(1)), searchParams.get("says") ?? "", "application/json"),
  )
  const asking = (name: string, status: number, says = "") =>
    ask<{ title: string }>(`https://${name}.place.example.org/${status}?says=${encodeURIComponent(says)}`, made)
  const unhelpful = (words: string) => (error: unknown) => error instanceof Unhelpful && error.message === words
  await assert.rejects(asking("walled", 403), unhelpful("it answers 403"))
  await assert.rejects(asking("troubled", 500), unhelpful("it answers 500"))
  await assert.rejects(asking("vague", 200, "<html>Sign in</html>"), unhelpful("it does not say"))
  // Nobody reached this one: the network may be missing.
  await assert.rejects(asking("silent", 0), (error: unknown) => !(error instanceof Unhelpful))
  assert.equal(await asking("none", 404), null)
  assert.deepEqual(await asking("fine", 200, '{"title":"Why squares matter"}'), { title: "Why squares matter" })
})

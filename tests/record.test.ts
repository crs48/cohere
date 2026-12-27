import assert from "node:assert/strict"
import { describe, test } from "node:test"
import {
  answeredBy,
  isPost,
  languageOf,
  linksIn,
  type PostRecord,
  questionAt,
  questionsIn,
  quotedBy,
  wordsOf,
  wordsOn,
  writtenAt,
} from "../server/record.ts"
import { read } from "../server/stream.ts"

/** What a post says, and what it is about. Anybody can write anything into one. */

const HOST = "cohere.test"
const page = (id: string) => `https://${HOST}/q/${id}`
/** A record in which these words lead to these places. */
function record(text: string, places: [words: string, feature: object][] = []): PostRecord {
  const facets = places.map(([words, feature]) => {
    const byteStart = Buffer.byteLength(text.slice(0, text.indexOf(words)))
    return { index: { byteStart, byteEnd: byteStart + Buffer.byteLength(words) }, features: [feature] }
  })
  return { text, facets }
}
const link = (uri: string) => ({ $type: "app.bsky.richtext.facet#link", uri })

describe("the page of a question", () => {
  test("is found in whatever leads there", () => {
    for (const address of [
      "https://cohere.test/q/ai-governance-1",
      "https://cohere.test/q/ai-governance-1/",
      "http://cohere.test/q/ai-governance-1",
      "https://COHERE.test/q/ai-governance-1?utm_source=bluesky&ref=1#background",
    ])
      assert.equal(questionAt(address, HOST), "ai-governance-1", address)
  })

  test("is nowhere else", () => {
    for (const address of [
      "https://cohere.test/",
      "https://cohere.test/q/",
      "https://cohere.test/u/ai-governance-1",
      "https://cohere.test/q/ai-governance-1/more",
      "https://cohere.test/q/a%20b%20c",
      `https://cohere.test/q/${"x".repeat(65)}`,
      "https://other.test/q/ai-governance-1",
      "https://cohere.test.evil.example/q/ai-governance-1",
      "https://cohere.test@evil.example/q/ai-governance-1",
      "https://cohere.test:8443/q/ai-governance-1",
      "javascript://cohere.test/q/ai-governance-1",
      "cohere.test/q/ai-governance-1",
      "",
    ])
      assert.equal(questionAt(address, HOST), null, address)
  })

  test("is looked for in the text and in the card, and nobody can hide more than four behind a few words", () => {
    const card = { external: { uri: page("wildlife-1") } }
    assert.deepEqual(linksIn({ text: "Look!", embed: card }), [page("wildlife-1")])
    assert.deepEqual(linksIn({ text: "Look!", embed: { media: card } }), [page("wildlife-1")], "with a quote as well")
    const both = { ...record("this and that", [["this", link(page("oceans-1"))]]), embed: card }
    assert.deepEqual(questionsIn(linksIn(both), HOST), ["wildlife-1", "oceans-1"])
    const twice = { ...record("this", [["this", link(page("wildlife-1"))]]), embed: card }
    assert.deepEqual(questionsIn(linksIn(twice), HOST), ["wildlife-1"])
    const many = Array.from({ length: 9 }, (_, i) => page(`water-${i}`))
    assert.equal(questionsIn(many, HOST).length, 4)
    assert.deepEqual(linksIn({ text: `Only typed: ${page("water-1")}` }), [], "as on Bluesky, it leads nowhere")
  })
})

describe("what a post says", () => {
  test("leads to pages, people and tags, counted in bytes", () => {
    const post = record("Grüße 🌍 an @ann.test: siehe hier #Wälder!", [
      ["@ann.test", { $type: "app.bsky.richtext.facet#mention", did: "did:plc:abc" }],
      ["hier", link("https://example.org/ä")],
      ["#Wälder", { $type: "app.bsky.richtext.facet#tag", tag: "Wälder" }],
    ])
    assert.deepEqual(wordsOf(post), [
      "Grüße 🌍 an ",
      ["@ann.test", "https://bsky.app/profile/did:plc:abc"],
      ": siehe ",
      ["hier", "https://example.org/ä"],
      " ",
      ["#Wälder", "https://bsky.app/hashtag/W%C3%A4lder"],
      "!",
    ])
  })

  test("never leads anywhere that is not a page", () => {
    for (const uri of ["javascript:alert(1)", "data:text/html,hi", "file:///etc/passwd", "/q/water-1", "", 7, null]) {
      const post = record("Click me", [["me", { $type: "app.bsky.richtext.facet#link", uri }]])
      assert.deepEqual([wordsOf(post), linksIn(post)], [["Click me"], []], String(uri))
      assert.deepEqual(
        linksIn({ text: "", embed: { external: { uri } } }).flatMap((it) => questionsIn([it], HOST)),
        [],
      )
    }
  })

  test("says where it leads if it looks like an address, and nobody can pretend that it is another one", () => {
    const shown = (words: string, uri: string) => wordsOf(record(words, [[words, link(uri)]]))[0]![0]
    const real = "https://my-bank.com.evil.example/login?for=my-bank.com&and=you"
    for (const words of [
      "my-bank.com",
      "https://my-bank.com/login",
      "MY-BANK.COM:",
      "my-bank.com log in",
      "www.my-bank.com.",
    ])
      assert.equal(shown(words, real), "my-bank.com.evil.example/login?for=my-bank.com&a…", words)
    assert.equal(shown("https://my-bank.com@evil.example/", "https://my-bank.com@evil.example/"), "evil.example")
    const honest = [
      "en.wikipedia.org/wiki/Oce...",
      "wikipedia.org",
      "https://www.en.Wikipedia.org",
      "this",
      "@ann.test",
    ]
    for (const words of honest) assert.equal(shown(words, "https://en.wikipedia.org/wiki/Ocean"), words)
    assert.equal(shown("müller.example", "https://xn--mller-kva.example/a"), "müller.example")
  })

  test("is read even if somebody has made a mess of it", () => {
    const facet = (byteStart: unknown, byteEnd: unknown, uri = "https://example.org/") => ({
      index: { byteStart, byteEnd },
      features: [link(uri)],
    })
    const mess = [
      ...[null, 7, {}, { index: null }, { index: {}, features: {} }, { index: { byteStart: 0, byteEnd: 2 } }],
      ...[facet(-1, 2), facet(3, 3), facet(4, 2), facet(0, 99), facet(0.5, 2), facet("0", "2"), facet(0, 2, "no")],
      { index: { byteStart: 0, byteEnd: 5 }, features: [null, 7, {}, link("https://example.org/a")] },
      // This one begins inside of the one before.
      facet(3, 8),
      facet(6, 8, "https://example.org/b"),
    ]
    const post = { text: "Hello you", facets: mess } as PostRecord
    assert.deepEqual(wordsOf(post), [["Hello", "https://example.org/a"], " ", ["yo", "https://example.org/b"], "u"])
    for (const text of [undefined, null, 7, {}, []]) assert.deepEqual(wordsOf({ text, facets: mess } as PostRecord), [])
    assert.deepEqual(wordsOf({ text: "Hi", facets: "none" }), ["Hi"])
    const odd = [
      undefined,
      null,
      7,
      "x",
      [],
      { external: 7 },
      { external: { uri: {} } },
      { media: null },
      { record: 7 },
    ]
    for (const embed of odd) {
      const post = { text: "Hi", embed, reply: embed } as PostRecord
      assert.deepEqual([linksIn(post), quotedBy(post), answeredBy(post)], [[], null, null], JSON.stringify(embed))
    }
    // The database would not even look for the first one.
    for (const uri of ["\u0000", "\ud800", "at://did:plc:abc234/app.bsky.feed.like/3kabc", "https://example.org/"]) {
      const post = { reply: { parent: { uri } }, embed: { record: { uri, record: { uri } } } }
      assert.deepEqual([answeredBy(post), quotedBy(post)], [null, null], JSON.stringify(uri))
    }
    const half = record("Look, #half", [["#half", { $type: "app.bsky.richtext.facet#tag", tag: "\ud83d" }]])
    assert.deepEqual(linksIn(half), ["https://bsky.app/hashtag/%EF%BF%BD"])
  })

  test("keeps its paragraphs, but nothing that is invisible or towers over the rest", () => {
    assert.deepEqual(wordsOf({ text: "One.\r\n\r\n\n \n\nTwo.\nThree." }), ["One.\n\nTwo.\nThree."])
    assert.deepEqual(wordsOf({ text: "a\u202Eb\u200Bc\u0007d\u2028e" }), ["abc d\ne"])
    assert.deepEqual(wordsOf({ text: `Z${"\u0351".repeat(40)}!` }), [`Z${"\u0351".repeat(4)}!`])
    assert.deepEqual(wordsOf({ text: "👩‍👩‍👧 and 🏳️‍🌈" }), ["👩‍👩‍👧 and 🏳️‍🌈"])
  })

  test("does not repeat the way to the page that it is on", () => {
    const here = (text: string, words = "cohere.test/q/water-1") =>
      wordsOn("water-1", wordsOf(record(text, [[words, link(page("water-1"))]])), HOST)
    assert.deepEqual(here("cohere.test/q/water-1\n\nI agree.\n"), ["I agree."])
    assert.deepEqual(here("I agree.\n\ncohere.test/q/water-1"), ["I agree."])
    assert.deepEqual(here("cohere.test/q/water-1"), [], "nothing is left")
    assert.deepEqual(here("I think this is right.", "this"), ["I think ", ["this", page("water-1")], " is right."])
    const other = wordsOf(record("cohere.test/q/water-2 as well", [["cohere.test/q/water-2", link(page("water-2"))]]))
    assert.deepEqual(wordsOn("water-1", other, HOST), [["cohere.test/q/water-2", page("water-2")], " as well"])
  })
})

test("a post is from when it says, but never from after Bluesky heard of it", () => {
  const heard = Date.parse("2026-12-26T12:00:00Z")
  const at = (createdAt: unknown) => new Date(writtenAt({ createdAt }, heard)).toISOString()
  assert.equal(at("2026-12-26T11:59:58.5Z"), "2026-12-26T11:59:58.500Z")
  assert.equal(at("2024-02-03T04:05:06Z"), "2024-02-03T04:05:06.000Z")
  for (const odd of ["2030-01-01T00:00:00Z", "0000-01-01T00:00:00Z", "yesterday", "", null, 7])
    assert.equal(at(odd), "2026-12-26T12:00:00.000Z", String(odd))
})

test("a post says its language, if it is one", () => {
  assert.equal(languageOf({ langs: ["pt-BR", "en"] }), "pt-BR")
  for (const langs of [undefined, [], [""], ['"><script>'], [7], "en"]) assert.equal(languageOf({ langs }), null)
})

test("only what looks like the address of a post is one", () => {
  assert.ok(isPost("at://did:plc:abc234/app.bsky.feed.post/3kabc"))
  assert.ok(isPost("at://did:web:ann.example%3A8443/app.bsky.feed.post/3kabc"))
  for (const uri of [
    "at://ann.test/app.bsky.feed.post/3kabc",
    "at://did:plc:abc234/app.bsky.feed.like/3kabc",
    "at://did:plc:abc234/app.bsky.feed.post/",
    "at://did:plc:abc234/app.bsky.feed.post/3kabc/x",
    "at://did:plc:abc234/app.bsky.feed.post/3k\nabc",
    `at://did:plc:abc234/app.bsky.feed.post/${"x".repeat(101)}`,
    "https://bsky.app/profile/ann.test/post/3kabc",
  ])
    assert.ok(!isPost(uri), uri)
})

test("only what is about a post is heard, and nothing that comes over the stream does any harm", () => {
  const commit = {
    $type: "network.bsky.jetstream.subscribeEvents#commit",
    did: "did:plc:abc",
    collection: "app.bsky.feed.post",
    rkey: "3k1",
    operation: "create",
    record: { text: "Hi" },
    time: "2026-12-26T23:27:38.545024Z",
  }
  const say = (payload: unknown) => read(JSON.stringify({ $type: "message", payload }))
  assert.deepEqual(say(commit), {
    uri: "at://did:plc:abc/app.bsky.feed.post/3k1",
    did: "did:plc:abc",
    what: "create",
    record: { text: "Hi" },
    at: Date.parse("2026-12-26T23:27:38.545Z"),
  })
  assert.equal(say({ ...commit, operation: "delete", record: undefined })?.record, null)
  for (const odd of [
    ...[null, 7, "x", {}, { ...commit, collection: "app.bsky.feed.like" }, { ...commit, operation: "sync" }],
    ...[
      { ...commit, did: 7 },
      { ...commit, rkey: null },
      { ...commit, time: "soon" },
      { ...commit, record: null },
    ],
  ])
    assert.equal(say(odd), null, JSON.stringify(odd))
  for (const odd of ["", "{", "null", "[]", new ArrayBuffer(4), undefined]) assert.equal(read(odd), null)
})

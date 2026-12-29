import assert from "node:assert/strict"
import { describe, test } from "node:test"
import { addressesIn, compose, isLanguageTag, lengthOf, unfit } from "../server/compose.ts"
import { type PostRecord, threadOf, wordsOf } from "../server/record.ts"
import { createSeal, keyFrom } from "../server/seal.ts"
import { newKey } from "../server/tid.ts"
import { MOST_LETTERS } from "../shared/talk.ts"

/** The parts of writing a post that need nobody else: how long a text is, where its links are, and what it is called. */

const FAMILY = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}"
const FLAG = "\u{1F1E9}\u{1F1EA}"

describe("a text for a post", () => {
  test("is as long as the letters that somebody sees in it", () => {
    for (const [text, length] of [
      ["", 0],
      ["abc", 3],
      ["e\u0301", 1],
      [FAMILY, 1],
      [`${FLAG}${FLAG}`, 2],
      ["a\nb", 3],
    ] as const)
      assert.equal(lengthOf(text), length, JSON.stringify(text))
  })

  test("fits if Bluesky would take it: three hundred letters, and three thousand bytes", () => {
    for (const empty of ["", " ", "\n\t \u00a0"]) assert.equal(unfit(empty), "empty", JSON.stringify(empty))
    assert.equal(unfit("a".repeat(MOST_LETTERS)), null)
    assert.equal(unfit("a".repeat(MOST_LETTERS + 1)), "too-long")
    assert.equal(unfit(FLAG.repeat(MOST_LETTERS)), null, "each flag is four of what a computer counts")
    assert.equal(unfit(FLAG.repeat(MOST_LETTERS + 1)), "too-long")
    // A family is eighteen bytes, so 166 of them and twelve letters are exactly as many as there may be.
    const full = FAMILY.repeat(166) + "a".repeat(12)
    assert.deepEqual([Buffer.byteLength(full), lengthOf(full), unfit(full)], [3000, 178, null])
    assert.equal(unfit(`${full}a`), "too-long")
  })
})

describe("the links in a text", () => {
  /** Which addresses become links, and which bytes of the text lead there. */
  const found = (text: string) =>
    addressesIn(text).map(({ index, features }) => {
      const words = Buffer.from(text).subarray(index.byteStart, index.byteEnd).toString()
      assert.equal(words, features[0].uri, "a link leads to what it says")
      return [features[0].uri, index.byteStart]
    })

  test("are the addresses that are written out, by where they are in bytes", () => {
    assert.deepEqual(found("https://example.com"), [["https://example.com", 0]])
    assert.deepEqual(found(`${FAMILY} é https://example.com/é?x=1#y and http://example.org`), [
      ["https://example.com/é?x=1#y", 18 + 4],
      ["http://example.org", 18 + 4 + 28 + 5],
    ])
    assert.deepEqual(found("Two lines:\nhttps://example.com/a\nhttps://example.com/b"), [
      ["https://example.com/a", 11],
      ["https://example.com/b", 33],
    ])
  })

  test("end where the address ends, and not where the sentence does", () => {
    assert.deepEqual(found("See https://example.com."), [["https://example.com", 4]])
    assert.deepEqual(found("Is it https://example.com/a?b=1?!"), [["https://example.com/a?b=1", 6]])
    assert.deepEqual(found("(see https://example.com/a)."), [["https://example.com/a", 5]])
    assert.deepEqual(found("(https://example.com/a), and so on"), [["https://example.com/a", 1]])
    assert.deepEqual(found("https://en.wikipedia.org/wiki/Fish_(food)"), [
      ["https://en.wikipedia.org/wiki/Fish_(food)", 0],
    ])
  })

  test("are nothing else: no names of people, no tags, and nothing that is only half an address", () => {
    for (const text of [
      "Nothing to see here.",
      "example.com and www.example.com",
      "@alice.test and #tag",
      "mailto:alice@example.com or ftp://example.com/file",
      "xhttps://example.com",
      "https://",
      "javascript:alert(1)",
    ])
      assert.deepEqual(found(text), [], text)
  })

  test("are only what can be an address: Bluesky would refuse the whole post for a link that is none", () => {
    for (const text of ["https:///x", "See http://[oops and more", `https://${"a".repeat(101)}.example/`, "https://?x"])
      assert.deepEqual(found(text), [], text)
    // What is next to it in the same text is a link all the same.
    assert.deepEqual(found("https:///x or https://example.com/x"), [["https://example.com/x", 14]])
  })
})

describe("a post that is written from here", () => {
  const at = Date.UTC(2026, 11, 28, 12, 0, 0, 123)

  test("says no more than it has to", () => {
    assert.deepEqual(compose({ text: "Hello.", at }), {
      $type: "app.bsky.feed.post",
      text: "Hello.",
      createdAt: "2026-12-28T12:00:00.123Z",
    })
    assert.deepEqual(compose({ text: "Olá.", at, lang: "pt-BR" }).langs, ["pt-BR"])
    assert.equal("langs" in compose({ text: "Olá.", at, lang: null }), false)
  })

  test("can name its language only the way that Bluesky takes it", () => {
    const fine = ["en", "pt-BR", "zh-Hant-TW", "sr-Latn-RS", "es-419", "de-1996", "de-DE-1901", "ca-valencia", "tlh"]
    for (const tag of fine) assert.equal(isLanguageTag(tag), true, tag)
    // Each of these looks like one, and the real Bluesky refuses the whole post for it.
    const almost = ["en-12", "en-ab-cd", "en-a1", "de-12345678-ab", "en-ab-cdefg-hi", "xx-99", "eng-ab-12", "en-us-ab"]
    for (const tag of almost) assert.equal(isLanguageTag(tag), false, tag)
    // And what is no name of a language, or of a kind so rare that it is not worth finding out who takes it.
    const other = [
      "",
      "e",
      "english",
      "en_US",
      "en-",
      "-en",
      "EN",
      "de-1996-1996",
      "en-US-u-hc-h23",
      "x-private",
      "a b",
    ]
    for (const tag of other) assert.equal(isLanguageTag(tag), false, tag)
  })

  test("is read back the way it was written, links and all", () => {
    const text = `  Spaces stay ${FAMILY}, and so does https://example.com/a.\n\nAnd a second paragraph.`
    const record = compose({ text, at }) as unknown as PostRecord
    assert.equal(record.text, text)
    assert.deepEqual(
      wordsOf(record).filter((part) => typeof part !== "string"),
      [["https://example.com/a", "https://example.com/a"]],
    )
  })

  test("comes with a card if it begins a thread, and with what it answers if it does not", () => {
    const thumb = { $type: "blob" as const, ref: { $link: "bafkreia" }, mimeType: "image/png", size: 7 }
    const card = { uri: "https://cohere.test/q/one", title: "Is it one?", description: "Say so.", thumb }
    assert.deepEqual(compose({ text: "A thread.", at, card }).embed, {
      $type: "app.bsky.embed.external",
      external: card,
    })

    const [root, parent] = [
      { uri: "at://did:plc:one/app.bsky.feed.post/3kaaaaaaaaaaa", cid: "bafyreia" },
      { uri: "at://did:plc:two/app.bsky.feed.post/3kbbbbbbbbbbb", cid: "bafyreib" },
    ]
    const answer = compose({ text: "An answer.", at, above: { root, parent } })
    assert.deepEqual([answer.reply, "embed" in answer], [{ root, parent }, false])
    assert.deepEqual(threadOf(answer as unknown as PostRecord), root, "and whoever answers that finds the beginning")
    assert.equal(threadOf({ text: "No answer." }), null)
    assert.equal(threadOf({ text: "Half of one.", reply: { root: { uri: root.uri } } }), null, "not without its name")
  })
})

test("the key of a new post is of the kind that Bluesky makes up, and never the same twice", () => {
  const keys = Array.from({ length: 2_000 }, () => newKey())
  for (const key of keys) assert.match(key, /^[2-7a-j][2-7a-z]{12}$/)
  assert.equal(new Set(keys).size, keys.length)
  assert.deepEqual([...keys].sort(), keys, "a later one sorts after an earlier one")
  // Not even if the clock of this computer is set back.
  const afterwards = newKey(Date.now() - 3_600_000)
  assert.ok(afterwards > keys.at(-1)!)
  // It says when it was made, in millionths of a second, in the 32 letters that Bluesky counts with.
  const letters = "234567abcdefghijklmnopqrstuvwxyz"
  const made = [...newKey().slice(0, 11)].reduce((sum, letter) => sum * 32 + letters.indexOf(letter), 0) / 1_000
  assert.ok(Math.abs(made - Date.now()) < 5_000, new Date(made).toISOString())
})

describe("what is sealed", () => {
  const key = keyFrom("0123456789abcdef".repeat(4))!

  test("opens with the key that sealed it, for whom it is about, and for nobody else", () => {
    const seal = createSeal(key)
    const sealed = seal.seal('{"refresh_token":"ref-secret"}', "did:plc:alice")
    assert.equal(seal.open(sealed, "did:plc:alice"), '{"refresh_token":"ref-secret"}')
    assert.equal(seal.open(sealed, "did:plc:bob"), null, "not in the row of somebody else")
    assert.equal(createSeal(keyFrom("f".repeat(64))!).open(sealed, "did:plc:alice"), null, "not with another key")
    assert.ok(!sealed.toString("latin1").includes("secret"))
    assert.notDeepEqual(seal.seal("the same", "did:plc:alice"), seal.seal("the same", "did:plc:alice"))
  })

  test("does not open once anybody has changed a single bit of it", () => {
    const seal = createSeal(key)
    const sealed = seal.seal("Something that is worth keeping.", "did:plc:alice")
    for (let at = 0; at < sealed.length; at++) {
      const changed = Buffer.from(sealed)
      changed[at]! ^= 1
      assert.equal(seal.open(changed, "did:plc:alice"), null, `byte ${at}`)
    }
    assert.equal(seal.open(sealed.subarray(0, 20), "did:plc:alice"), null)
    assert.equal(seal.open(Buffer.alloc(0), "did:plc:alice"), null)
    assert.equal(seal.open(sealed, "did:plc:alice"), "Something that is worth keeping.")
  })

  test("takes a key of 32 bytes in hex, and nothing else", () => {
    assert.equal(keyFrom("AbCdEf0123456789".repeat(4))?.length, 32)
    for (const wrong of ["", "swordfish", "0".repeat(63), "0".repeat(65), "g".repeat(64), ` ${"0".repeat(64)}`])
      assert.equal(keyFrom(wrong), null, wrong)
  })
})

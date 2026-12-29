import assert from "node:assert/strict"
import { test } from "node:test"
import { lengthOf, unfit } from "../server/compose.ts"
import { MOST_LETTERS } from "../shared/talk.ts"
import { countOf, FEW, lettersOf, roomFor } from "../src/lib/letters.ts"

/** How long a post may be, as the page counts it while somebody writes. The server has the last word: see compose.ts. */

const FAMILY = "👨‍👩‍👧‍👦"

test("what people see as one letter counts as one", () => {
  assert.equal(roomFor(""), MOST_LETTERS)
  assert.equal(roomFor("abc"), MOST_LETTERS - 3)
  assert.equal(roomFor(FAMILY), MOST_LETTERS - 1)
  assert.equal(roomFor("🇩🇪 🏳️‍🌈"), MOST_LETTERS - 3)
  // An e with its accent beside it, and a letter of one that is made of three.
  assert.equal(roomFor("e\u0301"), MOST_LETTERS - 1)
  assert.equal(roomFor("각"), MOST_LETTERS - 1)
  assert.deepEqual(lettersOf(`a${FAMILY}b`), ["a", FAMILY, "b"])
})

test("what is around a text does not count, because the server leaves it out", () => {
  assert.equal(roomFor("  hi \n\n"), MOST_LETTERS - 2)
  assert.equal(roomFor(" \n "), MOST_LETTERS)
  // What is in between does.
  assert.equal(roomFor("a\n\nb"), MOST_LETTERS - 4)
})

test("past the end it says how many have to go", () => {
  assert.equal(roomFor("x".repeat(MOST_LETTERS)), 0)
  assert.equal(roomFor("x".repeat(MOST_LETTERS + 1)), -1)
  assert.equal(roomFor("x".repeat(MOST_LETTERS + 12)), -12)
  assert.equal(roomFor(FAMILY.repeat(40) + "x".repeat(MOST_LETTERS - 39)), -1)
})

test("of letters that are made of many bytes, fewer fit", () => {
  // Bluesky takes three thousand bytes, and one family is 25 of them.
  assert.equal(roomFor(FAMILY.repeat(120)), MOST_LETTERS - 120)
  assert.equal(roomFor(FAMILY.repeat(121)), -1)
  assert.equal(roomFor(FAMILY.repeat(130)), -10)
})

test("the page and the server agree on what is too long", () => {
  const texts = [
    "",
    "   ",
    "Hello",
    ` ${"x".repeat(MOST_LETTERS)} `,
    "x".repeat(MOST_LETTERS + 1),
    FAMILY.repeat(MOST_LETTERS),
    FAMILY.repeat(120),
    FAMILY.repeat(121),
    "é".repeat(MOST_LETTERS),
    "e\u0301".repeat(MOST_LETTERS + 1),
    `${"🇩🇪".repeat(299)} `,
    "字".repeat(MOST_LETTERS),
  ]
  for (const text of texts) {
    const sent = text.trim()
    assert.equal(roomFor(text) < 0, unfit(sent) === "too-long", `“${text.slice(0, 12)}…” is too long or not for both`)
    if (unfit(sent) !== "too-long") assert.equal(roomFor(text), MOST_LETTERS - lengthOf(sent))
  }
})

test("the counter says nothing until few letters are left", () => {
  assert.equal(countOf(MOST_LETTERS), null)
  assert.equal(countOf(FEW + 1), null)
  assert.deepEqual(countOf(FEW), { count: FEW, says: "left" })
  assert.deepEqual(countOf(23), { count: 23, says: "left" })
  assert.deepEqual(countOf(0), { count: 0, says: "left" })
  assert.deepEqual(countOf(-12), { count: 12, says: "too many" })
})

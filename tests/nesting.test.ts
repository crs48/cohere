import assert from "node:assert/strict"
import { test } from "node:test"
import type { Post } from "../shared/talk.ts"
import { type Answer, DEEPEST, nest } from "../src/lib/nesting.ts"

/** Where the answers of a thread are put on the page: each below the post that it answers. */

const TOP = "at://did:plc:ar7c4by46qjdydhdevvrndac/app.bsky.feed.post/top"
const uriOf = (name: string) => `at://did:plc:ar7c4by46qjdydhdevvrndac/app.bsky.feed.post/${name}`
let clock = 0
/** An answer, written after all those before it. Without `to`, it answers the first post of the thread. */
const reply = (name: string, to?: string): Post => ({
  uri: uriOf(name),
  by: { did: "did:plc:ar7c4by46qjdydhdevvrndac", handle: "ann.test", name: "Ann", avatar: null },
  at: ++clock,
  parent: to === undefined ? TOP : uriOf(to),
  words: [name],
  likes: 0,
})
/** The same as words: a name, and in brackets what is below it. */
const drawn = (answers: Answer[]): string =>
  answers.map(({ post, answers }) => post.words.join("") + (answers.length > 0 ? `(${drawn(answers)})` : "")).join(" ")

test("each answer is below the post that it answers, in the order in which they came", () => {
  const replies = [reply("a"), reply("b"), reply("a1", "a"), reply("c"), reply("b1", "b"), reply("a2", "a")]
  assert.equal(drawn(nest(TOP, replies)), "a(a1 a2) b(b1) c")
  assert.equal(drawn(nest(TOP, [])), "")
  assert.equal(drawn(nest(TOP, [reply("only")])), "only")
})

test("an answer to an answer is a step further in, three levels deep", () => {
  const replies = [reply("a"), reply("a1", "a"), reply("a11", "a1"), reply("b")]
  assert.equal(DEEPEST, 3)
  assert.equal(drawn(nest(TOP, replies)), "a(a1(a11)) b")
})

test("what is deeper than that stays on the third level, right after what it answers", () => {
  const replies = [
    reply("a"),
    reply("a1", "a"),
    reply("a11", "a1"),
    reply("a12", "a1"),
    reply("a111", "a11"),
    reply("a1111", "a111"),
    reply("a112", "a11"),
    reply("a121", "a12"),
  ]
  assert.equal(drawn(nest(TOP, replies)), "a(a1(a11 a111 a1111 a112 a12 a121))")
  // With less room, the same goes for fewer levels.
  assert.equal(drawn(nest(TOP, replies, 2)), "a(a1 a11 a111 a1111 a112 a12 a121)")
  assert.equal(drawn(nest(TOP, replies, 1)), "a a1 a11 a111 a1111 a112 a12 a121")
})

test("an answer whose post is not among them is right below the first post", () => {
  const replies = [reply("a"), reply("lost", "gone"), reply("lost1", "lost"), reply("a1", "a")]
  assert.equal(drawn(nest(TOP, replies)), "a(a1) lost(lost1)")
  // One that says nothing about what it answers is taken the same way.
  const { parent: _, ...silent } = reply("silent")
  assert.equal(drawn(nest(TOP, [reply("a"), silent])), "a silent")
})

test("it is in its place whatever order they come in", () => {
  // What was written a moment ago is at the end of the list, and the post that it answers further up.
  const replies = [reply("a"), reply("b"), reply("c"), reply("new", "a")]
  assert.equal(drawn(nest(TOP, replies)), "a(new) b c")
  // And one can be listed before the post that it answers.
  assert.equal(drawn(nest(TOP, [reply("early", "late"), reply("late")])), "late(early)")
})

test("every answer is there once, however oddly they answer each other", () => {
  const [a, b] = [reply("a", "b"), reply("b", "a")]
  const own = reply("own", "own")
  const twice = reply("twice")
  const nested = nest(TOP, [a, b, own, twice, twice])
  assert.equal(drawn(nested), "own twice a(b)")
})

test("on the last level, an answer to one of its neighbours says whom it answers", () => {
  const replies = [reply("a"), reply("a1", "a"), reply("a11", "a1"), reply("a111", "a11"), reply("a12", "a1")]
  const [a] = nest(TOP, replies)
  const last = a!.answers[0]!.answers
  assert.deepEqual(
    last.map(({ post, to }) => [post.words.join(""), to?.words.join("")]),
    [
      ["a11", undefined],
      ["a111", "a11"],
      ["a12", undefined],
    ],
  )
  // Everywhere else its place says so.
  assert.equal(a!.to, undefined)
  assert.equal(a!.answers[0]!.to, undefined)
})

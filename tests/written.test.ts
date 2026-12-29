import assert from "node:assert/strict"
import { test } from "node:test"
import type { Post, Thread } from "../shared/talk.ts"
import {
  dueAt,
  KEPT_MS,
  oneMore,
  says,
  stillExpected,
  stillKept,
  type Written,
  withWritten,
} from "../src/sync/written.ts"

/** What somebody has just written from here, on the page before the server lists it, and never twice. */

const uriOf = (name: string) => `at://did:plc:ar7c4by46qjdydhdevvrndac/app.bsky.feed.post/${name}`
const post = (name: string, words: Post["words"] = [name]): Post => ({
  uri: uriOf(name),
  by: { did: "did:plc:ar7c4by46qjdydhdevvrndac", handle: "ann.test", name: "Ann", avatar: null },
  at: 1_000,
  words,
  likes: 0,
})
const thread = (name: string, replies: string[] = [], more = 0): Thread => ({
  ...post(name),
  replies: replies.map((each) => post(each)),
  more,
})
const wrote = (name: string, root: string | null = null, since = 0): Written => ({
  post: post(name),
  root: root === null ? null : uriOf(root),
  since,
})
/** The same as words: each thread, and in brackets its answers. */
const drawn = (threads: Thread[]): string =>
  threads
    .map(({ words, replies }) => `${words.join("")}(${replies.map((reply) => reply.words.join("")).join(" ")})`)
    .join(" ")

test("a new thread is at the top, and an answer at the end of its thread", () => {
  const listed = [thread("b", ["b1", "b2"]), thread("a")]
  assert.equal(drawn(withWritten(listed, [wrote("new")])), "new() b(b1 b2) a()")
  assert.equal(drawn(withWritten(listed, [wrote("b3", "b")])), "b(b1 b2 b3) a()")
  assert.equal(
    drawn(withWritten(listed, [wrote("a1", "a"), wrote("new"), wrote("new1", "new")])),
    "new(new1) b(b1 b2) a(a1)",
  )
  assert.equal(drawn(withWritten(listed, [])), drawn(listed))
  // What the server said stays as it was.
  assert.equal(drawn(listed), "b(b1 b2) a()")
})

test("what the server lists by now is not shown twice", () => {
  const listed = [thread("new"), thread("b", ["b1", "b3"])]
  const written = [wrote("new"), wrote("b3", "b"), wrote("b4", "b")]
  assert.equal(drawn(withWritten(listed, written)), "new() b(b1 b3 b4)")
  assert.deepEqual(stillKept(written, listed, 1), [written[2]])
  // Nor is one that was written twice, should that ever happen.
  assert.equal(drawn(withWritten([], [wrote("new"), wrote("new")])), "new()")
})

test("an answer to a thread that is not shown has no place, but is not forgotten", () => {
  const written = [wrote("x1", "x")]
  assert.equal(drawn(withWritten([thread("a")], written)), "a()")
  assert.deepEqual(stillKept(written, [thread("a")], 1), written)
  assert.equal(drawn(withWritten([thread("x"), thread("a")], written)), "x(x1) a()")
})

test("it is kept for two minutes, or until the server lists it, whichever is first", () => {
  const written = [wrote("early", null, 1_000), wrote("late", null, 61_000)]
  assert.equal(KEPT_MS, 120_000)
  assert.deepEqual(stillKept(written, [], 1_000 + KEPT_MS - 1), written)
  assert.deepEqual(stillKept(written, [], 1_000 + KEPT_MS), [written[1]])
  assert.deepEqual(stillKept(written, [thread("late")], 1_000 + KEPT_MS - 1), [written[0]])
  assert.deepEqual(stillKept(written, [], 61_000 + KEPT_MS), [])
  assert.equal(dueAt(written, null), 1_000 + KEPT_MS)
  assert.equal(dueAt([], null), null)
  assert.equal(dueAt([], { count: 4, since: 500 }), 500 + KEPT_MS)
  assert.equal(dueAt(written, { count: 4, since: 500 }), 500 + KEPT_MS)
})

test("the heading counts a new post at once, and never twice", () => {
  // Three were counted when it was sent. The server may count the new one before the page hears that it is there.
  const expected = oneMore(null, 3, 1_000)
  assert.deepEqual(expected, { count: 4, since: 1_000 })
  assert.deepEqual(stillExpected(expected, 3, 2_000), expected)
  // Once the server counts as many, its number is the one to go by: nothing is added to it.
  assert.equal(stillExpected(expected, 4, 2_000), null)
  assert.equal(stillExpected(expected, 5, 2_000), null)
  // And if it never does, because the post was gone again at once, the page lets go of it.
  assert.equal(stillExpected(expected, 3, 1_000 + KEPT_MS), null)
  assert.equal(stillExpected(null, 3, 2_000), null)
})

test("of two posts in a row, each one is counted once", () => {
  const first = oneMore(null, 3, 1_000)
  // The second one was sent when the heading said four, whether the server had counted the first one or not.
  assert.deepEqual(oneMore(first, 4, 2_000), { count: 5, since: 2_000 })
  // Two that were sent at the same moment only count for one until the server says more.
  assert.deepEqual(oneMore(first, 3, 2_000), { count: 4, since: 2_000 })
})

test("a post says what was written, give or take what the server tidies", () => {
  assert.equal(says(post("p", ["Hello there"]), "Hello there"), true)
  assert.equal(says(post("p", ["Hello there"]), "  Hello   there \n"), true)
  assert.equal(says(post("p", ["One\n\nTwo"]), "One\n\n\n\nTwo"), true)
  assert.equal(says(post("p", ["Caf\u00e9"]), "Cafe\u0301"), true)
  assert.equal(says(post("p", ["Hello"]), "Hel\u200blo"), true)
  // Where it leads somewhere, the address is what they typed.
  const linked: Post["words"] = ["Read ", ["example.com/a…", "https://example.com/a/very/long/way"], " first"]
  assert.equal(says(post("p", linked), "Read https://example.com/a/very/long/way first"), true)
  assert.equal(says(post("p", ["Hello there"]), "Hello there!"), false)
  assert.equal(says(post("p", ["👍"]), "👎"), false)
  assert.equal(says(post("p", []), ""), true)
})

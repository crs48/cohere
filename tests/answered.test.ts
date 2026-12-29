import assert from "node:assert/strict"
import { test } from "node:test"
import type { Post, Thread } from "../shared/talk.ts"
import { threadOf, withAnswered } from "../src/lib/answered.ts"

/** The post that somebody is answering stays on the page, whatever becomes of it in the meantime. */

const uriOf = (name: string) => `at://did:plc:ar7c4by46qjdydhdevvrndac/app.bsky.feed.post/${name}`
const post = (name: string, at: number): Post => ({
  uri: uriOf(name),
  by: { did: "did:plc:ar7c4by46qjdydhdevvrndac", handle: "ann.test", name: "Ann", avatar: null },
  at,
  words: [name],
  likes: 0,
})
const thread = (name: string, at: number, replies: Post[] = [], more = 0): Thread => ({
  ...post(name, at),
  replies,
  more,
})
/** The same as words: each thread, and in brackets its answers. */
const drawn = (threads: Thread[]): string =>
  threads
    .map(
      ({ words, replies }) =>
        words.join("") + (replies.length > 0 ? `(${replies.map((it) => it.words).join(" ")})` : ""),
    )
    .join(" ")

const [first, second] = [thread("first", 10, [post("a", 11), post("b", 12), post("c", 13)]), thread("second", 20)]

test("a post is found in its thread, as its first post or as one of its answers", () => {
  assert.equal(threadOf([second, first], uriOf("first")), first)
  assert.equal(threadOf([second, first], uriOf("b")), first)
  assert.equal(threadOf([second, first], uriOf("second")), second)
  assert.equal(threadOf([second, first], uriOf("nobody")), undefined)
})

test("nothing changes while the post that somebody answers is there, or while nobody answers anything", () => {
  const threads = [second, first]
  assert.equal(withAnswered(threads, uriOf("b"), first), threads)
  assert.equal(withAnswered(threads, null, first), threads)
  assert.equal(drawn(withAnswered([second], null, first)), "second")
  // It was never seen here, so there is nothing to put back.
  assert.equal(drawn(withAnswered([second], uriOf("b"), null)), "second")
  assert.equal(drawn(withAnswered([second], uriOf("b"), second)), "second")
})

test("a thread that has gone comes back where it was, for as long as somebody answers a post in it", () => {
  const newer = thread("newer", 30)
  assert.equal(drawn(withAnswered([newer, second], uriOf("first"), first)), "newer second first(a b c)")
  assert.equal(drawn(withAnswered([newer], uriOf("b"), first)), "newer first(a b c)")
  const older = thread("older", 5)
  assert.equal(drawn(withAnswered([second, older], uriOf("first"), first)), "second first(a b c) older")
  assert.equal(drawn(withAnswered([], uriOf("first"), first)), "first(a b c)")
})

test("an answer that has gone from its thread comes back among the others, and only that one", () => {
  // Somebody has deleted two of them, and somebody else has written a new one.
  const now = thread("first", 10, [post("a", 11), post("d", 14)], 2)
  const shown = withAnswered([second, now], uriOf("b"), first)
  assert.equal(drawn(shown), "second first(a b d)")
  assert.equal(shown[1]!.more, 2)
  assert.equal(shown[0], second)
  // What the server lists is not changed by it.
  assert.equal(drawn([second, now]), "second first(a d)")
})

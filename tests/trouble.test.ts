import assert from "node:assert/strict"
import { test } from "node:test"
import { allowing, keepPlace, readNews, takePlace } from "../src/lib/allowing.ts"
import { isUnknown, NO_ANSWER, OFFLINE, troubleWith, withoutAnswer } from "../src/lib/trouble.ts"
import { HttpError } from "../src/sync/engine.ts"

// What the page says when a post could not be written, and how it finds its way back from Bluesky.

/** What a tab keeps, without a browser. */
function tab(): Pick<Storage, "getItem" | "setItem" | "removeItem"> & { all: Map<string, string> } {
  const all = new Map<string, string>()
  return {
    all,
    getItem: (name) => all.get(name) ?? null,
    setItem: (name, value) => void all.set(name, value),
    removeItem: (name) => void all.delete(name),
  }
}

test("each reason why a post was not written has a sentence of its own", () => {
  const reply = { isReply: true }
  assert.equal(troubleWith("gone", reply), "That post isn’t there any more.")
  assert.equal(
    troubleWith("closed", reply),
    "Replies to this post are limited on Bluesky, so yours can’t be posted from here.",
  )
  assert.equal(troubleWith("unreachable", reply), NO_ANSWER)
  assert.equal(NO_ANSWER, "Bluesky isn’t answering. Your text is still here, and sending it again is safe.")
  assert.equal(OFFLINE, "You’re offline. Your text is still here.")
  // A post about a question answers no other post, so it is the question that has gone.
  assert.equal(troubleWith("gone", { isReply: false }), "This question isn’t there any more.")
  // The counter keeps these two from happening. If they happen all the same, the page still says something.
  assert.notEqual(troubleWith("empty", reply), "")
  assert.notEqual(troubleWith("too-long", reply), "")
})

test("how long to wait is said in whole minutes, rounded up", () => {
  const wait = (seconds: number | undefined) => troubleWith("slow-down", { wait: seconds, isReply: false })
  assert.equal(wait(600), "That’s a lot of posts in a short time. Try again in 10 minutes.")
  assert.equal(wait(61), "That’s a lot of posts in a short time. Try again in 2 minutes.")
  assert.equal(wait(121), "That’s a lot of posts in a short time. Try again in 3 minutes.")
  for (const short of [60, 59, 10, 1, 0, undefined])
    assert.equal(wait(short), "That’s a lot of posts in a short time. Try again in a minute.")
})

test("without an answer, the page says what it knows and no more", () => {
  // The server was reached and said no: nothing was written.
  assert.equal(withoutAnswer(new HttpError(429, 90), true), troubleWith("slow-down", { wait: 90, isReply: false }))
  assert.equal(withoutAnswer(new HttpError(400, 0), true), "That didn’t work. Your text is still here.")
  // The server broke down over it, or nothing came back in time: the post may be there.
  assert.equal(withoutAnswer(new HttpError(502, 0), true), NO_ANSWER)
  assert.equal(withoutAnswer(new DOMException("too late", "TimeoutError"), true), NO_ANSWER)
  // The request never got out.
  assert.equal(withoutAnswer(new TypeError("Failed to fetch"), true), OFFLINE)
  assert.equal(withoutAnswer(new DOMException("too late", "TimeoutError"), false), OFFLINE)
})

test("only a server that says no in so many words has surely written nothing", () => {
  for (const status of [400, 401, 403, 404, 413, 429]) assert.equal(isUnknown(new HttpError(status, 0)), false)
  for (const status of [500, 502, 503, 504]) assert.equal(isUnknown(new HttpError(status, 0)), true)
  assert.equal(isUnknown(new TypeError("Failed to fetch")), true)
  assert.equal(isUnknown(new DOMException("too late", "TimeoutError")), true)
})

test("the news from Bluesky is taken out of the address, and everything else stays", () => {
  assert.deepEqual(readNews("/q/energy-1?posting=ready"), { address: "/q/energy-1", news: "ready" })
  assert.deepEqual(readNews("/q/energy-1?lens=following&posting=cancelled"), {
    address: "/q/energy-1?lens=following",
    news: "cancelled",
  })
  assert.deepEqual(readNews("/q/energy-1?posting=other-account&lens=following"), {
    address: "/q/energy-1?lens=following",
    news: "other-account",
  })
  assert.deepEqual(readNews("/?posting=failed"), { address: "/", news: "failed" })
  // Nothing to take out.
  assert.equal(readNews("/q/energy-1"), null)
  assert.equal(readNews("/q/energy-1?lens=following"), null)
})

test("news that nobody knows is taken out without a word", () => {
  assert.deepEqual(readNews("/q/energy-1?posting=whatever"), { address: "/q/energy-1", news: null })
  assert.deepEqual(readNews("/q/energy-1?posting="), { address: "/q/energy-1", news: null })
})

test("an address that would lead to another site stays on this one", () => {
  assert.deepEqual(readNews("//elsewhere.example/q?posting=ready"), { address: "/elsewhere.example/q", news: "ready" })
})

test("where somebody was writing is kept for the way to Bluesky and back, and given out once", () => {
  const kept = tab()
  keepPlace({ question: "energy-1", parent: "at://did:plc:ann/app.bsky.feed.post/1" }, () => kept)
  assert.deepEqual(
    takePlace(() => kept),
    { question: "energy-1", parent: "at://did:plc:ann/app.bsky.feed.post/1" },
  )
  assert.equal(
    takePlace(() => kept),
    null,
  )
  assert.equal(kept.all.size, 0)

  keepPlace({ question: "energy-1", parent: null }, () => kept)
  assert.deepEqual(
    takePlace(() => kept),
    { question: "energy-1", parent: null },
  )
})

test("a place from long ago leads nowhere, and neither does anything else that is kept there", (t) => {
  const kept = tab()
  t.mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 0, 1) })
  keepPlace({ question: "energy-1", parent: null }, () => kept)
  t.mock.timers.setTime(Date.UTC(2026, 0, 1, 1, 0, 1))
  assert.equal(
    takePlace(() => kept),
    null,
  )
  assert.equal(kept.all.size, 0)

  for (const odd of ["", "{", "[]", "7", '{"question":7,"at":1}', '{"question":"a","parent":7,"at":1}', '"energy-1"']) {
    kept.all.set("cohere:saying", odd)
    assert.equal(
      takePlace(() => kept),
      null,
      odd,
    )
  }
})

test("a browser that keeps nothing only means that nobody is led back", () => {
  const refuse = () => {
    throw new DOMException("no", "SecurityError")
  }
  keepPlace({ question: "energy-1", parent: null }, refuse)
  assert.equal(takePlace(refuse), null)
})

test("nobody is asked whether Cohere may post for them until they send something", () => {
  assert.equal(allowing.get(), null)
})

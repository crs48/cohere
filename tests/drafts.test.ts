import assert from "node:assert/strict"
import { test } from "node:test"
import { type Draft, Drafts, newDraft, newKey } from "../src/lib/drafts.ts"

/** What somebody is writing about a question or to a post, and the key that keeps it from being posted twice. */

/** What a tab keeps things in, or something that only looks like it. */
function storage(broken = false) {
  const kept = new Map<string, string>()
  const refuse = (): never => {
    throw new DOMException("The operation is insecure.", "SecurityError")
  }
  return {
    kept,
    getItem: (name: string) => (broken ? refuse() : (kept.get(name) ?? null)),
    setItem: (name: string, value: string) => void (broken ? refuse() : kept.set(name, value)),
    removeItem: (name: string) => void (broken ? refuse() : kept.delete(name)),
    key: (at: number) => (broken ? refuse() : ([...kept.keys()][at] ?? null)),
    get length() {
      return broken ? refuse() : kept.size
    },
  }
}
const POST = "at://did:plc:ar7c4by46qjdydhdevvrndac/app.bsky.feed.post/3kabc"
const OTHER = "at://did:plc:ar7c4by46qjdydhdevvrndac/app.bsky.feed.post/3kxyz"

test("a key is long enough, made of what the server takes, and never the same twice", () => {
  const keys = Array.from({ length: 2_000 }, newKey)
  for (const key of keys) assert.match(key, /^[A-Za-z0-9_-]{22,64}$/)
  assert.equal(new Set(keys).size, keys.length)
  // Every letter that it can be made of turns up.
  assert.equal(new Set(keys.join("")).size, 64)
  assert.notEqual(newDraft().key, newDraft().key)
  assert.equal(newDraft().text, "")
})

test("a draft is still there after the page has been loaded again", () => {
  const tab = storage()
  const draft: Draft = { key: newKey(), text: "Not so fast." }
  new Drafts(() => tab).keep("q-one", null, draft)
  // Another page in the same tab finds what the first one kept.
  assert.deepEqual(new Drafts(() => tab).of("q-one"), draft)
})

test("there is one about each question, and one to each post that somebody answers", () => {
  const tab = storage()
  const all = new Drafts(() => tab)
  const [about, to, toOther, elsewhere] = [newDraft(), newDraft(), newDraft(), newDraft()].map((draft, n) => ({
    ...draft,
    text: `Text ${n}`,
  })) as [Draft, Draft, Draft, Draft]
  all.keep("q-one", null, about)
  all.keep("q-one", POST, to)
  all.keep("q-one", OTHER, toOther)
  all.keep("q-two", null, elsewhere)
  assert.deepEqual(all.of("q-one"), about)
  assert.deepEqual(all.of("q-one", POST), to)
  assert.deepEqual(all.of("q-one", OTHER), toOther)
  assert.deepEqual(all.of("q-two"), elsewhere)
  assert.equal(all.of("q-two", POST), null)
  // A later one takes the place of the one before.
  all.keep("q-one", POST, { ...to, text: "Changed" })
  assert.deepEqual(all.of("q-one", POST), { ...to, text: "Changed" })
  assert.deepEqual(all.of("q-one", OTHER), toOther)
})

test("a draft goes when the post is there, and when somebody empties the field", () => {
  const tab = storage()
  const drafts = new Drafts(() => tab)
  const draft = { ...newDraft(), text: "Soon gone" }
  drafts.keep("q-one", null, draft)
  drafts.keep("q-one", POST, draft)
  assert.equal(drafts.any(), true)
  drafts.drop("q-one", null)
  assert.equal(drafts.of("q-one"), null)
  drafts.keep("q-one", POST, { ...draft, text: "" })
  assert.equal(drafts.of("q-one", POST), null)
  assert.equal(tab.kept.size, 0)
  assert.equal(drafts.any(), false)
})

test("one that was sent keeps its key, even with nothing left in it", () => {
  const tab = storage()
  const drafts = new Drafts(() => tab)
  const sent: Draft = { ...newDraft(), text: "Did this arrive?", tried: true }
  drafts.keep("q-one", null, sent)
  // The post may be on Bluesky. Whatever is written there next has to be sent under the same key.
  drafts.keep("q-one", null, { ...sent, text: "" })
  assert.deepEqual(drafts.of("q-one"), { ...sent, text: "" })
  drafts.keep("q-one", null, { ...sent, text: "Once more" })
  assert.equal(drafts.of("q-one")?.key, sent.key)
  drafts.drop("q-one", null)
  assert.equal(drafts.of("q-one"), null)
})

test("where the browser keeps nothing, a draft lasts for as long as the page", () => {
  const drafts = new Drafts(() => storage(true))
  const draft = { ...newDraft(), text: "Private mode" }
  assert.equal(drafts.of("q-one"), null)
  assert.equal(drafts.any(), false)
  drafts.keep("q-one", null, draft)
  drafts.keep("q-one", POST, draft)
  assert.deepEqual(drafts.of("q-one"), draft)
  assert.equal(drafts.any(), true)
  drafts.keep("q-one", null, { ...draft, text: "" })
  assert.equal(drafts.of("q-one"), null)
  drafts.drop("q-one", POST)
  assert.equal(drafts.of("q-one", POST), null)
  assert.equal(drafts.any(), false)
  // A browser can also have no such thing at all.
  const none = new Drafts(() => {
    throw new ReferenceError("sessionStorage is not defined")
  })
  none.keep("q-one", null, draft)
  assert.deepEqual(none.of("q-one"), draft)
})

test("what is kept there and is no draft is not taken for one", () => {
  const tab = storage()
  const drafts = new Drafts(() => tab)
  const wrong = ["{", "null", "[]", '"text"', '{"text":"No key"}', '{"key":"short","text":"x"}', '{"key":1,"text":2}']
  for (const kept of [...wrong, JSON.stringify({ key: newKey(), text: "x", tried: "yes" })]) {
    tab.kept.set("cohere:say:q-one", kept)
    assert.equal(drafts.of("q-one"), null, kept)
  }
  // Something else in the same storage is not a draft either.
  tab.kept.clear()
  tab.kept.set("cohere:draft", "{}")
  assert.equal(drafts.any(), false)
})

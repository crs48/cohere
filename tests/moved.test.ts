import assert from "node:assert/strict"
import { test } from "node:test"
import { tidyBody } from "../shared/ask.ts"
import { HOME_HEADER, PROTOCOL, PROTOCOL_HEADER } from "../shared/protocol.ts"
import { dropDraft, hasDraft, keepDraft, markSent, unmarkSent } from "../src/lib/asking.ts"
import { createMove, signOutHere, wayOn } from "../src/lib/moved.ts"

const OLD = { origin: "https://old.test", pathname: "/q/oceans-1", search: "?sort=new", hash: "#talk" }
/** What the server answers, with where the site lives now if it says so. */
const answer = (home?: string) => ({ headers: new Headers(home === undefined ? {} : { [HOME_HEADER]: home }) })

function page(mayGo: () => boolean | Promise<boolean> = () => true) {
  const went: string[] = []
  const waiting: (() => void)[] = []
  const follow = createMove({
    here: () => OLD,
    mayGo,
    go: (address) => void went.push(address),
    later: (again) => void waiting.push(again),
  })
  return { follow, went, waiting }
}

test("a page that is open at the old address goes to the same page at the new one", () => {
  const { follow, went } = page()
  follow(answer())
  assert.deepEqual(went, [], "nothing says that the site has moved")
  follow(answer("https://new.test"))
  assert.deepEqual(went, ["https://new.test/q/oceans-1?sort=new#talk"])
  follow(answer("https://new.test"))
  assert.equal(went.length, 1, "once is enough")
})

test("a page at the address of the site stays, and so does one that is told nonsense", () => {
  const { follow, went } = page()
  for (const said of ["https://old.test", "", "new.test", "/q/oceans-1", "javascript:alert(1)", "mailto:me@new.test"])
    follow(answer(said))
  assert.deepEqual(went, [])
})

test("it waits until the server has everything that was said here", () => {
  let saved = false
  const { follow, went, waiting } = page(() => saved)
  follow(answer("https://new.test/"))
  follow(answer("https://new.test/"))
  assert.equal(waiting.length, 1, "it asks itself again, and only once at a time")
  waiting.shift()!()
  assert.deepEqual(went, [], "not yet")
  saved = true
  waiting.shift()!()
  assert.deepEqual(went, ["https://new.test/q/oceans-1?sort=new#talk"])
  assert.equal(waiting.length, 0)
})

test("it can take its time to find out whether it may go, and stays if it could not find out", async () => {
  const found: (boolean | Error)[] = [new Error("could not look"), false, true]
  const { follow, went, waiting } = page(async () => {
    const next = found.shift()
    if (next instanceof Error) throw next
    return next ?? true
  })
  const settled = () => new Promise((done) => setImmediate(done))
  follow(answer("https://new.test"))
  await settled()
  assert.deepEqual(went, [], "not knowing is not a yes")
  assert.equal(waiting.length, 1, "it asks again")
  waiting.shift()?.()
  await settled()
  assert.deepEqual(went, [], "something is still kept here")
  waiting.shift()?.()
  await settled()
  assert.deepEqual(went, ["https://new.test/q/oceans-1?sort=new#talk"])
  assert.equal(waiting.length, 0)
})

test("what somebody was writing counts as half written, until just these words have been sent", () => {
  const kept = new Map<string, string>()
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
      removeItem: (key: string) => void kept.delete(key),
    },
  })
  try {
    const [text, other] = ["  Cats are fine.  ", "Dogs are fine too."]
    assert.equal(hasDraft(), false, "nothing was written")
    keepDraft({ place: "here", text, topicId: "culture" })
    assert.equal(hasDraft(), true, "half written")
    markSent(tidyBody(other))
    assert.equal(hasDraft(), true, "other words were sent")
    markSent(tidyBody(text))
    assert.equal(hasDraft(), false, "these words have been sent, though the tab still keeps them")
    unmarkSent(tidyBody(other))
    assert.equal(hasDraft(), false, "another question came back")
    unmarkSent(tidyBody(text))
    assert.equal(hasDraft(), true, "the question came back to be reworded")
    dropDraft(tidyBody(other))
    assert.equal(hasDraft(), true, "other words were thrown away")
    dropDraft(tidyBody(text))
    assert.equal(hasDraft(), false, "its writer has thrown the words away")
    keepDraft({ place: "here", text: "   ", topicId: "culture" })
    assert.equal(hasDraft(), false, "only blanks")
  } finally {
    Reflect.deleteProperty(globalThis, "sessionStorage")
  }
})

test("a page that leaves signs out under the old address first, and does not wait for it for long", async () => {
  const sent: [string, RequestInit | undefined][] = []
  await signOutHere(async (path, init) => {
    sent.push([String(path), init])
    return new Response("{}")
  })
  assert.equal(sent.length, 1)
  const [path, init] = sent[0]!
  assert.deepEqual([path, init?.method], ["/api/signout", "POST"])
  assert.equal(new Headers(init?.headers).get(PROTOCOL_HEADER), String(PROTOCOL), "the server takes nothing without it")

  // No network, or a server that says nothing: the page goes all the same.
  await signOutHere(() => Promise.reject(new TypeError("offline")))
  const never = (_: unknown, init?: RequestInit) =>
    new Promise<Response>((_done, fail) => init?.signal?.addEventListener("abort", () => fail(new Error("too late"))))
  const began = performance.now()
  await signOutHere(never as typeof fetch, 30)
  assert.ok(performance.now() - began < 2_000)
})

test("whoever was signed in under the old address is told at the new one what has happened", () => {
  const address = "https://new.test/q/oceans-1?sort=new#talk"
  assert.equal(wayOn(address, false), address, "a visitor has nothing to hear")
  assert.equal(wayOn(address, true), "https://new.test/q/oceans-1?sort=new&signin=moved#talk")
  assert.equal(wayOn("https://new.test/?signin=12", true), "https://new.test/?signin=moved", "and nothing else")
})

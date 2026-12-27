import assert from "node:assert/strict"
import { test } from "node:test"
import { tidyBody } from "../shared/ask.ts"
import { HOME_HEADER } from "../shared/protocol.ts"
import { hasDraft, keepDraft } from "../src/lib/asking.ts"
import { createMove } from "../src/lib/moved.ts"

const OLD = { origin: "https://old.test", pathname: "/q/oceans-1", search: "?sort=new", hash: "#talk" }
/** What the server answers, with where the site lives now if it says so. */
const answer = (home?: string) => ({ headers: new Headers(home === undefined ? {} : { [HOME_HEADER]: home }) })

function page(mayGo: () => boolean = () => true) {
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

test("what somebody was writing counts as half written, until they have sent it", () => {
  const kept = new Map<string, string>()
  Object.defineProperty(globalThis, "sessionStorage", {
    configurable: true,
    value: {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => void kept.set(key, value),
    },
  })
  try {
    const nothing = () => false
    assert.equal(hasDraft(nothing), false, "nothing was written")
    keepDraft({ place: "here", text: "  Cats are fine.  ", topicId: "culture" })
    assert.equal(hasDraft(nothing), true, "half written")
    assert.equal(
      hasDraft((body) => body === tidyBody("  Cats are fine.  ")),
      false,
      "it has been sent as a question",
    )
    keepDraft({ place: "here", text: "   ", topicId: "culture" })
    assert.equal(hasDraft(nothing), false, "only blanks")
  } finally {
    Reflect.deleteProperty(globalThis, "sessionStorage")
  }
})

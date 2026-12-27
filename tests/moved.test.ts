import assert from "node:assert/strict"
import { test } from "node:test"
import { HOME_HEADER } from "../shared/protocol.ts"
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

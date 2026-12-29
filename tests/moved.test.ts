import assert from "node:assert/strict"
import { test } from "node:test"
import { tidyBody } from "../shared/ask.ts"
import { HOME_HEADER, PROTOCOL, PROTOCOL_HEADER } from "../shared/protocol.ts"
import { dropDraft, hasDraft, keepDraft, markSent, unmarkSent } from "../src/lib/asking.ts"
import {
  createMove,
  forVisitors,
  hearNoMore,
  leaveFor,
  onceSeen,
  signOutHere,
  stillTheirs,
  wayOn,
} from "../src/lib/moved.ts"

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
  assert.equal(follow.hasSetOut(), false)
})

test("it waits until the server has everything that was said here", () => {
  let saved = false
  const { follow, went, waiting } = page(() => saved)
  follow(answer("https://new.test/"))
  follow(answer("https://new.test/"))
  assert.equal(waiting.length, 1, "it asks itself again, and only once at a time")
  waiting.shift()!()
  assert.deepEqual(went, [], "not yet")
  assert.equal(follow.hasSetOut(), false, "a page that waits is still theirs, and does what any page does")
  saved = true
  waiting.shift()!()
  assert.deepEqual(went, ["https://new.test/q/oceans-1?sort=new#talk"])
  assert.equal(waiting.length, 0)
  assert.equal(follow.hasSetOut(), true, "from here on it is nobody's")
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

test("what the new address has to say waits until somebody looks at the page", () => {
  const page = Object.assign(new EventTarget(), { hidden: true })
  const said: string[] = []
  onceSeen(() => void said.push("it has moved"), page)
  assert.equal(said.join(), "", "in a tab behind another one it would be said to nobody")
  page.dispatchEvent(new Event("visibilitychange"))
  assert.equal(said.join(), "", "and nobody looks yet")
  page.hidden = false
  for (let look = 0; look < 3; look++) page.dispatchEvent(new Event("visibilitychange"))
  assert.equal(said.join(), "it has moved", "once, however often they look")
  onceSeen(() => void said.push("at once"), page)
  assert.equal(said.join(), "it has moved,at once", "a page that somebody is looking at says it right away")
})

test("the page of a question of one's own that still waits leads to the front page of the new address", () => {
  const asked: string[] = []
  const isWaiting = (id: string) => asked.push(id) > 0 && id === "u_mine"
  assert.equal(forVisitors("https://new.test/q/u_mine?sort=new#talk", isWaiting), "https://new.test/")
  // Everybody can see these there, signed in or not, so they stay the page that they were.
  const others = [
    "https://new.test/q/oceans-1?sort=new#talk",
    "https://new.test/q/u_mine/more",
    "https://new.test/t/u_mine",
    "https://new.test/ask?text=/q/u_mine",
    "https://new.test/",
  ]
  for (const address of others) assert.equal(forVisitors(address, isWaiting), address)
  assert.deepEqual(asked, ["u_mine", "oceans-1"], "only the page of a question is asked about, and by its name")
})

test("a page that is leaving hears no more of what somebody taps or types", () => {
  const page = new EventTarget()
  hearNoMore(page)
  const heard: string[] = []
  const done = (kind: string): boolean => {
    page.addEventListener(kind, () => void heard.push(kind))
    const event = new Event(kind, { cancelable: true })
    page.dispatchEvent(event)
    return event.defaultPrevented
  }
  // A tap must not do by itself what the page no longer does: follow a link, send a form, or put a letter in a field.
  for (const kind of ["pointerdown", "pointerup", "mousedown", "mouseup", "touchend", "click", "submit", "beforeinput"])
    assert.equal(done(kind), true, kind)
  // The keys that belong to the browser, like the one that closes the tab, are not the page's to take. Nor is a
  // finger that comes down, which may be about to scroll: no click comes of it once its going has been prevented.
  for (const kind of ["keydown", "keyup", "touchstart"]) assert.equal(done(kind), false, kind)
  assert.deepEqual(heard, [], "the rest of the page heard none of it")
  // Looking around is not saying anything.
  for (const kind of ["touchmove", "wheel", "scroll"]) assert.equal(done(kind), false, kind)
  assert.deepEqual(heard, ["touchmove", "wheel", "scroll"])

  // A finger that has scrolled the page goes as it likes: browsers complain about whoever tries to prevent that.
  const tried: string[] = []
  page.dispatchEvent(Object.assign(new Event("touchend"), { preventDefault: () => void tried.push("to prevent it") }))
  assert.deepEqual(tried, [])
})

test("it hears a tap before anything further down on the page does", () => {
  const listens = new Map<string, boolean | AddEventListenerOptions | undefined>()
  hearNoMore({ addEventListener: (kind, _, options) => void listens.set(kind, options) })
  const kinds = "keydown keyup beforeinput pointerdown pointerup mousedown mouseup touchstart touchend click submit"
  assert.deepEqual([...listens.keys()].sort(), kinds.split(" ").sort())
  // Whatever listens further down hears it later than the window does on the way in.
  for (const kind of kinds.split(" ")) assert.deepEqual(listens.get(kind), { capture: true }, kind)
})

test("whoever was writing has the cursor taken out of the field, and a phone puts its keys away", () => {
  const letGo: string[] = []
  const field = { blur: () => void letGo.push("the field") }
  hearNoMore({ addEventListener: () => {}, document: { activeElement: field } })
  assert.deepEqual(letGo, ["the field"])
  // Nothing has it, or something that cannot let go of it.
  for (const activeElement of [null, {}]) hearNoMore({ addEventListener: () => {}, document: { activeElement } })
})

test("a page signs out only the one it belongs to, and only while this browser is still theirs", () => {
  const [ann, bob] = ["did:plc:ann#1", "did:plc:bob#2"]
  assert.equal(stillTheirs(ann, ann), true)
  assert.equal(stillTheirs(ann, null), false, "they have signed out on another tab")
  assert.equal(stillTheirs(ann, bob), false, "somebody else has signed in on another tab")
  assert.equal(stillTheirs(null, ann), false, "it is nobody's page, and somebody has signed in on another tab")
  assert.equal(stillTheirs(null, null), false, "nobody is signed in")
})

/** What a made-up browser keeps of the app: nothing, some of it, or it never says. */
type Copy = { workers: string[]; caches: string[] } | "never says"

/**
 * A browser that is made up, for a page that leaves. `done` is what happens in it, in order, and `page` hears what
 * somebody does there. What was there before in its place is put back by `close`.
 */
function browser(copy: Copy = { workers: [], caches: [] }, duringSignOut: () => void = () => {}) {
  const [done, page] = [[] as string[], new EventTarget()]
  const never = new Promise<never>(() => {})
  /** Whether somebody is looking at the page, and where the cursor is: nowhere. */
  const sight = { hidden: false, activeElement: null, addEventListener: page.addEventListener.bind(page) }
  const made = {
    document: sight,
    addEventListener(...[kind, listener, options]: Parameters<EventTarget["addEventListener"]>) {
      if (kind === "click") done.push("hears no more")
      page.addEventListener(kind, listener, options)
    },
    fetch: async (path: string) => {
      done.push(`says ${path}`)
      duringSignOut()
      return new Response("{}")
    },
    navigator: {
      serviceWorker: {
        getRegistrations() {
          done.push("asks for its copy")
          if (copy === "never says") return never
          return copy.workers.map((name) => ({ unregister: async () => done.push(`lets go of ${name}`) }))
        },
      },
    },
    caches: {
      keys: async () => (copy === "never says" ? never : copy.caches),
      delete: async (name: string) => done.push(`lets go of ${name}`),
    },
    location: { replace: (address: string) => void done.push(`goes to ${address}`) },
  }
  const real = Object.keys(made).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const)
  for (const [name, value] of Object.entries(made))
    Object.defineProperty(globalThis, name, { configurable: true, value })
  const close = (): void => {
    for (const [name, was] of real) {
      if (was) Object.defineProperty(globalThis, name, was)
      else Reflect.deleteProperty(globalThis, name)
    }
  }
  return { done, page, sight, close }
}
const NEW = "https://new.test/q/oceans-1"

test("a page that leaves stops hearing first, and goes even if the browser holds on to its copy", async () => {
  const { done, close } = browser("never says")
  await leaveFor(NEW, { signOut: true, patienceMs: 20 }).finally(close)
  // Deaf first: once the server has signed them out, a tap that the page still took would count for nothing.
  assert.deepEqual(done, ["hears no more", "says /api/signout", "asks for its copy", `goes to ${NEW}`])
})

test("before it goes it lets go of the copy of the app, which would open the old address again", async () => {
  const { done, close } = browser({ workers: ["the worker"], caches: ["cohere-1", "cohere-2"] })
  await leaveFor(NEW, { signOut: true }).finally(close)
  const kept = ["asks for its copy", "lets go of the worker", "lets go of cohere-1", "lets go of cohere-2"]
  assert.deepEqual(done, ["hears no more", "says /api/signout", ...kept, `goes to ${NEW}`])
})

test("a page that is not to sign anybody out leaves without a word to the server", async () => {
  const { done, close } = browser()
  await leaveFor(NEW, { signOut: false }).finally(close)
  assert.deepEqual(done, ["hears no more", "asks for its copy", `goes to ${NEW}`])
})

/** How often the page of a made-up browser has set out by now. */
const wentOf = (done: string[]): number => done.filter((each) => each === `goes to ${NEW}`).length
/** Long enough for a page to count as one that did not get away, where that takes 30 milliseconds. */
const stranded = (): Promise<void> => new Promise((later) => setTimeout(later, 60))

test("a page that is still there long after it has set out goes once more when somebody wants something", async () => {
  // Somebody taps while the page is on its way out, and it does not set out before it is done here.
  const { done, page: window, close } = browser(undefined, () => does("pointerup"))
  const does = (kind: string) => window.dispatchEvent(new Event(kind, { cancelable: true }))
  try {
    await leaveFor(NEW, { signOut: true, strandedMs: 30 })
    assert.deepEqual(done.slice(-2), ["asks for its copy", `goes to ${NEW}`])
    // The way was cut off, as with the browser's button that stops a page from loading.
    await stranded()
    does("pointerup")
    assert.equal(wentOf(done), 2)
    // A mouse makes a click of the same press in the same instant. That is not a second wish.
    does("click")
    assert.equal(wentOf(done), 2)
    // Whoever goes by keys, or lets a screen reader press for them, makes no tap at all.
    for (const [kind, times] of [
      ["keydown", 3],
      ["click", 4],
    ] as const) {
      await stranded()
      does(kind)
      assert.equal(wentOf(done), times, kind)
    }
    // Looking around does not send it anywhere, nor does a key that comes up again.
    await stranded()
    for (const kind of ["touchmove", "scroll", "pointercancel", "keyup", "touchstart"]) does(kind)
    assert.equal(wentOf(done), 4)
  } finally {
    close()
  }
})

test("it sets out once more when somebody comes back to a tab that it never got away from", async () => {
  const { done, page, sight, close } = browser()
  const looks = (away: boolean): void => {
    sight.hidden = away
    page.dispatchEvent(new Event("visibilitychange"))
  }
  try {
    await leaveFor(NEW, { signOut: false, strandedMs: 30 })
    // A look right after it has set out changes nothing: its way may take a while.
    for (const away of [true, false]) looks(away)
    assert.equal(wentOf(done), 1)
    await stranded()
    looks(true)
    assert.equal(wentOf(done), 1, "nobody is there to be taken along")
    looks(false)
    assert.equal(wentOf(done), 2)
  } finally {
    close()
  }
})

test("a tap on a page that has only just set out does not send it again: its way may take a while", async () => {
  const { done, page, close } = browser()
  try {
    await leaveFor(NEW, { signOut: false })
    page.dispatchEvent(new Event("pointerup", { cancelable: true }))
    assert.equal(wentOf(done), 1)
  } finally {
    close()
  }
})

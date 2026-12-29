import { HOME_HEADER, PROTOCOL, PROTOCOL_HEADER, type SignInProblem } from "../../shared/protocol.ts"

export interface MoveOptions {
  /** Where this page is. */
  here: () => Pick<Location, "origin" | "pathname" | "search" | "hash">
  /**
   * Whether this is a moment to leave: the server has what was said here, and nobody is in the middle of something.
   * Finding that out can take a look into what the browser keeps. If the look fails, nothing is known, and it stays.
   */
  mayGo: () => boolean | Promise<boolean>
  /** Leaves for an address. */
  go: (address: string) => void
  /** Asks again a little later. */
  later?: (again: () => void) => void
}

export interface Move {
  /** Every answer of the server is shown to this. */
  (answer: Pick<Response, "headers">): void
  /** Whether the page has set out for the other address. From then on it is nobody's, and has nothing left to do. */
  hasSetOut: () => boolean
}

/**
 * The site can move to another address. The old one still answers, and says with every answer where the site lives
 * now. A page that is open there, or that comes from the copy this browser kept of the app, goes along as soon as it
 * may. What the browser has kept stays behind with the old address, so the server has to have all of it first.
 *
 * Returns what every answer of the server is shown to.
 */
export function createMove({ here, mayGo, go, later = (again) => void setTimeout(again, 1_000) }: MoveOptions): Move {
  let leaving = false
  let hasSetOut = false
  const hear = (answer: Pick<Response, "headers">): void => {
    const home = originOf(answer.headers.get(HOME_HEADER))
    if (leaving || !home || home === here().origin) return
    leaving = true
    const decide = (may: boolean): void => {
      if (may) {
        const { pathname, search, hash } = here()
        hasSetOut = true
        go(home + pathname + search + hash)
      } else later(leave)
    }
    const leave = (): void => {
      const may = mayGo()
      if (typeof may === "boolean") decide(may)
      else may.then(decide, () => decide(false))
    }
    leave()
  }
  return Object.assign(hear, { hasSetOut: () => hasSetOut })
}

/** The address of a site, and nothing else that could be written there. Old phones have no `URL.canParse`. */
function originOf(said: string | null): string | null {
  try {
    const { protocol, origin } = new URL(said ?? "")
    return protocol === "https:" || protocol === "http:" ? origin : null
  } catch {
    return null
  }
}

/**
 * The address to leave for. Whoever is signed in here is not over there, because a browser keeps that for each
 * address apart. So the address says what has happened, and the page there tells them (see SignInProblem).
 */
export function wayOn(address: string, signedIn: boolean): string {
  if (!signedIn) return address
  const url = new URL(address)
  url.searchParams.set("signin", "moved" satisfies SignInProblem)
  return url.href
}

/**
 * A question of one's own that waits for review is there for nobody else, and at the new address they are nobody
 * until they have signed in. So from its page the way leads to the front page, and not to one that says it is gone.
 */
export function forVisitors(address: string, isWaiting: (id: string) => boolean): string {
  const url = new URL(address)
  const [, id] = /^\/q\/([^/]+)$/.exec(url.pathname) ?? []
  return id !== undefined && isWaiting(id) ? `${url.origin}/` : address
}

/** What somebody does on a page with a finger, a mouse or a key. */
const INPUT = [
  "keydown",
  "keyup",
  "beforeinput",
  "pointerdown",
  "pointerup",
  "mousedown",
  "mouseup",
  "touchstart",
  "touchend",
  "click",
  "submit",
]

/**
 * What somebody does when they want something of the page: a tap ends, a mouse clicks, a key goes down. Whoever goes
 * by keys, or lets a screen reader press for them, makes a click or a key of it and no tap.
 */
const WISHES = ["pointerup", "click", "keydown"]

/** A page, as far as it takes one to stop hearing: it listens, and it may know where the cursor is. */
interface Hearing extends Pick<EventTarget, "addEventListener"> {
  document?: { activeElement: unknown }
}

/**
 * From now on the page hears nothing that is tapped or typed. The server has everything, and in a moment nobody is
 * signed in here: one more answer would look as if it counted, and be lost. Looking around says nothing, so a finger
 * still scrolls the page. `wished` hears of every tap, click and key that came to nothing.
 */
export function hearNoMore(page: Hearing = globalThis, wished?: () => void): void {
  const unheard = (event: Event): void => {
    event.stopImmediatePropagation()
    // A finger that comes down may be about to scroll, and the browser's own keys, like the one that closes the tab,
    // stay as they are. A tap comes to nothing all the same: no browser makes a click of one whose end is prevented.
    const isBrowsers = event.type === "touchstart" || event.type.startsWith("key")
    if (!isBrowsers && event.cancelable) event.preventDefault()
    if (WISHES.includes(event.type)) wished?.()
  }
  // On the way in, so that nothing further down on the page hears it first.
  for (const kind of INPUT) page.addEventListener(kind, unheard, { capture: true })
  // Whoever has the cursor in a text field would go on writing into it, and a phone would leave its keys up for that.
  const field = page.document?.activeElement as Partial<HTMLElement> | null | undefined
  field?.blur?.()
}

/** A page, as far as it takes one to know whether somebody is looking at it. */
interface Looked extends Pick<EventTarget, "addEventListener" | "removeEventListener"> {
  hidden: boolean
}

/**
 * Does something as soon as somebody is looking at the page, which is at once if they are. A page that moved on
 * while nobody looked opens in a tab behind another one, and what it has to say would be gone before they come back.
 */
export function onceSeen(run: () => void, page: Looked = document): void {
  if (!page.hidden) {
    run()
    return
  }
  const look = (): void => {
    if (page.hidden) return
    page.removeEventListener("visibilitychange", look)
    run()
  }
  page.addEventListener("visibilitychange", look)
}

/**
 * Whether this browser is still signed in as the one that the page belongs to. Only then is it for the page to sign
 * them out. A page that belongs to nobody has nobody to sign out, and whoever has signed in on another tab since may
 * be waiting there for what they tapped to land. That tab signs them out when it goes.
 */
export const stillTheirs = (page: string | null, browser: string | null): boolean => page !== null && page === browser

/**
 * Whoever is signed in under the old address is signed out there: nothing is left to do there, and the next one at
 * this browser who follows an old link should not be them. If the server does not hear it, the page that the old
 * address opens next time says it again when it leaves.
 */
export async function signOutHere(send: typeof fetch = fetch, patienceMs = 3_000): Promise<void> {
  const patience = new AbortController()
  const over = setTimeout(() => patience.abort(), patienceMs)
  const headers = { [PROTOCOL_HEADER]: String(PROTOCOL) }
  await send("/api/signout", { method: "POST", headers, keepalive: true, signal: patience.signal }).catch(() => {})
  clearTimeout(over)
}

/** Lets go of the copy of the app in this browser, which would open the old address again. */
async function forgetCopy(): Promise<void> {
  const registrations = (await navigator.serviceWorker?.getRegistrations()) ?? []
  await Promise.all(registrations.map((registration) => registration.unregister()))
  for (const name of await caches.keys()) await caches.delete(name)
}

interface Leaving {
  /** Whether it is for this page to sign out whoever is signed in here (see stillTheirs). */
  signOut: boolean
  /** How long the browser has to let go of its copy of the app, in milliseconds. */
  patienceMs?: number
  /** A page that is still there this long after it has set out did not get away, in milliseconds. */
  strandedMs?: number
}

/** Signs out under the old address if that is for this page to do, lets go of the copy of the app, and goes. */
export async function leaveFor(
  address: string,
  { signOut, patienceMs = 2_000, strandedMs = 5_000 }: Leaving,
): Promise<void> {
  // When it set out, by the clock of the page. Until then that is far away.
  let setOut = Number.POSITIVE_INFINITY
  const go = (): void => {
    setOut = performance.now()
    location.replace(address)
  }
  // A page that hears nothing must not stay. So from here on it goes, whatever else happens. If it is still there
  // long after it has set out, something has cut its way off, like the browser's button that stops a page from
  // loading. Then it sets out once more when somebody wants something of it, or comes back to look at it.
  const again = (): void => void (performance.now() - setOut > strandedMs && go())
  hearNoMore(globalThis, again)
  const { document: page }: { document?: Looked } = globalThis
  page?.addEventListener("visibilitychange", () => page.hidden || again())
  if (signOut) await signOutHere()
  // If the copy cannot be let go of, or not soon, it stays for now. The page that it opens hears the same and gets
  // here again.
  await Promise.race([forgetCopy().catch(() => {}), new Promise((done) => setTimeout(done, patienceMs))])
  go()
}

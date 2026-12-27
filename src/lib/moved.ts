import { HOME_HEADER } from "../../shared/protocol.ts"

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

/**
 * The site can move to another address. The old one still answers, and says with every answer where the site lives
 * now. A page that is open there, or that comes from the copy this browser kept of the app, goes along as soon as it
 * may. What the browser has kept stays behind with the old address, so the server has to have all of it first.
 *
 * Returns what every answer of the server is shown to.
 */
export function createMove({ here, mayGo, go, later = (again) => void setTimeout(again, 1_000) }: MoveOptions) {
  let leaving = false
  return (answer: Pick<Response, "headers">): void => {
    const home = originOf(answer.headers.get(HOME_HEADER))
    if (leaving || !home || home === here().origin) return
    leaving = true
    const decide = (may: boolean): void => {
      if (may) {
        const { pathname, search, hash } = here()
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

/** Lets go of the copy of the app in this browser, which would open the old address again, and goes. */
export async function leaveFor(address: string): Promise<void> {
  try {
    const registrations = (await navigator.serviceWorker?.getRegistrations()) ?? []
    await Promise.all(registrations.map((registration) => registration.unregister()))
    for (const name of await caches.keys()) await caches.delete(name)
  } catch {
    // Then the copy stays for now. The page that it opens hears the same and gets here again.
  }
  location.replace(address)
}

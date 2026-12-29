import type { PostingNews } from "../../shared/talk.ts"
import { Signal } from "./signal.ts"
import type { Place } from "./talking.ts"

/** Whether somebody is being asked right now if Cohere may post for them, and where they were writing when it came up. */
export const allowing = new Signal<Place | null>(null)

const ALL: readonly string[] = ["ready", "cancelled", "other-account", "failed"] satisfies PostingNews[]

/**
 * What became of the question at Bluesky. The way back says so in the address. This takes it out, the way `readProblem`
 * does for signing in, and returns the rest of the address with it. It is null if there was nothing to take out.
 */
export function readNews(address: string): { address: string; news: PostingNews | null } | null {
  const [start, query] = address.split("?")
  // An address that begins with two slashes leads to another site, and the browser would refuse to go there.
  const path = start!.replace(/^\/+/, "/")
  const params = new URLSearchParams(query)
  const news = params.get("posting")
  if (news === null) return null
  params.delete("posting")
  const rest = String(params)
  return { address: rest ? `${path}?${rest}` : path, news: ALL.includes(news) ? (news as PostingNews) : null }
}

const AWAY = "cohere:saying"
const HOUR = 60 * 60_000
type Kept = Pick<Storage, "getItem" | "setItem" | "removeItem">
/** A browser can refuse to keep anything, and says so the moment it is asked where. */
const inTab = (): Kept => sessionStorage

/** Makes a note of where somebody was writing when this tab went off to Bluesky for their yes. There is only ever one. */
export function keepPlace(place: Place, kept = inTab): void {
  try {
    kept().setItem(AWAY, JSON.stringify({ ...place, at: Date.now() }))
  } catch {
    // Then they find their text where they left it, without being led there.
  }
}

/** Where that was, but only once, and not if it was long ago. */
export function takePlace(kept = inTab): Place | null {
  try {
    const { question, parent = null, at } = JSON.parse(kept().getItem(AWAY) ?? "null") ?? {}
    kept().removeItem(AWAY)
    const isPlace = typeof question === "string" && (parent === null || typeof parent === "string")
    return isPlace && typeof at === "number" && Date.now() - at < HOUR ? { question, parent } : null
  } catch {
    return null
  }
}

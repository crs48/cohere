import { isCalm } from "./motion"

/** What is above a part of a page has so much time to get there, in milliseconds. */
const PATIENCE_MS = 5_000
/** With any of these, somebody goes elsewhere. */
const MOVES = ["wheel", "touchstart", "pointerdown", "keydown"]

let stop: (() => void) | null = null
export const letGo = (): void => stop?.()
/** Whether a part of the page is being held in its place right now. Then nobody has gone elsewhere since they came. */
export const isHolding = (): boolean => stop !== null

/**
 * An address can lead to one part of a page, such as its background. What is above that may still be on its way, and would
 * push it down. So it is held in its place until then, or until somebody goes elsewhere.
 */
export function holdOn(part: string): void {
  letGo()
  const show = () => document.getElementById(part)?.scrollIntoView()
  show()
  const sizes = new ResizeObserver(show)
  sizes.observe(document.querySelector("main")!)
  const timer = setTimeout(letGo, PATIENCE_MS)
  const how = { passive: true, capture: true }
  for (const move of MOVES) addEventListener(move, letGo, how)
  stop = () => {
    stop = null
    clearTimeout(timer)
    sizes.disconnect()
    for (const move of MOVES) removeEventListener(move, letGo, how)
  }
}

/** Shows another part of this page, and from there it goes on for the keys as well. Returns whether there is one. */
export function goTo(part: string): boolean {
  const place = document.getElementById(part)
  place?.focus({ preventScroll: true })
  place?.scrollIntoView({ behavior: isCalm() ? "auto" : "smooth" })
  return place !== null
}

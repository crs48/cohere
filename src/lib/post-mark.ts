import type { FocusEvent } from "react"
import { isCalm, play } from "./motion"

/** How far the mark reaches beyond the post that it is on, in pixels, as in the style sheet. */
const BEYOND = 8

const markOf = (target: EventTarget | null): HTMLElement | null =>
  (target as Element | null)?.closest?.(".post")?.querySelector<HTMLElement>(":scope > .post-mark") ?? null

/**
 * The post you are on has a mark behind it. When you go on by keys, the mark goes along to the next one, and takes
 * its size on the way, so that the eye follows it also where that one is a few steps further in or out.
 */
export function followFocus({ target, relatedTarget }: FocusEvent): void {
  if (isCalm() || !(target as Element).matches(".post:focus-visible")) return
  const [before, mark] = [markOf(relatedTarget), markOf(target)]
  if (!before || !mark || before === mark) return
  const [from, to] = [before.getBoundingClientRect(), mark.getBoundingClientRect()]
  const ways = [from.top - to.top, to.right - from.right, to.bottom - from.bottom, from.left - to.left]
  play(mark, { inset: (left) => ways.map((way) => `${way * left - BEYOND}px`).join(" ") }, "swift")
}

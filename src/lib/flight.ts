import { isCalm, play, still } from "./motion"
import { depthOf } from "./parts"

/** Where the first letter stands in a field, on the screen. */
export interface Spot {
  left: number
  top: number
}

export function spotIn(field: HTMLTextAreaElement): Spot {
  const { left, top } = field.getBoundingClientRect()
  const { paddingLeft, paddingTop } = getComputedStyle(field)
  return { left: left + Number.parseFloat(paddingLeft), top: top + Number.parseFloat(paddingTop) - field.scrollTop }
}

/**
 * Scrolls as far as it takes to have all of a post in view once everything has come to rest. The browser would go by
 * where the post is right now, but the ones around it are still making room, and take it along.
 */
export function showWhereItLands(post: HTMLElement): void {
  const { scrollMarginTop, scrollMarginBottom } = getComputedStyle(post)
  const top = depthOf(post) - scrollY - Number.parseFloat(scrollMarginTop)
  const bottom = depthOf(post) - scrollY + post.offsetHeight + Number.parseFloat(scrollMarginBottom) - innerHeight
  const by = top < 0 ? top : Math.min(Math.max(0, bottom), top)
  if (by !== 0) scrollBy({ top: by, behavior: isCalm() ? "auto" : "smooth" })
}

/**
 * What somebody has just sent leaves the field where they wrote it and goes to its place among the others, and who said
 * it comes up around it on the way. So nobody has to look for what they said. It has a ground of its own until it is
 * there, because it goes over what others have said.
 */
export function land(post: HTMLElement, from: Spot): void {
  if (isCalm()) return
  // It would come up like something new from somebody else.
  const row = post.closest<HTMLElement>("li")
  if (row) still(row)
  post.dataset.fresh = ""
  setTimeout(() => delete post.dataset.fresh, 2_000)
  const words = post.querySelector<HTMLElement>(".post-words")
  if (!words) return
  const { left, top } = words.getBoundingClientRect()
  const [x, y] = [from.left - left, from.top - top]
  play(post, { transform: (left) => `translate(${x * left}px, ${y * left}px)` }, "glide")
  for (const part of post.querySelectorAll<HTMLElement>(".post-face, .post-head, .post-foot"))
    play(part, { opacity: (left) => 1 - left }, "glide")
}

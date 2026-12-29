import { isCalm, play, still } from "./motion"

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

import { postOn } from "./bluesky"
import { used } from "./cursor"
import { isCalm } from "./motion"

/**
 * Going through a conversation by keys: from post to post, however far in each of them is, and from there to an answer.
 * The post you are on is the one that has the focus, so there is nothing else to keep track of.
 */

/** Everything that the keys stop at: each post, and the button that brings the rest of a thread. */
const STOPS = "#talk .threads :is(.post, .thread-more)"
const STEPS: Record<string, 1 | -1> = { j: 1, arrowdown: 1, k: -1, arrowup: -1 }

function stopAt(stop: HTMLElement, hurried = false): true {
  used("keys")
  stop.focus({ preventScroll: true })
  stop.scrollIntoView({ block: "nearest", behavior: hurried || isCalm() ? "instant" : "smooth" })
  return true
}

/** From the field for a new post on to what others have said. Returns whether anybody has. */
export function goToPosts(): boolean {
  const first = document.querySelector<HTMLElement>(STOPS)
  return first !== null && stopAt(first)
}

const isInView = (stop: HTMLElement): boolean => {
  const { top, bottom } = stop.getBoundingClientRect()
  return top >= 48 && bottom <= innerHeight
}

/**
 * What a key does while the focus is somewhere in the conversation. Returns whether it did something, or null if it
 * means the same there as everywhere else.
 */
export function pressInTalk(key: string, { target, repeat }: KeyboardEvent): boolean | null {
  const at = target as HTMLElement
  if (!at.closest("#talk")) return null
  const here = at.closest<HTMLElement>(STOPS)
  if (key in STEPS) return walk(STEPS[key]!, here, repeat)
  if (!here || repeat) return null
  const { post } = here.dataset
  switch (key) {
    case "escape": {
      // One step back is the question that all of this is about, and the next one is the list.
      const title = document.querySelector<HTMLElement>("#question h1")
      used("keys")
      title?.focus({ preventScroll: true })
      scrollTo({ top: 0, behavior: isCalm() ? "instant" : "smooth" })
      return title !== null
    }
    case "enter":
      // On a link or a button it does what it always does.
      return at === here && post ? answerTo(here) : false
    case "r":
      return post ? answerTo(here) : null
    case "o":
      if (post) window.open(postOn(post), "_blank", "noopener,noreferrer")
      return post !== undefined
    default:
      return null
  }
}

function walk(by: 1 | -1, here: HTMLElement | null, hurried: boolean): boolean | null {
  const stops = [...document.querySelectorAll<HTMLElement>(STOPS)]
  // Whoever is not on one yet begins with what there is to see.
  const next = here ? stops[stops.indexOf(here) + by] : by > 0 ? (stops.find(isInView) ?? stops[0]) : undefined
  if (next) return stopAt(next, hurried)
  // After the last one come the other questions. Whoever holds the key down stops before that.
  if (by > 0) return hurried ? true : null
  const begin = document.querySelector<HTMLElement>("#talk .talk-begin")
  if (!hurried && begin) {
    stopAt(begin)
    begin.closest(".saying")?.scrollIntoView({ block: "nearest", behavior: isCalm() ? "instant" : "smooth" })
  }
  return true
}

/** Opens the field for an answer to a post, or goes on in it if it is open. */
function answerTo(post: HTMLElement): true {
  used("keys")
  const field = post.parentElement?.querySelector<HTMLElement>(":scope > .replying textarea")
  // Where nobody can write from here, it is a link to where they can.
  if (field) field.focus()
  else post.querySelector<HTMLElement>(".post-reply")?.click()
  return true
}

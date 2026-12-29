import { goTo } from "./part"
import { navigate } from "./router"

/** Where somebody writes: about a question, or to a post that they answer there. */
export interface Place {
  question: string
  /** Where the post is that they answer, or null if it is about the question itself. */
  parent: string | null
}

/** Where somebody wants to say something. Once the way to do that is on the page, it takes the focus. */
let wanted: Place | null = null

/** Whether they want to talk about this question. It is asked once, and what else was wanted about a question goes. */
export function takeWanted(question: string): boolean {
  // Somebody who wants to answer a post is waiting for that post, and not for this.
  if (wanted?.parent) return false
  const isWanted = wanted?.question === question
  wanted = null
  return isWanted
}

/** The post that they want to answer there, if any. It stays wanted until somebody takes it. */
export const wantedReply = (question: string): string | null =>
  (wanted?.question === question ? wanted.parent : null) ?? null
export function takeWantedReply(): void {
  if (wanted?.parent) wanted = null
}

/** Leads to what people say about a question, and to where one can join in. */
export function talkAbout(question: string): void {
  if (location.pathname !== `/q/${question}`) {
    wanted = { question, parent: null }
    navigate(`/q/${question}#talk`)
    return
  }
  goTo("talk")
  document.querySelector<HTMLElement>("#talk .talk-begin")?.focus({ preventScroll: true })
}

/**
 * Somebody is back on a page that they left in the middle of writing, to sign in or to say yes at Bluesky. The page
 * is new, so it shows them the place again, and the field takes the focus once it is there.
 */
export function backTo(place: Place): void {
  wanted = place
  const isThere = location.pathname === `/q/${place.question}`
  // From a list they go to the question's own page, since the list may not show it any more. The way back leads there.
  if (isThere) navigate(`${location.pathname}${location.search}#talk`, { replace: true })
  else navigate(`/q/${place.question}#talk`)
}

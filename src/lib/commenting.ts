import { type CommentProblem, type CommentRequest, MAX_COMMENT, newCommentId } from "../../shared/comments.ts"
import { goTo } from "./part"
import { navigate } from "./router"

export function explain(problem: CommentProblem | "offline"): string {
  switch (problem) {
    case "empty":
      return "There is nothing in it yet."
    case "long":
      return `A comment can have at most ${MAX_COMMENT} characters.`
    case "limit":
      return "That’s a lot of comments for now. Try again later."
    case "gone":
      return "This question isn’t there any more."
    case "offline":
      return "That didn’t go out. Check your connection and try again."
  }
}

/** What somebody is writing about a question. */
export interface Draft {
  text: string
  /** It has gone out like this, and nobody knows whether it got there. If it goes out again, it has to be the same one. */
  sent?: CommentRequest | undefined
}

/** Whoever else uses this tab later on does not get to see it, so it has the name of its writer on it. */
const DRAFT = "cohere:comment"
const placeOf = (who: string, question: string): string => `${DRAFT} ${who} ${question}`

/** They may have looked at something else in the meantime, or the browser has loaded the page once more. */
export function savedDraft(who: string, question: string): Draft {
  try {
    return JSON.parse(sessionStorage.getItem(placeOf(who, question)) ?? "null") ?? { text: "" }
  } catch {
    return { text: "" }
  }
}

export function keepDraft(who: string, question: string, draft: Draft): void {
  try {
    if (draft.text) sessionStorage.setItem(placeOf(who, question), JSON.stringify(draft))
    else sessionStorage.removeItem(placeOf(who, question))
  } catch {
    // Then it lasts for as long as they stay on the page.
  }
}

/** With everything else about whoever wrote them. */
export function forgetDrafts(): void {
  try {
    for (const name of Object.keys(sessionStorage)) if (name.startsWith(DRAFT)) sessionStorage.removeItem(name)
  } catch {
    // There are none.
  }
}

/** What goes out for a draft. */
export const requestFor = ({ sent }: Draft, body: string): CommentRequest =>
  sent?.body === body ? sent : { id: newCommentId(), body }

/** Which question somebody wants to say something about. Once its field is there, it takes the focus. */
let wanted: string | null = null
export function takeWanted(question: string): boolean {
  const isWanted = wanted === question
  wanted = null
  return isWanted
}

/** Leads to the field where a comment on a question is written. */
export function writeAbout(question: string): void {
  if (location.pathname !== `/q/${question}`) {
    wanted = question
    navigate(`/q/${question}#comments`)
    return
  }
  goTo("comments")
  document.querySelector<HTMLElement>("#comments textarea")?.focus({ preventScroll: true })
}

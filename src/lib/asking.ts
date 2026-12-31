import { ASKED, MAX_BODY, tidyBody } from "../../shared/ask.ts"
import type { AskProblem } from "../../shared/protocol.ts"
import type { Accepted } from "../sync/store.ts"

/** The writer proposes a statement. The review editor still works with questions. */
export function explainProposal(problem: AskProblem | undefined): string {
  switch (problem) {
    case "public":
      return "New proposals need a public Bluesky post. Your draft hasn’t been posted."
    case "short":
      return "Add a few more words to your statement."
    case "long":
      return `Keep your statement to ${MAX_BODY} characters or fewer.`
    case "link":
      return "Leave links out of your statement."
    case "duplicate":
      return "This statement is already here."
    case "limit":
      return "That’s a lot of proposals for now. Try again later."
    default:
      return explain(problem)
  }
}

export function explain(problem: AskProblem | undefined): string {
  switch (problem) {
    case "short":
      return "A question needs a few more words."
    case "long":
      return `A question can have at most ${MAX_BODY} characters.`
    case "link":
      return "That looks like a link, and questions can’t contain any."
    case "duplicate":
      return "Somebody has already asked that."
    case "limit":
      return "That’s a lot of new questions for now. Try again later."
    case "topic":
      return "That topic isn’t there any more. Pick another one."
    case "declined":
      return "Your question wasn’t approved."
    default:
      return "This question has been taken down."
  }
}

/**
 * For somebody whose questions had to wait, and are there for everybody now. `answered` is about the first of
 * them: what they said about their own words does not count for others.
 */
export function welcome(accepted: Accepted[], answered: boolean): string {
  const joined = accepted.filter(({ mine, now }) => mine.id !== now.id).length
  if (accepted.length > 1) {
    const live = `${accepted.length} of your questions are live now`
    return joined > 0 ? `${live}, ${joined} of them joined with one that was already here.` : `${live}.`
  }
  if (joined) {
    const text = "We had a question like yours already, so we joined the two."
    return answered ? text : `${text} What do you say to that one?`
  }
  if (accepted.every(({ mine, now }) => mine.body === now.body)) return "Your question is live now."
  const text = "Your question is live now. We changed the words a little."
  return answered ? text : `${text} What do you say to it now?`
}

/** Where the "ask" page starts out with something already filled in. */
export function askPath(draft: { text?: string; topic?: string | null } = {}): string {
  const query = new URLSearchParams()
  if (draft.text) query.set("text", draft.text)
  if (draft.topic) query.set("topic", draft.topic)
  return draft.text || draft.topic ? `/ask?${query}` : "/ask"
}

/** What somebody was writing, and the place in the browser's history where they wrote it. */
export interface Draft {
  place: string
  text: string
  topicId: string
}
const DRAFT = "cohere:draft"

/** Hold on to a draft while its writer looks at another question, or the browser reloads the page. */
export function keepDraft(draft: Draft): void {
  try {
    sessionStorage.setItem(DRAFT, JSON.stringify(draft))
  } catch {
    // Then it lasts for as long as they stay on the page.
  }
}

export function savedDraft(place: string): Draft | null {
  const draft = readDraft()
  return draft?.place === place ? draft : null
}

function readDraft(): Draft | null {
  try {
    return JSON.parse(sessionStorage.getItem(DRAFT) ?? "null")
  } catch {
    return null
  }
}

const SENT = "cohere:sent"

/** These words have been sent as a question. What is still kept of them is no draft any more. */
export function markSent(body: string): void {
  try {
    sessionStorage.setItem(SENT, body)
  } catch {
    // Then they count as half written for as long as the tab is open.
  }
}

/** A question has come back to its writer, so its words are theirs to work on again. */
export function unmarkSent(body: string): void {
  try {
    if (sessionStorage.getItem(SENT) === body) sessionStorage.removeItem(SENT)
  } catch {
    // Then nothing was marked either.
  }
}

/** Somebody has thrown these words away. What the tab still keeps of them is no draft any more. */
export function dropDraft(body: string): void {
  if (tidyBody(readDraft()?.text ?? "") !== body) return
  try {
    sessionStorage.removeItem(DRAFT)
  } catch {
    // Then they count as half written for as long as the tab is open.
  }
}

/** Whether something that somebody was writing is still kept here, and has not been sent just as it is. */
export function hasDraft(): boolean {
  const text = readDraft()?.text ?? ""
  if (text.trim() === "") return false
  try {
    return sessionStorage.getItem(SENT) !== tidyBody(text)
  } catch {
    return true
  }
}

/** Whoever leaves for Bluesky comes back to the same address, but not to the same place in the history. */
export function moveDraft(place: string): void {
  const draft = readDraft()
  if (draft) keepDraft({ ...draft, place })
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789"
export function newQuestionId(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(20))
  return `${ASKED}${Array.from(bytes, (byte) => LETTERS[byte % LETTERS.length]).join("")}`
}

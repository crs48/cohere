import type { AskProblem, Priority, Question } from "./protocol.ts"
import type { Post } from "./talk.ts"

/**
 * What the owners' page and the server say to each other. Nobody else ever sees any of it.
 *
 *   GET  /api/review         the questions that wait, the oldest first, and the posts that were reported
 *   POST /api/review/:id     what is to become of one of these questions
 *   POST /api/review/:id/priority   where a published question belongs in the feed
 *   POST /api/review/posts   what is to become of one of these posts
 */

/** The key, as encodeURIComponent writes it, because a header cannot carry every character. */
export const REVIEW_HEADER = "x-cohere-review"

/** Nobody can guess a key of this length, however long they try. */
export const MIN_REVIEW_KEY = 20

export interface Queue {
  /** With the name that everybody is going to see, if there is one. */
  waiting: Question[]
  /** How many there are, in case they do not all fit in one reply. */
  total: number
  reported: Reported[]
  /** The public queue is separate and is absent where proposals are disabled. */
  openProposals?: number
}

/** A post on Bluesky that somebody has reported here, whichever question it is about, and no owner has looked at yet. */
export interface Reported {
  uri: string
  questionId: string
  /** What it says, unless Bluesky does not answer right now. */
  post: Post | null
  /** How many people have reported it, as far as that is still known. Reports go with the account of whoever made them. */
  reports: number
  /** They are so many that nobody gets to see it until an owner has. */
  held: boolean
}

/**
 * Whatever is kept stays, whoever else reports it. What is removed is still on Bluesky, but not here any more. And
 * whoever is kept out does not get anything in here again, with all that they have written so far.
 */
export interface PostVerdict {
  uri: string
  action: "keep" | "remove" | "keep out"
}

/** A reviewer may decline only the open proposal they saw, even if its address still works. */
export interface DeclineProposal {
  uri: string
  cid: string
  action: "decline"
}

export interface PostSettled {
  done: "kept" | "removed" | "kept out" | "gone"
  already: boolean
}

export interface PriorityChange {
  from: Priority
  priority: Priority
}

export type Verdict =
  | { action: "publish"; body: string; topicId: string; priority?: Priority }
  /** It asks the same as this public question, so let the two be one. */
  | { action: "merge"; into: string }
  | { action: "decline" }

export type Settled =
  | {
      done: "live" | "merged" | "declined" | "gone"
      /** Somebody else was quicker, or the reply to an earlier try got lost. Nothing has changed. */
      already: boolean
    }
  | {
      /** Why it still waits. `into` means that the question to join it with is not public any more. */
      problem: AskProblem | "into"
      /** The public question that has the same words. */
      into?: string
    }

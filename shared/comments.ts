import { bodyLength, tidyBody } from "./ask.ts"
import type { Person } from "./protocol.ts"

/**
 * What people have to say about a question, in their own name. Only whoever is signed in gets to read it, as with
 * profiles, and nobody gets to read it if one of the two has blocked the other on Bluesky.
 *
 *   GET    /api/comments/:question   the newest ones, or those from `before` and earlier
 *   POST   /api/comments/:question   one more
 *   DELETE /api/comments/:id         one of your own
 *   POST   /api/comments/:id/report  somebody should have a look at this
 *
 * It does not say what they have answered. How many there are is in the tallies (see StatsRow in protocol.ts).
 */
export interface Comment {
  id: string
  by: Person
  body: string
  /** Unix milliseconds. */
  at: number
  /** You have reported it. */
  reported?: true
  /** It is yours, and nobody else can see it until somebody has looked at it, because several people have reported it. */
  held?: true
}

export interface CommentsResponse {
  /** The newest first. */
  comments: Comment[]
  /** If there are older ones: send this as `before` to get them. One of these may come along once more. */
  next: string | null
  /** Bluesky did not say about some of them whether they may be shown to you, so they are missing. */
  incomplete: boolean
}

export interface CommentRequest {
  /** Made up by the browser, so that one that is sent twice is only there once. */
  id: string
  body: string
}
export type CommentProblem = "empty" | "long" | "limit" | "gone"
export type CommentReply = { comment: Comment } | { problem: CommentProblem }

export const MAX_COMMENT = 500
/** Once so many people have reported one, nobody sees it until an owner has looked at it. */
export const ENOUGH_REPORTS = 3

/** The same as with questions, but it may have paragraphs. */
export const tidyComment = (text: string): string =>
  text
    .split(/\r\n?|[\n\u2028\u2029]/)
    .map(tidyBody)
    .join("\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim()

export function checkComment(body: string): "empty" | "long" | null {
  if (!/[\p{L}\p{N}\p{S}\p{P}]/u.test(body)) return "empty"
  return bodyLength(body) > MAX_COMMENT ? "long" : null
}

export const newCommentId = (): string => crypto.randomUUID().replaceAll("-", "")

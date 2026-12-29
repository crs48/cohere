import type { WriteProblem } from "../../shared/talk.ts"
import { HttpError } from "../sync/engine.ts"

/** What the page says when a post could not be written. Whatever it is, their text is still in the field. */
export const OFFLINE = "You’re offline. Your text is still here."
export const NO_ANSWER = "Bluesky isn’t answering. Your text is still here, and sending it again is safe."
const REFUSED = "That didn’t work. Your text is still here."

/** How long to wait, in whole minutes, because nobody counts the seconds. */
function waitFor(seconds: number): string {
  const minutes = Math.ceil(seconds / 60)
  return minutes > 1 ? `in ${minutes} minutes` : "in a minute"
}
const slowDown = (seconds: number): string => `That’s a lot of posts in a short time. Try again ${waitFor(seconds)}.`

/**
 * What to say about a post that the server has not written, and why. Two of its reasons are not here, because the page
 * does something about them instead of saying something: with "ask" it asks, and with "off" it offers the way to
 * Bluesky.
 */
export function troubleWith(
  problem: Exclude<WriteProblem, "ask" | "off">,
  about: { wait?: number; isReply: boolean },
): string {
  switch (problem) {
    case "gone":
      return about.isReply ? "That post isn’t there any more." : "This question isn’t there any more."
    case "closed":
      return "Replies to this post are limited on Bluesky, so yours can’t be posted from here."
    case "slow-down":
      return slowDown(about.wait ?? 0)
    case "unreachable":
      return NO_ANSWER
    // The counter keeps both from happening, unless it counts differently from the server.
    case "empty":
      return "There is nothing in it to post."
    case "too-long":
      return "That is too long for a post on Bluesky."
  }
}

/**
 * Whether nobody knows what became of a post, because whatever went wrong may have happened after it was written. A
 * server that says no in so many words has written nothing.
 */
export const isUnknown = (error: unknown): boolean => !(error instanceof HttpError) || error.status >= 500

/** What to say when there was no answer to go by. `isOnline` is what the browser says about the connection. */
export function withoutAnswer(error: unknown, isOnline: boolean): string {
  if (error instanceof HttpError) {
    if (error.status === 429) return slowDown(error.retryAfter)
    return error.status >= 500 ? NO_ANSWER : REFUSED
  }
  // A request that never got out fails at once. One that got no reply in time may well have arrived.
  return !isOnline || error instanceof TypeError ? OFFLINE : NO_ANSWER
}

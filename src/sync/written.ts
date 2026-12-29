import { onlyVisible } from "../../shared/ask.ts"
import type { Post, Thread } from "../../shared/talk.ts"

/**
 * Bluesky takes a moment until its lists have a new post, and a server that did not write it only knows it from
 * there. For so long the page shows what somebody has just written on the word of the reply to writing it.
 */
export const KEPT_MS = 120_000

/** A post that was written from here a moment ago. */
export interface Written {
  post: Post
  /** The post that its thread begins with here, or null if it begins one itself. */
  root: string | null
  /** When the reply came, in Unix milliseconds. */
  since: number
}

const has = (threads: Thread[], uri: string): boolean =>
  threads.some((thread) => thread.uri === uri || thread.replies.some((reply) => reply.uri === uri))

/** What the page still has to show by itself: not what the server lists by now, and nothing for longer than two minutes. */
export const stillKept = (written: Written[], threads: Thread[], now: number): Written[] =>
  written.filter(({ post, since }) => now - since < KEPT_MS && !has(threads, post.uri))

/**
 * What the server lists, and with it what was just written: a new thread at the top, an answer at the end of its
 * thread, from where it finds its place below the post that it answers (see lib/nesting.ts). Nothing is there twice,
 * and an answer to a thread that is not shown has no place.
 */
export function withWritten(threads: Thread[], written: Written[]): Thread[] {
  let all = threads
  for (const { post, root } of written) {
    if (has(all, post.uri)) continue
    if (root === null) all = [{ ...post, replies: [], more: 0 }, ...all]
    else all = all.map((thread) => (thread.uri === root ? { ...thread, replies: [...thread.replies, post] } : thread))
  }
  return all
}

/** How many posts there are at least, since one was written from here that the server may not have counted yet. */
export interface Expected {
  count: number
  /** Unix milliseconds. */
  since: number
}

/**
 * One more than there were `before` it was sent. The server may have counted it by the time its reply is here, so what
 * it counts now says nothing. And of two that were sent at the same moment, the second one is not counted until the
 * server does: the heading may be late, but it never says more than there are.
 */
export const oneMore = (expected: Expected | null, before: number, now: number): Expected => ({
  count: Math.max(before + 1, expected?.count ?? 0),
  since: now,
})

/** Once the server counts as many, its number is the one to go by, whatever becomes of the posts after that. */
export const stillExpected = (expected: Expected | null, counted: number, now: number): Expected | null =>
  expected && counted < expected.count && now - expected.since < KEPT_MS ? expected : null

/** When the first of what is kept here runs out, in Unix milliseconds. It is null if nothing is. */
export function dueAt(written: Written[], expected: Expected | null): number | null {
  const all = [...written, ...(expected ? [expected] : [])].map(({ since }) => since + KEPT_MS)
  return all.length > 0 ? Math.min(...all) : null
}

/** What a post says, the way it was typed: where it leads somewhere, that was the address. */
const textOf = ({ words }: Post): string => words.map((part) => (typeof part === "string" ? part : part[1])).join("")
/** The server tidies what it shows (see wordsOf in server/record.ts), so spaces and what nobody sees say nothing. */
const plain = (text: string): string => onlyVisible(text.normalize("NFC")).replace(/[\s\p{Cc}]+/gu, "")

/**
 * Whether a post says what somebody wrote. If they sent a text, heard nothing, changed it and sent it again, the reply
 * can be the post that came of the first one.
 */
export const says = (post: Post, text: string): boolean => plain(textOf(post)) === plain(text)

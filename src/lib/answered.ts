import type { Thread } from "../../shared/talk.ts"

/** The thread that a post is in, if it is among these: as the post that begins it, or as one of its answers. */
export const threadOf = (threads: Thread[], uri: string): Thread | undefined =>
  threads.find((thread) => thread.uri === uri || thread.replies.some((reply) => reply.uri === uri))

/**
 * The same threads, and among them the post that somebody is answering, if it has gone from them in the meantime:
 * `held` is its thread the way it was when it was last there. Whoever is in the middle of a sentence keeps the field
 * that they write in, with the post above it, and hears that the post is gone when they send their answer.
 */
export function withAnswered(threads: Thread[], uri: string | null, held: Thread | null): Thread[] {
  if (uri === null || held === null || threadOf(threads, uri) || !threadOf([held], uri)) return threads
  const thread = threads.find((each) => each.uri === held.uri)
  // All of its thread is gone, and it comes back the way it was, where it was: the newest are first.
  if (!thread) return [...threads, held].sort((a, b) => b.at - a.at)
  // Or only the answer that they are answering, which goes back among the others, the oldest first.
  const answer = held.replies.find((reply) => reply.uri === uri)!
  const replies = [...thread.replies, answer].sort((a, b) => a.at - b.at)
  return threads.map((each) => (each === thread ? { ...thread, replies } : each))
}

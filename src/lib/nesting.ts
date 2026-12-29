import type { Post } from "../../shared/talk.ts"

/** An answer to an answer to an answer is as far in as it goes. On a phone there is no room for more. */
export const DEEPEST = 3

/** An answer, and below it what has been said to that. */
export interface Answer {
  post: Post
  answers: Answer[]
}

/**
 * Puts each answer below the post that it answers, in the order in which they came. What answers one on the last level
 * stays on that level, right after it. One whose post is not among them, because it is gone or not shown here, belongs
 * right below the post that the thread begins with.
 */
export function nest(top: string, replies: Post[], deepest = DEEPEST): Answer[] {
  const shown = new Set(replies.map(({ uri }) => uri))
  const below = new Map<string, Post[]>()
  for (const reply of replies) {
    const { parent = top, uri } = reply
    const above = shown.has(parent) && parent !== uri ? parent : top
    below.set(above, [...(below.get(above) ?? []), reply])
  }
  const placed = new Set<string>()
  const put = (post: Post, depth: number): Answer[] => {
    // The same post twice, or two that answer each other, would never end.
    if (placed.has(post.uri)) return []
    placed.add(post.uri)
    const answers = place(post.uri, Math.min(depth + 1, deepest))
    return depth < deepest ? [{ post, answers }] : [{ post, answers: [] }, ...answers]
  }
  const place = (above: string, depth: number): Answer[] => (below.get(above) ?? []).flatMap((post) => put(post, depth))
  const nested = place(top, 1)
  // Whatever only answers itself, in a circle, is still there to be read.
  for (const post of replies) nested.push(...put(post, 1))
  return nested
}

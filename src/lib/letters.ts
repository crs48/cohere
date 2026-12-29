import { MOST_LETTERS } from "../../shared/talk.ts"

/** Besides the letters that people count, Bluesky counts the bytes, and lets a post have so many. The server does too. */
const MOST_BYTES = 3_000
/** Nobody has to think about how long a post may be until it is about to get too long. */
export const FEW = 40

const bytes = new TextEncoder()
const letters = "Segmenter" in Intl ? new Intl.Segmenter(undefined, { granularity: "grapheme" }) : null

/**
 * A text, cut into what people see as one letter each: a flag or a family is one, whatever it is made of. That is how
 * Bluesky counts, and the server (lengthOf in server/compose.ts). A browser that cannot tell counts a little more.
 */
export function lettersOf(text: string): string[] {
  return letters ? Array.from(letters.segment(text), ({ segment }) => segment) : Array.from(text)
}

/**
 * How many more letters fit into a post that says this. Below zero, so many have to go. What is around the text does
 * not count, because the server leaves it out. A few letters are made of so many bytes that fewer of them fit.
 */
export function roomFor(text: string): number {
  const all = lettersOf(text.trim())
  let [fit, size] = [0, 0]
  for (const letter of all) {
    size += bytes.encode(letter).length
    if (size > MOST_BYTES || fit === MOST_LETTERS) break
    fit++
  }
  return fit < all.length ? fit - all.length : MOST_LETTERS - all.length
}

/** What the counter says, and nothing as long as there is room enough. */
export function countOf(room: number): { count: number; says: "left" | "too many" } | null {
  if (room > FEW) return null
  return { count: Math.abs(room), says: room < 0 ? "too many" : "left" }
}

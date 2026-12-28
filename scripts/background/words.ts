/** What the rules, the links and the facts all need to know about a text. Nothing in here reads or writes anything. */

/** "[2]" stands for the second link of a background. */
const MARK = /\[(\d+)\]/g

/** A text as people read it, without the numbers of its links. */
export const bare = (text: string): string => text.replace(MARK, "")

/** The links that a text names, as numbers that begin at 1. */
export const marks = (text: string): number[] => [...text.matchAll(MARK)].map(([, number]) => Number(number))

/** Its sentences. Each keeps the marks that come after its full stop. */
export const sentences = (text: string): string[] => text.split(/(?<=[.!?]["”’)]?(?:\[\d+\])*)\s+(?=[\p{Lu}“"\d$€£])/u)

const words = (text: string): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .split(" ")
      .filter((word) => word.length > 2),
  )

/** How many of the words of the first are in the second as well, from 0 to 1. A page often adds the name of its site. */
export function alike(one: string, other: string): number {
  const [mine, theirs] = [words(one), words(other)]
  if (mine.size === 0) return 0
  return [...mine].filter((word) => theirs.has(word)).length / mine.size
}

/** Headlines come with straight quotation marks and apostrophes, and the site has curly ones everywhere. */
export const curly = (text: string): string =>
  text
    .replace(/(^|[\s([—–/“])"(?=\S)/g, "$1“")
    .replace(/"/g, "”")
    .replace(/(^|[\s([—–/“])'(?=\d0s\b|\d\d\b|tis\b|n\b)/gi, "$1’")
    .replace(/(^|[\s([—–/“])'(?=\S)/g, "$1‘")
    .replace(/'/g, "’")

/** The other way round, to compare with what a page calls itself. */
export const straight = (text: string): string => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')

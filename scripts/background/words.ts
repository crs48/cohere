/** What the rules, the links and the facts all need to know about a text. Nothing in here reads or writes anything. */

/** "[2]" stands for the second link of a background. */
const MARK = /\[(\d+)\]/g

/** A text as people read it, without the numbers of its links. */
export const bare = (text: string): string => text.replace(MARK, "")

/** The links that a text names, as numbers that begin at 1. */
export const marks = (text: string): number[] => [...text.matchAll(MARK)].map(([, number]) => Number(number))

/** Where a sentence may end: after a full stop and its marks, and before a capital letter, a quotation or a number. */
const END = /(?<=[.!?]["”’)]?(?:\[\d+\])*)\s+(?=[\p{Lu}“"\d$€£])/gu

/**
 * A full stop that ends no sentence: after a single capital letter, as in “John F. Kennedy” and “the U.S. Congress”,
 * and after the short form of a title. With a mark behind it, it is the end of a sentence after all.
 */
const SHORT_FORM = /(?:^|[^\p{L}\p{N}])(?:\p{Lu}|Dr|Mr|Mrs|Ms|St|Jr|Sr|Prof)\.$/u

/** A text cut at every such place. A name with a short form in it is in two of these parts. */
export const parts = (text: string): string[] => text.split(END)

/** Its sentences. Each keeps the marks that come after its full stop. A page ends its sentences in its own way. */
export function sentences(text: string, end: RegExp = END): string[] {
  const whole: string[] = []
  let from = 0
  for (const { index, 0: gap } of text.matchAll(end)) {
    if (SHORT_FORM.test(text.slice(from, index))) continue
    whole.push(text.slice(from, index))
    from = index + gap.length
  }
  return [...whole, text.slice(from)]
}

const words = (text: string, least = 3): Set<string> =>
  new Set(
    text
      .toLowerCase()
      .normalize("NFKD")
      .replace(/[^\p{L}\p{N}]+/gu, " ")
      .split(" ")
      .filter((word) => word.length >= least),
  )

/** How many of the words of the first are in the second as well, from 0 to 1. A page often adds the name of its site. */
export function alike(one: string, other: string): number {
  // The short words say little, but a title like "On AI" has no others, and is compared by those.
  const least = words(one).size > 0 ? 3 : 1
  const [mine, theirs] = [words(one, least), words(other, least)]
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

/** Signs that turn the reading order around. */
const TURNS = /[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g

/**
 * What of a text is meant to be seen. A page can write signs that clear the screen of whoever prints them, or write
 * over the line above, and nothing that is printed here needs them.
 */
export const seen = (text: string): string => text.replace(TURNS, "").replace(/(?![\t\n])\p{Cc}/gu, " ")

/** "1 link", but "2 links". */
export const counted = (number: number, thing: string): string => `${number} ${thing}${number === 1 ? "" : "s"}`

/** The other way round, to compare with what a page calls itself. */
export const straight = (text: string): string => text.replace(/[‘’]/g, "'").replace(/[“”]/g, '"')

/**
 * Where on a page the numbers and names of a sentence are, for whoever has to compare the two.
 * Nothing in here reads or writes anything.
 */
import * as names from "./names.ts"
import * as numbers from "./numbers.ts"
import { sentences } from "./words.ts"

/** What a program can look for on a page. */
export interface Wanted {
  numbers: string[]
  names: string[]
}

/** More than this is no longer quick to read. */
const MOST_PASSAGES = 3
const MOST_OF_ONE = 500
/** Less than this around a number does not say what the number is. */
const LEAST_OF_ONE = 100

/**
 * Where a sentence of a page ends. Wikipedia sets its footnotes behind the full stop, like “high. [ 55 ] Aging”.
 * It looks back over eight of them at most: without a limit, a page that is one long row of them is looked through
 * again from every space in it, and one page must not hold up a run.
 */
const END = /(?<=[.!?]["”’)]?(?:\s?\[[^\]]{1,12}\]){0,8})\s+(?=[\p{Lu}“"\d$€£])/gu

/** The numbers and names of a sentence without its marks. */
export const wantedIn = (sentence: string): Wanted => ({
  numbers: numbers.numbersIn(sentence),
  names: names.namesIn(sentence),
})

/** Which of them a text has. */
export function held(text: string, wanted: Wanted): string[] {
  const [forNumbers, forNames] = [numbers.flat(text), names.flat(text)]
  return [
    ...wanted.numbers.filter((number) => numbers.says(forNumbers, number)),
    ...wanted.names.filter((name) => names.says(forNames, name)),
  ]
}

/** Only this one of them. */
const only = (wanted: Wanted, one: string): Wanted => ({
  numbers: wanted.numbers.filter((each) => each === one),
  names: wanted.names.filter((each) => each === one),
})

/** How much a text adds to what is shown. A number is what a reader compares first, so one number beats any names. */
function worth(has: string[], wanted: Wanted, shown: ReadonlySet<string>): number {
  const more = has.filter((one) => !shown.has(one))
  return more.filter((one) => wanted.numbers.includes(one)).length * 1000 + more.length
}

/** The one that adds the most, or none if nothing adds anything. */
function best<Each extends { has: string[] }>(
  all: Each[],
  wanted: Wanted,
  shown: ReadonlySet<string>,
): Each | undefined {
  let [chosen, most]: [Each | undefined, number] = [undefined, 0]
  for (const each of all) {
    const adds = worth(each.has, wanted, shown)
    if (adds > most) [chosen, most] = [each, adds]
  }
  return chosen
}

/** So much of a long line as there is room for, around the place where it first has something. */
function around(line: string, one: Wanted, room: number): string {
  const words = line.split(" ")
  // The shortest beginning of the line that has it ends where it is.
  let [fewest, most] = [1, words.length]
  while (fewest < most) {
    const half = Math.floor((fewest + most) / 2)
    if (held(words.slice(0, half).join(" "), one).length > 0) most = half
    else fewest = half + 1
  }
  return cut(line, words.slice(0, fewest).join(" ").length, room)
}

/** So much of a long line as there is room for, around the place `at`, cut between words, with “…” where it was cut. */
export function cut(line: string, at: number, room: number): string {
  const end = Math.min(line.length, Math.max(at + Math.floor(room / 2), room))
  const start = Math.max(0, end - room)
  const [gap, last] = [line.indexOf(" ", start), line.lastIndexOf(" ", end)]
  const from = start > 0 && gap >= 0 ? gap + 1 : start
  const to = end < line.length && last >= 0 ? last : end
  // A line without a space in it can only be cut inside a word.
  const part = from < to ? line.slice(from, to) : line.slice(start, end)
  return `${start > 0 ? "… " : ""}${part}${end < line.length ? " …" : ""}`
}

/** Of a long paragraph, only the sentences that add something, those with a number first, and "…" where others were. */
function short(paragraph: string, wanted: Wanted, shown: ReadonlySet<string>): string {
  if (paragraph.length <= MOST_OF_ONE) return paragraph
  const parts = sentences(paragraph, END).map((text) => ({ text, has: held(text, wanted), kept: "", isTried: false }))
  // If no sentence has any of it alone, a name or a number is spread over two of them.
  if (!best(parts, wanted, shown))
    return around(paragraph, only(wanted, firstOf(paragraph, wanted, shown)), MOST_OF_ONE)
  const found = new Set(shown)
  let room = MOST_OF_ONE
  while (room >= LEAST_OF_ONE) {
    const next = best(
      parts.filter((part) => !part.isTried),
      wanted,
      found,
    )
    if (!next) break
    next.isTried = true
    const first = next.has.find((one) => !found.has(one))!
    const kept = next.text.length <= room ? next.text : around(next.text, only(wanted, first), room)
    const has = held(kept, wanted)
    // What was cut out of a long line may be what it was kept for.
    if (!has.some((one) => !found.has(one))) continue
    next.kept = kept
    room -= kept.length
    for (const one of has) found.add(one)
  }
  return parts
    .map(({ kept }) => kept || "…")
    .join(" ")
    .replace(/…(?: …)+/g, "…")
}

/** The first thing that a text has and that is not shown yet, a number before a name. */
const firstOf = (text: string, wanted: Wanted, shown: ReadonlySet<string>): string =>
  held(text, wanted).find((one) => !shown.has(one)) ?? ""

export interface Passages {
  /** The paragraphs that have the most of it between them: the one that adds the most first, numbers before names. */
  passages: string[]
  /** What the page has, but none of these passages: it is in a paragraph too many, or in a part that was cut. */
  elsewhere: string[]
  /** What the page does not have at all. */
  missing: string[]
}

export function passages(paragraphs: string[], wanted: Wanted): Passages {
  const telling = paragraphs.map((paragraph) => ({ paragraph, has: held(paragraph, wanted), isTried: false }))
  // A name of two words may be at the end of one paragraph and the beginning of the next.
  const onPage = new Set([...telling.flatMap(({ has }) => has), ...held(paragraphs.join("\n"), wanted)])
  const shown = new Set<string>()
  const chosen: string[] = []
  while (chosen.length < MOST_PASSAGES) {
    const next = best(
      telling.filter((each) => !each.isTried),
      wanted,
      shown,
    )
    if (!next) break
    next.isTried = true
    const passage = short(next.paragraph, wanted, shown)
    const has = held(passage, wanted).filter((one) => onPage.has(one))
    if (!has.some((one) => !shown.has(one))) continue
    chosen.push(passage)
    for (const one of has) shown.add(one)
  }
  const all = [...wanted.numbers, ...wanted.names]
  return {
    passages: chosen,
    elsewhere: all.filter((one) => onPage.has(one) && !shown.has(one)),
    missing: all.filter((one) => !onPage.has(one)),
  }
}

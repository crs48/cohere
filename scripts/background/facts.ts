/**
 * Is every number and every name of a sentence also on a page that the sentence names with a mark? A program cannot
 * tell whether the page says the same. But it finds the sentences where a person has to look first.
 */
import type { Background, Source } from "../../shared/background.ts"
import * as names from "./names.ts"
import * as numbers from "./numbers.ts"
import { isReadable, page } from "./pages.ts"
import { known } from "./places.ts"
import { LENGTHS } from "./rules.ts"
import type { Statement } from "./seed.ts"
import { bare, marks, sentences } from "./words.ts"

const FIELDS = Object.keys(LENGTHS) as (keyof typeof LENGTHS)[]

interface Read {
  mark: number
  url: string
  isRead: boolean
  /** All that is known of the link: what the background says about it, what its place knows, and the page itself. */
  said: string
}

async function read(link: Source, mark: number): Promise<Read> {
  const [about, it] = await Promise.all([known(link.url).catch(() => null), page(link.url)])
  const there = it.status === 200 ? [it.title, it.date, it.text] : []
  const said = [link.title, link.date, link.from, about?.title, about?.from, about?.date, about?.text, ...there]
  return { mark, url: link.url, isRead: isReadable(it), said: said.join(" ") }
}

interface Finding {
  /** Where the sentence is, and the sentence. */
  where: string
  /** The numbers and names that none of its pages has. */
  missing: string[]
  /** Whether at least one of its pages could be read. If none could, nothing is known. */
  isRead: boolean
  /** Its pages, and for each number the nearest ones that are there. */
  pages: string[]
}

async function examine(where: string, sentence: string, links: Source[]): Promise<Finding> {
  const cited = marks(sentence).filter((mark) => links[mark - 1])
  const sources = await Promise.all(cited.map((mark) => read(links[mark - 1]!, mark)))
  const forNumbers = sources.map(({ said }) => numbers.flat(said))
  const forNames = sources.map(({ said }) => names.flat(said))
  const said = bare(sentence)
  const noNumbers = numbers.numbersIn(said).filter((number) => !forNumbers.some((text) => numbers.says(text, number)))
  const noNames = names.namesIn(said).filter((name) => !forNames.some((text) => names.says(text, name)))
  const pages = sources.map(({ mark, url, isRead }, at) => {
    const close = noNumbers.map((number) => `near ${number}: ${numbers.near(forNumbers[at]!, number).join(" ") || "-"}`)
    return `[${mark}] ${url} ${isRead ? close.join(", ") : "(cannot be read from here)"}`.trimEnd()
  })
  return {
    where: `${where}: ${sentence}`,
    missing: [...noNumbers, ...noNames],
    isRead: sources.some((source) => source.isRead),
    pages,
  }
}

/** Every sentence of a background that names a page. */
function examineBackground(id: string, background: Background): Promise<Finding[]> {
  const cited = FIELDS.flatMap((field) =>
    sentences(background[field])
      .filter((sentence) => marks(sentence).length > 0)
      .map((sentence) => examine(`${id} ${field}`, sentence, background.links)),
  )
  return Promise.all(cited)
}

/** Says where to look, statement by statement, as soon as it knows. */
export async function examineAll(statements: Statement[], say: (line: string) => void): Promise<void> {
  const count = { sentences: 0, notThere: 0, unread: 0 }
  // All of them begin at once. How many pages are asked for at a time is up to web.ts.
  const waiting = statements.map(({ id, background }) => examineBackground(id, background!))
  for (const findings of waiting) {
    for (const { where, missing, isRead, pages } of await findings) {
      count.sentences++
      if (missing.length === 0) continue
      count[isRead ? "notThere" : "unread"] += missing.length
      say(`${isRead ? "NOT THERE" : "UNREAD   "} ${missing.join(", ")} | ${where}`)
      for (const line of pages) say(`          ${line}`)
    }
  }
  say(
    `${count.sentences} sentences with a mark. ${count.notThere} numbers and names are not on a page that their ` +
      `sentence names, and ${count.unread} are on pages that cannot be read from here.`,
  )
  say("Most of what is not there is only worded differently on the page. Open it for each line, and make sure.")
}

/** Opens every link of a background, and compares what is there with what the background says about it. */
import type { Source } from "../../shared/background.ts"
import { isReadable, namesOf, type Page, page } from "./pages.ts"
import { type Known, known } from "./places.ts"
import type { Statement } from "./seed.ts"
import { plain, type Verdict } from "./sources.ts"
import { alike, curly, straight } from "./words.ts"

/**
 * A page that is not there is a broken link, and has to go. A site that does not let a program read it says
 * nothing about the page: somebody has to open it, or it has to be word for word from a search result.
 */
type State = "opens" | "broken" | "unread"

export interface Opened extends Verdict {
  state: State
}

const broken = (problem: string): Opened => ({ state: "broken", wrong: [problem], look: [] })
const unread = (question: string): Opened => ({ state: "unread", wrong: [], look: [question] })

/** It never throws, because nobody may be waiting for it yet when it is done. */
export const open = (link: Source): Promise<Opened> =>
  visit(link).catch((error: Error) => unread(`it could not be opened (${error.message}). Try again later`))

async function visit(link: Source): Promise<Opened> {
  const address = plain(link.url)
  const site = new URL(address).hostname
  let about: Known | null | undefined
  try {
    about = await known(address)
  } catch (error) {
    return unread(`${site} could not be asked (${(error as Error).message}). Try again later`)
  }
  if (about === null) return broken("there is no such thing at that address")
  if (about) return { state: "opens", ...comparedWithPlace(link, address, about) }
  const found = await page(address)
  if (found.status === 404 || found.status === 410) return broken(`there is nothing at that address (${found.status})`)
  if (found.status === 429) return unread(`${site} has had too many requests for now. Try again later`)
  const wall = keptOut(link, found)
  if (!wall) return { state: "opens", ...comparedWithPage(link, found) }
  return unread(
    `${site} cannot be read from here (${wall}). Its address and title must be word for word from a search result`,
  )
}

/**
 * What stands between a program and a page that may well be there. A site that takes the reader for a robot often
 * answers 200 all the same, and puts a few words in the place of the page.
 */
export function keptOut(link: Source, found: Page): string | undefined {
  if (found.status !== 200) return String(found.status || found.problem)
  const isInItsPlace = /html/.test(found.kind) && !isReadable(found) && alike(link.title, namesOf(found)) < 0.5
  if (!isInItsPlace) return undefined
  return found.title ? `it only says “${found.title.slice(0, 60)}”` : "it says nothing"
}

/** Wikipedia, YouTube, X and Bluesky know the name, the sender and the day of what they have. */
export function comparedWithPlace(link: Source, address: string, about: Known): Verdict {
  const wrong: string[] = []
  const isVideo = new URL(address).hostname === "www.youtube.com"
  if (about.isList) wrong.push("that Wikipedia page is only a list of meanings. Pick the right one")
  if (link.kind === "wiki" && about.address !== address) wrong.push(`write the address like this: ${about.address}`)
  if (link.kind === "wiki" && straight(about.title) !== straight(link.title))
    wrong.push(`the title should be: ${curly(about.title)}`)
  if (isVideo && alike(link.title, about.title) < 0.6) wrong.push(`the title of that video is: ${curly(about.title)}`)
  if (isVideo && alike(link.from, about.from) < 0.3) wrong.push(`that video is from: ${curly(about.from)}`)
  if (about.date && link.date && !about.date.startsWith(link.date))
    wrong.push(`that came out on ${about.date}, and not on ${link.date}`)
  const look = link.kind === "post" ? [`that post is by ${about.from}: ${about.title.slice(0, 160)}`] : []
  return { wrong, look }
}

export function comparedWithPage(link: Source, found: Page): Verdict {
  const wrong: string[] = []
  const look: string[] = []
  if (found.title && alike(link.title, namesOf(found)) < 0.5)
    wrong.push(`that page is called: ${curly(found.title.slice(0, 140))}`)
  const isOtherYear = /^\d{4}/.test(found.date) && link.date && found.date.slice(0, 4) !== link.date.slice(0, 4)
  if (isOtherYear) look.push(`the page says ${found.date}, and you say ${link.date}`)
  // Some send whatever is gone to their front page, and say that all is well.
  if (new URL(found.url).pathname === "/" && new URL(link.url).pathname !== "/")
    look.push(`it leads to the front page, ${found.url}. Is the page still there?`)
  return { wrong, look }
}

/** Says how the links of each statement are, in their order, as soon as it knows. True if all of them are in order. */
export async function openAll(statements: Statement[], say: (line: string) => void): Promise<boolean> {
  const count = { opens: 0, broken: 0, unread: 0 }
  // All of them begin at once. How many are asked for at a time is up to web.ts.
  const waiting = statements.map((statement) => Promise.all((statement.background?.links ?? []).map(open)))
  let isFine = true
  for (const [at, statement] of statements.entries()) {
    const opened = await waiting[at]!
    for (const { state } of opened) count[state]++
    const wrong = opened.flatMap((each, n) => each.wrong.map((problem) => `link ${n + 1}: ${problem}`))
    const look = opened.flatMap((each, n) => each.look.map((question) => `link ${n + 1}: ${question}`))
    say(wrong.length === 0 ? `${statement.id}: ok` : `${statement.id}: ${wrong.length} to put right`)
    for (const problem of wrong) say(`  - ${problem}`)
    for (const question of look) say(`  (look) ${question}`)
    isFine &&= wrong.length === 0
  }
  const all = count.opens + count.broken + count.unread
  say(`${all} links: ${count.opens} open, ${count.unread} cannot be read from here, ${count.broken} are not there.`)
  return isFine
}

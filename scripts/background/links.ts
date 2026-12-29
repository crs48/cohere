/** Opens every link of a background, and compares what is there with what the background says about it. */
import type { Source } from "../../shared/background.ts"
import { day, isReadable, namesOf, type Page } from "./pages.ts"
import { type Known, Miswritten, SITES, type Sites, Unhelpful } from "./places.ts"
import type { Statement } from "./seed.ts"
import { plain, type Verdict } from "./sources.ts"
import { Inside, isText, offline } from "./web.ts"
import { alike, counted, curly, straight } from "./words.ts"

/**
 * A page that is not there is a broken link, and has to go. A site that does not let a program read it says
 * nothing about the page: somebody has to open it, or it has to be word for word from a search result. And a site
 * that stayed silent was never reached: it may be gone, or this computer may have no network.
 */
type State = "opens" | "broken" | "unread" | "silent"

export interface Opened extends Verdict {
  state: State
}

const broken = (problem: string): Opened => ({ state: "broken", wrong: [problem], look: [] })
const unread = (question: string): Opened => ({ state: "unread", wrong: [], look: [question] })
const silent = (question: string): Opened => ({ state: "silent", wrong: [], look: [question] })

const DAY_MS = 24 * 60 * 60_000

/**
 * Whether two dates may well be the same: as far as both of them go, and a day apart at most, because a site may
 * count its days in another part of the world.
 */
function isSameDay(one: string, other: string): boolean {
  const both = Math.min(one.length, other.length)
  if (both < 10) return one.slice(0, both) === other.slice(0, both)
  return Math.abs(Date.parse(one) - Date.parse(other)) <= DAY_MS
}

/** A date that nothing was compared with is one that only its writer vouches for. */
const uncompared = (mine: string, theirs = ""): string =>
  theirs
    ? `its date could not be compared. The page writes “${theirs}”, and you say ${mine}`
    : `its date could not be compared. Does the page say ${mine}?`

/** It never throws, because nobody may be waiting for it yet when it is done. */
export const open = (link: Source, sites: Sites = SITES): Promise<Opened> =>
  visit(link, sites).catch((error: Error) => unread(`it could not be opened (${error.message}). Try again later`))

async function visit(link: Source, sites: Sites): Promise<Opened> {
  const address = plain(link.url)
  const site = new URL(address).hostname
  let about: Known | null | undefined
  try {
    about = await sites.known(address)
  } catch (error) {
    return unasked(site, error as Error)
  }
  if (about === null) return broken("there is no such thing at that address")
  if (about) return { state: "opens", ...comparedWithPlace(link, address, about) }
  const found = await sites.page(address)
  if (found.inside) return unread(notPublic(site, found.inside))
  if (found.status === 404 || found.status === 410) return broken(`there is nothing at that address (${found.status})`)
  if (found.status === 429) return unread(`${site} has had too many requests for now. Try again later`)
  // No search result stands in for a site that has trouble of its own. It may be well again in an hour.
  if (found.status >= 500) return unread(`${site} has trouble of its own for now (${found.status}). Try again later`)
  const wall = keptOut(link, found)
  if (!wall) return { state: "opens", ...comparedWithPage(link, found) }
  return found.status > 0 ? unread(shut(site, wall, true)) : silent(shut(site, wall, false))
}

/** Why its place could not be asked about a video, a post or a Wikipedia page. Only silence may be the network. */
function unasked(site: string, error: Error): Opened {
  if (error instanceof Inside) return unread(notPublic(error.first, error.host))
  if (error instanceof Miswritten) return unread(`its address ${error.message}`)
  if (error instanceof Unhelpful) return unread(`${site} could not be asked (${error.message}). Try again later`)
  return silent(shut(site, error.message, false))
}

/**
 * What to say of an address that is not on the public internet. The commands ask no such computer, and a reader of
 * the writer's own must not either: it may be this very computer, or the one that hands a rented computer its
 * keys, and a site may send a reader there on purpose. So it is not a site that “may be gone”. A name may lead
 * there from this computer alone, and only then can it be a link.
 */
export const notPublic = (site: string, host: string): string =>
  `${host === site ? site : `${site} sends on to ${host}, which`} is not on the public internet as seen from here, ` +
  "so the commands did not ask it, and no reader of your own should either. If that is so for everybody, it is no link"

/**
 * Why a page could not be read, and what to do about it. A site that keeps programs out has answered, and a search
 * result can stand in for it. One that was never reached may be gone, and nothing stands in for that.
 */
export const shut = (site: string, wall: string, hasAnswered: boolean): string =>
  hasAnswered
    ? `${site} cannot be read from here (${wall}). Its address and title must be word for word from a search result`
    : `${site} could not be asked (${wall}). It may be gone, or this computer may have no network. Try again later`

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
  if (link.date && !about.date) look.push(uncompared(link.date))
  return { wrong, look }
}

/** What to call a PDF file and its like, with what its site says it is. */
export const noPage = (kind: string): string => `a file and no page (${kind || "of no known kind"})`

/** Of such a file nothing is read, so there is neither a title nor a date to compare, and nobody to ask. */
const onlyFile = (kind: string): string =>
  `it is ${noPage(kind)}, so nothing of it was compared. ` +
  "Its address and title must be word for word from a search result"

export function comparedWithPage(link: Source, found: Page): Verdict {
  if (!isText(found.kind)) return { wrong: [], look: [onlyFile(found.kind)] }
  const wrong: string[] = []
  const look: string[] = []
  if (found.title && alike(link.title, namesOf(found)) < 0.5)
    wrong.push(`that page is called: ${curly(found.title.slice(0, 140))}`)
  // A page that was read before today may still have its date as the page writes it.
  const theirs = day(found.date)
  if (link.date && theirs && !isSameDay(theirs, link.date))
    look.push(`the page says ${theirs}, and you say ${link.date}`)
  if (link.date && !theirs) look.push(uncompared(link.date, found.date))
  // Some send whatever is gone to their front page, and say that all is well.
  if (new URL(found.url).pathname === "/" && new URL(link.url).pathname !== "/")
    look.push(`it leads to the front page, ${found.url}. Is the page still there?`)
  return { wrong, look }
}

/**
 * The last lines: how many links there were of each kind, and what to do if not one site answered. Then it is most
 * likely this computer that is cut off. Sites that keep a program out have answered, and that is another matter,
 * so the two are counted apart.
 */
export function tally(count: Record<State, number>): string[] {
  const { opens, unread: shut, silent: unreached, broken: gone } = count
  const all = opens + shut + unreached + gone
  const each = `${opens} open, ${shut} cannot be read from here, ${unreached} got no answer, ${gone} not there`
  const sum = `${counted(all, "link")}: ${each}.`
  return all > 0 && unreached === all ? [sum, `Not one of their sites answered. ${offline()}`] : [sum]
}

/** Says how the links of each statement are, in their order, as soon as it knows. True if all of them are in order. */
export async function openAll(
  statements: Statement[],
  say: (line: string) => void,
  sites: Sites = SITES,
): Promise<boolean> {
  const count = { opens: 0, broken: 0, unread: 0, silent: 0 }
  // All of them begin at once. How many are asked for at a time is up to web.ts.
  const waiting = statements.map((statement) =>
    Promise.all((statement.background?.links ?? []).map((link) => open(link, sites))),
  )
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
  for (const line of tally(count)) say(line)
  return isFine
}

/**
 * How much a run over these texts asks of other people: the pages it opens, and the sites that they are on. It
 * counts whatever somebody has put in the files, also what `check` would not let through.
 */
export function reach(statements: Statement[]): { pages: number; sites: number } {
  const links: unknown[] = statements.flatMap(({ background }) => {
    const all: unknown = background?.links
    return Array.isArray(all) ? all : []
  })
  const addresses = links.map((link) => (link as Partial<Source> | null)?.url)
  const pages = new Set(addresses.flatMap((url) => (typeof url === "string" && URL.canParse(url) ? [plain(url)] : [])))
  return { pages: pages.size, sites: new Set([...pages].map((page) => new URL(page).hostname)).size }
}

/**
 * What `links` and `facts` say to whoever names no text. Nobody asks every site there is by leaving out a word. The
 * options that were given are said again, so that the way out is the command that was meant.
 */
export function tooMany(command: string, statements: Statement[], options: string[] = []): string {
  const { pages, sites } = reach(statements)
  const all = [command, ...options, "--all"].join(" ")
  return (
    `That would be every text there is: ${pages.toLocaleString("en")} pages on ${sites.toLocaleString("en")} sites. ` +
    `Name a statement or a topic by its id. If you do mean all of them:  node scripts/background.ts ${all}`
  )
}

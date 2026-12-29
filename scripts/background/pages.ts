/** What a page says, as far as a program can read it: its title, its date and its words. */
import { inside, tagsNamed, tagWith, untagged, without } from "./tags.ts"
import { get, Inside, type Memory, type Reply, remember } from "./web.ts"
import { seen } from "./words.ts"

/** More than this of one page is not kept. */
const MOST_TEXT = 200_000
/** More than this is no title. Whatever a page calls itself is printed, and looked through for numbers and names. */
const MOST_TITLE = 300
/** A page with less text than this did not let itself be read: a file, a wall, or only a frame for a program. */
const FEWEST_LETTERS = 400

export interface Page {
  /** 200 if it is there. 0 if nobody answered, and then `problem` says why. */
  status: number
  problem?: string
  /** The computer that it leads to, if that is not on the public internet. Then it was not asked. */
  inside?: string
  /** Where it led in the end. */
  url: string
  /** What the site says it is, like text/html. */
  kind: string
  title: string
  /** Its first big heading. Some sites call every page "About" or "News" in the title, and say more here. */
  headline?: string
  /** When it came out, if the page says so: 2026-08-02. In the page's own words if a program cannot read them. */
  date: string
  /** Its words without menus and scripts, a line for each paragraph. Empty for what is no text, like a PDF file. */
  text: string
}

const NAMED: Record<string, string> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  nbsp: " ",
  rsquo: "’",
  lsquo: "‘",
  rdquo: "”",
  ldquo: "“",
  ndash: "–",
  mdash: "—",
  hellip: "…",
}

/** The sign with that number. A page may write any number, and there are only so many signs. */
const sign = (code: number): string => (code <= 0x10ffff ? String.fromCodePoint(code) : "\uFFFD")

/** Text as it is on the screen, and not as it is in the HTML: "&amp;" is "&", and any run of spaces is one space. */
export const tidy = (text: string): string =>
  seen(
    text
      .replace(/&#x([0-9a-f]+);/gi, (_, code) => sign(Number.parseInt(code, 16)))
      .replace(/&#(\d+);/g, (_, code) => sign(Number(code)))
      .replace(/&(\w+);/g, (all, name) => NAMED[name] ?? all),
  )
    .replace(/\s+/g, " ")
    .trim()

/** What a page says about itself in its head, like <meta property="og:title" content="...">. */
function about(html: string): (name: string) => string | undefined {
  const said = new Map<string, string>()
  for (const tag of tagsNamed(html, "meta")) {
    // A name begins where a word begins. Without that, a word of a million letters is tried from each of them.
    const pairs = [...tag.matchAll(/(?<![\w:-])([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    const has = Object.fromEntries(pairs.map(([, key, one, other]) => [key!.toLowerCase(), one ?? other ?? ""]))
    const name = (has.property ?? has.name ?? has.itemprop)?.toLowerCase()
    if (name && has.content && !said.has(name)) said.set(name, has.content)
  }
  return (name) => said.get(name.toLowerCase())
}

/** Where a page says when it came out, the most exact place first. */
const DATES = ["article:published_time", "datePublished", "citation_publication_date", "citation_date", "date"]

const two = (digits: string): string => digits.padStart(2, "0")

/** As much of a date as there is, written as a link has it. Empty if there is no such month or day. */
function dated(year: string, month?: string, date?: string): string {
  const isMonth = Number(month) >= 1 && Number(month) <= 12
  const isDate = Number(date) >= 1 && Number(date) <= 31
  if ((month && !isMonth) || (date && !isDate)) return ""
  return [year, ...(month ? [two(month)] : []), ...(date ? [two(date)] : [])].join("-")
}

/**
 * The day that a page names, written as a link has it: 2026-08-18, 2026-08 or 2026. Empty if a program cannot tell.
 * Most pages say 2026-08-18T11:00:00Z, some say 2026/08/18, and some 08-18-2026 or even 2026-18-08. Where the
 * month could be the day as well, as in 03-04-2026, only the year is certain.
 */
export function day(said: string): string {
  const text = said.trim()
  const [, first, month, date] = text.match(/^(\d{4})(?:[-/.](\d\d?)(?:[-/.](\d\d?))?)?(?!\d)/) ?? []
  if (first) return Number(month) > 12 && date ? dated(first, date, month) : dated(first, month, date)
  const [, one, other, year] = text.match(/^(\d\d?)[-/.](\d\d?)[-/.](\d{4})(?!\d)/) ?? []
  if (!one || !other || !year) return ""
  if (Number(one) > 12) return dated(year, other, one)
  return Number(other) > 12 || one === other ? dated(year, one, other) : year
}

/** Parts of a page that are the same on every page of its site, or nothing to read. */
const AROUND = ["head", "script", "style", "noscript", "svg", "nav", "header", "footer", "form", "aside"]
/** Some say their day where the text begins, like <time itemprop="datePublished" datetime="2026-08-02">. */
const SAYS_DAY = /\sitemprop=["']datePublished["']/i
/** As much of a date that a program cannot read as a person needs to read it. */
const MOST_OF_DATE = 40
/** Where Wikipedia keeps what its editors typed. It often has a ">" in it, and the rest would be taken for text. */
const TYPED = /\sdata-mw=(?:'[^']*'|"[^"]*")/g
/** Stands where a paragraph ends, until the tags are gone. */
const BREAK = "\uE000"
/** Between two cells of a table. With only a space there, “2021 120” would be read as one number, like “12 345”. */
const NEXT_CELL = /<\/t[dh]>(?=\s*<t[dh]\b)/gi

export function read({ status, url, kind, body }: Reply): Page {
  const meta = about(body)
  const title = tidy(meta("og:title") ?? inside(body, /<title/i, /<\/title>/i) ?? "").slice(0, MOST_TITLE)
  const headline = tidy(untagged(inside(body, /<h1\b/i, /<\/h1>/i) ?? ""))
  const dates = [
    ...DATES.map(meta),
    body.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1],
    tagWith(body, SAYS_DAY).match(/\s(?:datetime|content)=["']([^"']+)["']/i)?.[1],
  ].flatMap((date) => date ?? [])
  // The first one that a program can read. If there is none, the first as the page has it, for a person to read.
  const date = dates.map(day).find(Boolean) ?? tidy(dates[0] ?? "").slice(0, MOST_OF_DATE)
  const words = untagged(
    without(body, AROUND)
      .replace(TYPED, "")
      .replace(NEXT_CELL, " | ")
      .replace(/<\/(p|div|li|h\d|tr|section)>/gi, BREAK),
  )
  const text = tidy(words)
    .replace(new RegExp(`\\s*${BREAK}\\s*`, "g"), "\n")
    .replace(/\n{2,}/g, "\n")
    .trim()
  return { status, url, kind, title, headline, date, text: text.slice(0, MOST_TEXT) }
}

export const isReadable = ({ status, text }: Page): boolean => status === 200 && text.length > FEWEST_LETTERS

/** All that a page calls itself. */
export const namesOf = ({ title, headline = "" }: Page): string => `${title} ${headline}`

/**
 * What is worth keeping for a day: a page that came, and a site that keeps programs out. Whoever did not answer, or
 * had too much to do, may answer the next time. And a page that was not there may only have been away for a
 * moment, so it is asked for again: that costs its site one small answer, and a good link is not taken for a
 * broken one all day.
 */
const lasts = ({ status }: Page): boolean => status > 0 && status < 500 && ![404, 410, 429].includes(status)

/**
 * It never throws: that a page is not there, that its site does not answer, or that nothing can be made of what it
 * sent, is an answer as well. A test hands it a made-up internet, and a memory of its own.
 */
export function page(address: string, made?: Promise<typeof fetch>, memory?: Memory): Promise<Page> {
  const ask = () =>
    get(address, undefined, made)
      .then(read)
      .catch((error: Error & { cause?: { code?: string } }) => {
        const problem = error.name === "TimeoutError" ? "no answer in time" : String(error.cause?.code ?? error.message)
        const refused = error instanceof Inside ? error.host : undefined
        return { status: 0, problem, inside: refused, url: address, kind: "", title: "", date: "", text: "" }
      })
  return remember(`page ${address}`, ask, lasts, memory)
}

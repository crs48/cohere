/** What a page says, as far as a program can read it: its title, its date and its words. */
import { get, type Reply, remember } from "./web.ts"

/** More than this of one page is not kept. */
const MOST_TEXT = 200_000
/** A page with less text than this did not let itself be read: a file, a wall, or only a frame for a program. */
const FEWEST_LETTERS = 400

export interface Page {
  /** 200 if it is there. 0 if nobody answered, and then `problem` says why. */
  status: number
  problem?: string
  /** Where it led in the end. */
  url: string
  /** What the site says it is, like text/html. */
  kind: string
  title: string
  /** Its first big heading. Some sites call every page "About" or "News" in the title, and say more here. */
  headline: string
  /** When it came out, if the page says so: 2026-08-02. */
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

/** Text as it is on the screen, and not as it is in the HTML: "&amp;" is "&", and any run of spaces is one space. */
export const tidy = (text: string): string =>
  text
    .replace(/&#x([0-9a-f]+);/gi, (_, code) => String.fromCodePoint(Number.parseInt(code, 16)))
    .replace(/&#(\d+);/g, (_, code) => String.fromCodePoint(Number(code)))
    .replace(/&(\w+);/g, (all, name) => NAMED[name] ?? all)
    .replace(/\s+/g, " ")
    .trim()

/** What a page says about itself in its head, like <meta property="og:title" content="...">. */
function about(html: string): (name: string) => string | undefined {
  const said = new Map<string, string>()
  for (const [tag] of html.matchAll(/<meta\b[^>]*>/gi)) {
    const pairs = [...tag.matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)]
    const has = Object.fromEntries(pairs.map(([, key, one, other]) => [key!.toLowerCase(), one ?? other ?? ""]))
    const name = (has.property ?? has.name ?? has.itemprop)?.toLowerCase()
    if (name && has.content && !said.has(name)) said.set(name, has.content)
  }
  return (name) => said.get(name.toLowerCase())
}

/** Where a page says when it came out, the most exact place first. */
const DATES = ["article:published_time", "datePublished", "citation_publication_date", "date"]
/** Parts of a page that are the same on every page of its site, or nothing to read. */
const AROUND = /<(head|script|style|noscript|svg|nav|header|footer|form|aside)\b[\s\S]*?<\/\1>/gi
/** Stands where a paragraph ends, until the tags are gone. */
const BREAK = "\uE000"

export function read({ status, url, kind, body }: Reply): Page {
  const meta = about(body)
  const title = tidy(meta("og:title") ?? body.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1] ?? "")
  const headline = tidy((body.match(/<h1\b[^>]*>([\s\S]*?)<\/h1>/i)?.[1] ?? "").replace(/<[^>]+>/g, " "))
  const date = DATES.map(meta).find(Boolean) ?? body.match(/"datePublished"\s*:\s*"([^"]+)"/)?.[1] ?? ""
  const words = body
    .replace(AROUND, " ")
    .replace(/<\/(p|div|li|h\d|tr|section)>/gi, BREAK)
    .replace(/<[^>]+>/g, " ")
  const text = tidy(words)
    .replace(new RegExp(`\\s*${BREAK}\\s*`, "g"), "\n")
    .replace(/\n{2,}/g, "\n")
    .trim()
  return { status, url, kind, title, headline, date: date.slice(0, 10), text: text.slice(0, MOST_TEXT) }
}

export const isReadable = ({ status, text }: Page): boolean => status === 200 && text.length > FEWEST_LETTERS

/** All that a page calls itself. */
export const namesOf = ({ title, headline }: Page): string => `${title} ${headline}`

/** It never throws: that a page is not there, or that its site does not answer, is an answer as well. */
export function page(address: string): Promise<Page> {
  const ask = () =>
    get(address).then(read, (error: Error & { cause?: { code?: string } }) => {
      const problem = error.name === "TimeoutError" ? "no answer in time" : String(error.cause?.code ?? error.message)
      return { status: 0, problem, url: address, kind: "", title: "", headline: "", date: "", text: "" }
    })
  // Whoever did not answer, or had too much to do, may answer the next time.
  return remember(`page ${address}`, ask, ({ status }) => status > 0 && status !== 429 && status < 500)
}

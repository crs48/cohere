/** The rules for one link of a background that need no network. Nothing in here reads or writes anything. */
import type { SourceKind } from "../../shared/background.ts"

/** What has to be put right, and what only a person can judge. */
export interface Verdict {
  wrong: string[]
  look: string[]
}

const ALL_KINDS: Record<SourceKind, true> = {
  wiki: true,
  news: true,
  study: true,
  data: true,
  law: true,
  opinion: true,
  read: true,
  video: true,
  post: true,
}
export const KINDS = Object.keys(ALL_KINDS)
const FIELDS = ["kind", "title", "url", "from", "date"]
/** Without a date, nobody can tell how old these are. */
const DATED = ["news", "video", "post", "opinion", "study", "data"]
const MOST_TITLE = 120
const MOST_FROM = 40
/** The one home page that is the page about it. */
const HELPLINE = "findahelpline.com"

/** Forums, shops, essay mills and other places where anybody can say anything, or nobody can check it. */
const NO_SOURCE =
  /(^|\.)(reddit|quora|pinterest|facebook|instagram|tiktok|linkedin|amazon|ebay|etsy|coursehero|brainly|studocu|scribd|slideshare|answers|grokipedia|everybodywiki|wikihow|fandom|issuu|academia|chegg|gradesfixer|ipl|papersowl|studymode|bartleby|123helpme|debate|kialo|change|gofundme)\.(com|org|net)$/
const PAID =
  /(^|\.)(nytimes|wsj|ft|economist|bloomberg|washingtonpost|telegraph|thetimes|newyorker|theatlantic|wired|hbr|foreignaffairs|statista)\.(com|co\.uk)$/
/** They say where a visitor came from, and nothing about the page. */
const TRACKING = /^(utm_|fbclid|gclid|mc_|ref$|ref_|cmpid|smid|si$|pp$|feature$|at_|ns_|ocid|taid|s$|t$)/i
const RESULTS = /\/(search|results|tag|tags|hashtag)(\/|$)|[?&](q|query|search)=/
const AMP = /(^|\/)amp(\/|$)|share_amp|\.amp(\.html)?$/

/** One address, written one way: with https, on the ordinary site, and without what was only there to follow people. */
export function plain(address: string): string {
  const url = new URL(address)
  url.protocol = "https:"
  for (const key of [...url.searchParams.keys()]) if (TRACKING.test(key)) url.searchParams.delete(key)
  url.hostname = url.hostname
    .replace(/^(m|mobile|amp)\./, "")
    .replace(/^twitter\.com$/, "x.com")
    .replace(/^www\.x\.com$/, "x.com")
  if (url.hostname === "en.m.wikipedia.org") url.hostname = "en.wikipedia.org"
  if (url.hostname === "youtu.be") return `https://www.youtube.com/watch?v=${url.pathname.slice(1)}`
  if (url.hostname === "youtube.com") url.hostname = "www.youtube.com"
  if (url.hostname === "www.youtube.com" && url.pathname.startsWith("/shorts/"))
    return `https://www.youtube.com/watch?v=${url.pathname.split("/")[2]}`
  url.hash = ""
  return url.href
}

/** What is wrong with one link. It is whatever somebody wrote into a file, so it may be anything. */
export function checkSource(source: unknown, today: string): Verdict {
  const link = (typeof source === "object" && source ? source : {}) as Record<string, unknown>
  const { kind, title, url, from, date } = link
  const wrong: string[] = []
  if (!KINDS.includes(kind as string)) wrong.push(`"${kind}" is not one of ${KINDS.join(", ")}`)
  for (const key of Object.keys(link)) if (!FIELDS.includes(key)) wrong.push(`there is no such field as "${key}"`)
  wrong.push(...namingProblems(title, from), ...dateProblems(kind, date, today))
  if (kind === "wiki" && from !== "Wikipedia") wrong.push('from should be "Wikipedia"')
  const where = typeof url === "string" && URL.canParse(url) ? new URL(url) : null
  if (!where) return { wrong: [...wrong, "that is no address"], look: [] }
  wrong.push(...addressProblems(where, kind))
  const look = PAID.test(where.hostname)
    ? [`most people cannot read ${where.hostname} without paying. Is there a free page?`]
    : []
  // The tests of the site ask more of how an address is written than this command has ever asked.
  if (!/^https?:$/.test(where.protocol))
    look.push("that is no address of a page on the web, and the tests will not take it")
  else if (where.href !== url && plain(where.href) === where.href)
    look.push(`the tests take this address only as a program writes it: ${where.href}`)
  return { wrong, look }
}

function namingProblems(title: unknown, from: unknown): string[] {
  const wrong: string[] = []
  if (typeof title !== "string" || !title || title.length > MOST_TITLE)
    wrong.push(`the title is missing or longer than ${MOST_TITLE} characters`)
  if (typeof from !== "string" || !from || from.length > MOST_FROM)
    wrong.push(`from is missing or longer than ${MOST_FROM} characters. A longer name has to be shortened`)
  for (const [name, text] of Object.entries({ title, from })) {
    if (typeof text !== "string") continue
    if (text !== text.trim() || /\s{2}|\n/.test(text)) wrong.push(`${name} has spaces or line breaks too many`)
    // The site has curly ones everywhere, and headlines mostly come with straight ones.
    if (/['"]/.test(text)) wrong.push(`${name} has straight quotation marks or apostrophes. Use ’ and “ ”`)
  }
  return wrong
}

function dateProblems(kind: unknown, date: unknown, today: string): string[] {
  if (date === undefined) return DATED.includes(kind as string) ? ["it needs a date, at least the year"] : []
  const isOne = typeof date === "string" && /^\d{4}(-\d\d(-\d\d)?)?$/.test(date) && date <= today
  return isOne ? [] : [`the date "${date}" should look like 2026, 2026-08 or 2026-08-02, and not be in the future`]
}

function addressProblems(url: URL, kind: unknown): string[] {
  const wrong: string[] = []
  const { hostname, pathname, search } = url
  const one = plain(url.href)
  if (one !== url.href) wrong.push(`write the address like this: ${one}`)
  if (NO_SOURCE.test(hostname)) return [...wrong, `${hostname} is no source for this`]
  if (pathname === "/" && hostname !== HELPLINE) return [...wrong, "that is a home page. Link to the page about this"]
  if (RESULTS.test(pathname + search)) wrong.push("that is a list of results. Link to one page")
  if (kind === "wiki" && hostname !== "en.wikipedia.org") wrong.push("wiki is for the English Wikipedia")
  if (kind !== "wiki" && hostname === "en.wikipedia.org") wrong.push("its kind should be wiki")
  if (kind === "post" && hostname !== "x.com" && hostname !== "bsky.app") wrong.push("post is for x.com and bsky.app")
  if (AMP.test(pathname) || url.searchParams.has("amp"))
    wrong.push("that is the AMP version of a page. Link to the page itself")
  return wrong
}

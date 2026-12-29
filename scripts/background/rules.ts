/**
 * The rules of seed/background/README.md that a program can check without the network.
 * Nothing in here reads or writes anything, so that the tests can use it as well.
 */
import { checkSource, plain, type Verdict } from "./sources.ts"
import { bare, counted, marks, parts, sentences } from "./words.ts"

export type { Verdict }

/** So many characters each text may have, without its marks. The card beside a statement has no room for more. */
export const LENGTHS = {
  about: [60, 260],
  origin: [60, 320],
  agree: [50, 240],
  disagree: [50, 240],
  facts: [90, 440],
} as const
type Name = keyof typeof LENGTHS
const NAMES = Object.keys(LENGTHS) as Name[]

export const FEWEST_LINKS = 3
export const MOST_LINKS = 7
const MOST_WIKIPEDIA = 2
/** A sentence with more words than this is hard to read on a small card. */
const MOST_WORDS = 32
/** More of somebody else's words than this is copying. */
const MOST_QUOTED = 8
/** How much longer one side may be than the other. */
const FAIR = 1.6

const FILLER =
  /\b(this statement|the statement|complex(ity)? (issue|topic|question)|multifaceted|nuanced|landscape|delve|crucial|pivotal|testament|sparks? (a )?(debate|discussion)|raises questions|ongoing debate|it is important to|it's important to|it’s important to|in today['’]s world|ultimately|game.changer|ever.evolving|tapestry|underscores?|highlights the)\b/i
/**
 * People also want time “to date and to marry”. So “to date” is only refused where it surely means “until now”: at
 * the end of a clause, and before a few words that follow it then, like “has” and “there”.
 */
const STALE =
  /\b(recently|currently|nowadays|these days|this year|last year|next year|this month|last month|today['’]s|as of now|to date(?= (?:has|have|had|is|are|was|were|there|no|nobody|nothing|only)\b|[^ a-z]|$)|so far this)\b/i
/**
 * Anywhere else “to date” may mean the same, as in “the largest count to date found”, and only a person can tell.
 * But nobody is “up to date” until now, a wall may “date from” or “date back to” a year, and “to date and to dance”
 * is what two people do.
 */
const TO_DATE = /(?<!\bup )\bto date\b(?! (?:back|from|(?:and|or) to)\b)/i
/** “Now” may be about this year or about this age of the world, and only a person can tell which. */
const NOW = /\bnow\b/i
/** A short form that a sentence may end with. After “Dr.” or “Prof.” a name follows, and nobody has to be asked. */
const MAY_END = /(?:^|[^\p{L}\p{N}])(?:\p{Lu}|St|Jr|Sr)\.$/u
/** Where a text reports. In a reason, “now” is how people talk. */
const REPORTS: Name[] = ["about", "origin", "facts"]
/** So much of a sentence has room in a message. */
const SHOWN = 70

const today = (): string => new Date().toISOString().slice(0, 10)

/** What is wrong with a background. It is whatever somebody wrote into a file, so it may be anything. */
export function check(background: unknown, now: string = today()): Verdict {
  const entry = (typeof background === "object" && background ? background : {}) as Record<string, unknown>
  const links: unknown[] = Array.isArray(entry.links) ? entry.links : []
  const wrong: string[] = []
  for (const key of Object.keys(entry))
    if (!(key in LENGTHS) && key !== "links") wrong.push(`there is no such field as "${key}"`)
  if (links.length < FEWEST_LINKS || links.length > MOST_LINKS)
    wrong.push(`it has ${links.length} links, and should have ${FEWEST_LINKS} to ${MOST_LINKS}`)
  const wikipedia = links.filter((link) => (link as { kind?: unknown } | null)?.kind === "wiki").length
  if (wikipedia > MOST_WIKIPEDIA)
    wrong.push(
      `${wikipedia} of its links go to Wikipedia. Two are enough. Find who says it themselves: the law, the study, the court, a newspaper`,
    )
  for (const name of NAMES) wrong.push(...checkText(name, entry[name], links.length))
  wrong.push(...checkBalance(entry.agree, entry.disagree))
  if (typeof entry.facts === "string" && marks(entry.facts).length === 0) wrong.push("facts has no source")
  const sources = checkSources(links, now)
  const look = NAMES.flatMap((name) => [...checkTime(name, entry[name]), ...checkEnds(name, entry[name])])
  return { wrong: [...wrong, ...sources.wrong], look: [...look, ...sources.look] }
}

/**
 * The guide wants no “now” in a text. But the word is in too many good sentences for a program to forbid it. And
 * “to date” is asked about wherever the rule for words of time lets it pass.
 */
function checkTime(name: Name, text: unknown): string[] {
  if (typeof text !== "string") return []
  const said = bare(text)
  const look: string[] = []
  if (REPORTS.includes(name) && NOW.test(said))
    look.push(`${name}: will “now” still be true in a year? If it may not be, say when, like “in 2026”`)
  if (TO_DATE.test(said.replaceAll(new RegExp(STALE, "gi"), "")))
    look.push(`${name}: is “to date” meant as “until now”? Then it will be wrong in a year. Say when, like “in 2026”`)
  return look
}

/**
 * A full stop after a short form like “D.C.” or “Jr.” may end a sentence after all, and only a person can tell that
 * from “John F. Kennedy”. So where a sentence may be two or more, it is asked about each stretch of it that would
 * then have a number and no mark. Those are the places where the rules complained while they still cut it there.
 */
function checkEnds(name: Name, text: unknown): string[] {
  if (typeof text !== "string") return []
  return sentences(text).flatMap((sentence) => {
    const cut = parts(sentence)
    // Without any mark, the whole sentence is refused already if it has a number.
    if (marks(sentence).length === 0) return []
    const mayEnd = (at: number): boolean => at === cut.length - 1 || MAY_END.test(cut[at]!)
    return cut.flatMap((_, last) => {
      if (!mayEnd(last)) return []
      // What would be a sentence that ends here: all that has no mark, from where a sentence may begin.
      const marked = cut.slice(0, last + 1).findLastIndex((part) => marks(part).length > 0)
      const first = cut.findIndex((_, at) => at > marked && at <= last && (at === 0 || mayEnd(at - 1)))
      const alone = first < 0 ? "" : bare(cut.slice(first, last + 1).join(" "))
      if (!/\d/.test(alone)) return []
      return [`${name}: is “${outline(alone)}” a sentence of its own? Then its number needs a mark`]
    })
  })
}

/** The beginning and the end of what may be a sentence, because the question is where it begins and ends. */
const outline = (said: string): string =>
  said.length <= SHOWN
    ? said
    : `${said.slice(0, SHOWN / 2).replace(/\s+\S*$/, "")} … ${said.slice(-SHOWN / 2).replace(/^\S*\s+/, "")}`

function checkText(name: Name, text: unknown, links: number): string[] {
  if (typeof text !== "string") return [`${name} is missing`]
  const [least, most] = LENGTHS[name]
  const said = bare(text)
  const wrong: string[] = []
  if (said.length < least || said.length > most)
    wrong.push(`${name} has ${said.length} characters without its marks, and should have ${least} to ${most}`)
  if (text !== text.trim() || /\s{2}|\n/.test(text)) wrong.push(`${name} has spaces or line breaks too many`)
  if (/[—;]| – /.test(said)) wrong.push(`${name} has a dash or a semicolon. Write two sentences`)
  if (/['"]/.test(said)) wrong.push(`${name} has straight quotation marks or apostrophes. Use ’ and “ ”`)
  const sign = said.match(/[*_#<>]|https?:/)
  if (sign) wrong.push(`${name} has something in it that is not plain text: ${sign[0]}`)
  if (!/[.!?]["”’)]?(\[\d+\])*$/.test(text)) wrong.push(`${name} does not end with a full stop`)
  if (/ \[\d+\]|\[\d+\][.,]/.test(text))
    wrong.push(`${name}: a mark comes right after the full stop or comma, like this.[1]`)
  const filler = said.match(FILLER)
  if (filler) wrong.push(`${name}: "${filler[0]}" says nothing. Leave it out`)
  const stale = said.match(STALE)
  if (stale) wrong.push(`${name}: "${stale[0]}" will be wrong in a year. Say when, like "in 2026"`)
  for (const mark of marks(text)) if (mark < 1 || mark > links) wrong.push(`${name}: there is no link ${mark}`)
  return [...wrong, ...sentences(text).flatMap((sentence) => checkSentence(name, sentence))]
}

/** As much of a sentence as a message has room for, with its first number in it: that is what the writer looks for. */
function withNumber(said: string): string {
  const at = said.search(/\d/)
  if (at < SHOWN - 10) return said.slice(0, SHOWN)
  const from = said.lastIndexOf(" ", at - SHOWN / 2) + 1
  return `…${said.slice(from, from + SHOWN)}`
}

function checkSentence(name: Name, sentence: string): string[] {
  const wrong: string[] = []
  if (/\d/.test(bare(sentence)) && marks(sentence).length === 0)
    wrong.push(`${name}: this has a number but no source: "${withNumber(bare(sentence))}"`)
  // A short form like “John F.” used to end a sentence. These two still count it so, or a text that passed would fail.
  for (const said of parts(sentence).map(bare)) {
    if (said.split(" ").length > MOST_WORDS) wrong.push(`${name}: this sentence is too long: "${said.slice(0, 60)}..."`)
    for (const [, quoted] of said.matchAll(/“([^”]+)”/g))
      if (quoted!.split(" ").length > MOST_QUOTED)
        wrong.push(`${name}: that is too much of somebody else's words: “${quoted!.slice(0, 50)}...”`)
  }
  return wrong
}

/** Both sides get about the same room. */
function checkBalance(agree: unknown, disagree: unknown): string[] {
  if (typeof agree !== "string" || typeof disagree !== "string") return []
  const [one, other] = [agree.length, disagree.length]
  const isFair = !(Math.max(one, other) / Math.min(one, other) > FAIR)
  return isFair ? [] : [`agree has ${one} characters and disagree ${other}. Both sides get about the same room`]
}

function checkSources(links: unknown[], now: string): Verdict {
  const wrong: string[] = []
  const look: string[] = []
  const seen = new Set<string>()
  for (const [at, link] of links.entries()) {
    const name = `link ${at + 1}`
    const verdict = checkSource(link, now)
    const address = addressOf(link)
    if (address && seen.has(address)) verdict.wrong.push("the same page is there twice")
    if (address) seen.add(address)
    wrong.push(...verdict.wrong.map((problem) => `${name}: ${problem}`))
    look.push(...verdict.look.map((question) => `${name}: ${question}`))
  }
  return { wrong, look }
}

/** Written one way, so that the same page is found again however somebody copied its address. */
function addressOf(link: unknown): string | null {
  const url = (link as { url?: unknown } | null)?.url
  return typeof url === "string" && URL.canParse(url) ? plain(url) : null
}

/**
 * The last lines of `check`: how many texts there were, and in how many something is wrong. What is wrong with the
 * files, or what has no text at all, was said in the first lines. Those are far up by then, so it is said again.
 */
export function summed(texts: number, bad: number, other: string[]): string[] {
  const sum = `${counted(texts, "text")}: ${bad === 0 ? "nothing" : bad} to put right`
  if (other.length === 0) return [`${sum}.`]
  return [`${sum} in ${texts === 1 ? "it" : "them"}. But, as said above:`, ...other.map((line) => `  - ${line}`)]
}

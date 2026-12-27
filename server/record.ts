import { onlyVisible } from "../shared/ask.ts"
import type { Words } from "../shared/talk.ts"

/** What Bluesky calls a post. */
export const POST = "app.bsky.feed.post"

/**
 * A post the way that its author's own server hands it out. Anybody can write anything into it, so nothing in here is
 * certain to be there, or to be what it should be.
 */
export interface PostRecord {
  text?: unknown
  facets?: unknown
  embed?: {
    external?: { uri?: unknown }
    media?: { external?: { uri?: unknown } }
    record?: Quoted & { record?: Quoted }
  }
  reply?: { parent?: Quoted }
  langs?: unknown
  createdAt?: unknown
}
interface Quoted {
  uri?: unknown
}
interface Facet {
  index?: { byteStart?: unknown; byteEnd?: unknown }
  features?: { $type?: unknown; uri?: unknown; did?: unknown; tag?: unknown }[]
}

/** Whether this can be the address of a post. The database need not hear of anything else. */
export const isPost = (uri: string): boolean =>
  /^at:\/\/did:[a-z]+:[\w.:%-]{1,300}\/app\.bsky\.feed\.post\/[\w.:~-]{1,100}$/.test(uri)

/** Half a character is replaced, because an address with one in it cannot be written. */
const text = (value: unknown): string | null => (typeof value === "string" ? value.toWellFormed() : null)
const post = (value: unknown): string | null => {
  const uri = text(value)
  return uri !== null && isPost(uri) ? uri : null
}

/** The post that this one answers. */
export const answeredBy = ({ reply }: PostRecord): string | null => post(reply?.parent?.uri)

/** The post that this one quotes. If it has pictures as well, that is one level deeper. */
export const quotedBy = ({ embed }: PostRecord): string | null =>
  post(embed?.record?.uri) ?? post(embed?.record?.record?.uri)

/** Every address that this post leads to, in its text and in the card below it. */
export function linksIn(record: PostRecord): string[] {
  const card = text(record.embed?.external?.uri) ?? text(record.embed?.media?.external?.uri)
  const words = placesIn(record).map(({ url }) => url)
  return [...new Set(card === null ? words : [card, ...words])]
}

/** The question whose page an address leads to, if it is one of ours. */
export function questionAt(address: string, host: string): string | null {
  if (!URL.canParse(address)) return null
  const url = new URL(address)
  if (url.host !== host || !/^https?:$/.test(url.protocol)) return null
  return url.pathname.match(/^\/q\/([\w-]{4,64})\/?$/)?.[1] ?? null
}

/** All the questions that a post links to. It can hide a great many links behind a few words, and nobody means that. */
export const questionsIn = (links: string[], host: string): string[] =>
  [...new Set(links.flatMap((link) => questionAt(link, host) ?? []))].slice(0, 4)

/**
 * Where a post leads somewhere, and to what. Bluesky counts in bytes. A place that lies outside of the text or inside
 * of another place leads nowhere, as in Bluesky's own app.
 */
function placesIn({ text: words, facets }: PostRecord): { from: number; to: number; url: string }[] {
  if (typeof words !== "string" || !Array.isArray(facets)) return []
  const length = Buffer.byteLength(words)
  const places = (facets as (Facet | null)[]).flatMap((facet) => {
    const { byteStart: from, byteEnd: to } = facet?.index ?? {}
    const url = Array.isArray(facet?.features) ? facet.features.map(addressOf).find((each) => each !== null) : null
    if (!url || !Number.isInteger(from) || !Number.isInteger(to)) return []
    return [{ from: from as number, to: to as number, url }]
  })
  let done = 0
  return places
    .filter(({ from, to }) => from >= 0 && from < to && to <= length)
    .sort((a, b) => a.from - b.from)
    .filter(({ from, to }) => {
      if (from < done) return false
      done = to
      return true
    })
}

function addressOf(feature: NonNullable<Facet["features"]>[number] | null): string | null {
  const [link, did, tag] = [text(feature?.uri), text(feature?.did), text(feature?.tag)]
  if (did) return `https://bsky.app/profile/${encodeURIComponent(did).replaceAll("%3A", ":")}`
  if (tag) return `https://bsky.app/hashtag/${encodeURIComponent(tag)}`
  return link && isPage(link) ? link : null
}
/** Nothing else is safe to open. */
export const isPage = (address: string): boolean =>
  URL.canParse(address) && ["http:", "https:"].includes(new URL(address).protocol)

/** What a post says. Its paragraphs stay, but no more than one empty line in between. */
export function wordsOf(record: PostRecord): Words {
  if (typeof record.text !== "string") return []
  const bytes = Buffer.from(record.text)
  const words: Words = []
  let done = 0
  const add = (to: number, url?: string) => {
    const said = tidy(bytes.toString("utf8", done, to))
    if (said) words.push(url === undefined ? said : [honest(said, url), url])
    done = to
  }
  for (const { from, to, url } of placesIn(record)) {
    add(from)
    add(to, url)
  }
  add(bytes.length)
  return words
}

/**
 * If the words that lead somewhere look like an address, it has to be that one. Otherwise somebody could write the
 * address of a bank there, and send people to a page of their own.
 */
function honest(words: string, url: string): string {
  const [, claim] = words.trim().match(/^(?:https?:\/\/)?((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})(?=$|[\s/:?#@.…])/iu) ?? []
  if (!claim || !URL.canParse(`https://${claim}`)) return words
  const { host, hostname, pathname, search } = new URL(url)
  const [said, real] = [new URL(`https://${claim}`).hostname, hostname].map((it) => it.replace(/^www\./, "")) as [
    string,
    string,
  ]
  if (said === real || said.endsWith(`.${real}`) || real.endsWith(`.${said}`)) return words
  const rest = pathname.replace(/\/$/, "") + search
  return host + (rest.length > 24 ? `${rest.slice(0, 24)}…` : rest)
}

const tidy = (part: string): string =>
  onlyVisible(
    part
      .normalize("NFC")
      .replace(/\r\n?|[\u2028\u2029]/g, "\n")
      .replace(/(?!\n)\p{Cc}/gu, " "),
  ).replace(/\n\s*\n\s*/g, "\n\n")

/**
 * The same, for the page of a question. Whoever writes about it has a link to it in there, mostly at the beginning,
 * where Bluesky puts it. On the page that it leads to, it says nothing.
 */
export function wordsOn(question: string, words: Words, host: string): Words {
  const isBlank = (part: Words[number] | undefined): boolean =>
    part !== undefined && (typeof part === "string" ? part.trim() === "" : questionAt(part[1], host) === question)
  let [from, to] = [0, words.length]
  while (from < to && isBlank(words[from])) from++
  while (to > from && isBlank(words[to - 1])) to--
  return words.slice(from, to).map((part, at) => {
    if (typeof part !== "string") return part
    const start = at === 0 ? part.trimStart() : part
    return at === to - from - 1 ? start.trimEnd() : start
  })
}

/** When a post was written. Its author says so, and can say anything, but not that it was after Bluesky heard of it. */
export function writtenAt({ createdAt }: PostRecord, heardAt: number): number {
  const said = Date.parse(text(createdAt) ?? "")
  return said > 0 ? Math.min(said, heardAt) : heardAt
}

/** The language that a post says it is written in. */
export function languageOf({ langs }: PostRecord): string | null {
  const first = Array.isArray(langs) ? text(langs[0]) : null
  return first && /^[a-z]{2,3}(-[a-z0-9]{2,8})*$/i.test(first) ? first : null
}

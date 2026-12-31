import { checkBody, onlyVisible, tidyBody } from "../shared/ask.ts"
import { PROPOSAL_HANDLE, PROPOSAL_TAG, proposalLink } from "../shared/proposals.ts"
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
  reply?: { root?: Quoted; parent?: Quoted }
  langs?: unknown
  createdAt?: unknown
}
interface Quoted {
  uri?: unknown
  cid?: unknown
}

/** Where a post is, and the name Bluesky has for what it says. An answer names the posts above it by both. */
export interface Reference {
  uri: string
  cid: string
}
interface Facet {
  index?: { byteStart?: unknown; byteEnd?: unknown }
  features?: { $type?: unknown; uri?: unknown; did?: unknown; tag?: unknown }[]
}

/**
 * An ordinary mention, or somebody typing the handle without actually tagging the account, is not a submission.
 * Both marks have to be where Bluesky says they are. The first two words are ASCII, so their offsets are bytes.
 */
export function proposalIn({
  text,
  facets,
  reply,
}: PostRecord): { body: string; did: string; topicId?: string; refines?: string } | null {
  if (reply || typeof text !== "string" || text.length > 3_000 || !Array.isArray(facets)) return null
  const handle = `@${PROPOSAL_HANDLE}`
  const tag = `#${PROPOSAL_TAG}`
  if (text.slice(0, handle.length).toLowerCase() !== handle) return null
  const gap = text.slice(handle.length).match(/^[ \t\r\n]+/)?.[0]
  if (!gap || JSON.stringify(facets).length > MOST_PLACES) return null
  const from = handle.length + gap.length
  const to = from + tag.length
  if (text.slice(from, to).toLowerCase() !== tag || !/\s/.test(text[to] ?? "")) return null
  const feature = (start: number, end: number) => {
    const found = (facets as (Facet | null)[]).find(
      (facet) => facet?.index?.byteStart === start && facet.index.byteEnd === end,
    )
    return Array.isArray(found?.features) ? found.features[0] : undefined
  }
  const mention = feature(0, handle.length)
  const marked = feature(from, to)
  if (mention?.$type !== "app.bsky.richtext.facet#mention" || typeof mention.did !== "string") return null
  if (marked?.$type !== "app.bsky.richtext.facet#tag" || typeof marked.tag !== "string") return null
  if (marked.tag.toLowerCase() !== PROPOSAL_TAG) return null

  // A topic or question link on its own last line is separate from the words people would vote on.
  const line = text.lastIndexOf("\n\n")
  const last = text.slice(line + 2)
  const link = line > to && last ? feature(Buffer.byteLength(text.slice(0, line + 2)), Buffer.byteLength(text)) : null
  const uri = link?.$type === "app.bsky.richtext.facet#link" && typeof link.uri === "string" ? link.uri : ""
  const context = proposalContext(uri, last)
  const body = tidyBody(text.slice(to, context ? line : undefined))
  return checkBody(body) ? null : { body, did: mention.did, ...context }
}

function proposalContext(uri: string, last: string) {
  const id = uri.split("/").at(-1)
  if (!id) return null
  // A Bluesky client may shorten what it displays while keeping the complete address on the link.
  const display = uri.slice("https://".length)
  const path = display.slice(0, display.lastIndexOf("/") + 1)
  const short = last.startsWith(path) && last.endsWith("…") && display.startsWith(last.slice(0, -1))
  if (last !== uri && last !== display && !short) return null
  if (/^[\w-]{1,40}$/.test(id) && uri === proposalLink(id)) return { topicId: id }
  if (/^[\w-]{4,64}$/.test(id) && uri === proposalLink(undefined, id)) return { refines: id }
  return null
}

/** Longer than any that leads to something to read. */
const LONGEST_ADDRESS = 2_000
/** For everything in a text that leads somewhere, written out. Of fifty thousand posts, none needed more than 3,400. */
const MOST_PLACES = 10_000
/** The end of it says whose site it is. */
const LONGEST_SITE = 50

/**
 * Whether this can be the address of a post. The database need not hear of anything else. And if Bluesky is asked about
 * one that it does not take for an address, it says nothing about the others either.
 */
export const isPost = (uri: string): boolean =>
  /^at:\/\/did:[a-z]{1,10}:[\w.:%-]{0,99}[\w.-]\/app\.bsky\.feed\.post\/(?!\.{1,2}$)[\w.:~-]{1,20}$/.test(uri)

/** Half a character is replaced, because an address with one in it cannot be written. */
const text = (value: unknown): string | null => (typeof value === "string" ? value.toWellFormed() : null)
const post = (value: unknown): string | null => {
  const uri = text(value)
  return uri !== null && isPost(uri) ? uri : null
}

/** The post that this one answers. */
export const answeredBy = ({ reply }: PostRecord): string | null => post(reply?.parent?.uri)

/** The first post of the thread that an answer is in, the way the answer itself names it. */
export function threadOf({ reply }: PostRecord): Reference | null {
  const [uri, cid] = [post(reply?.root?.uri), text(reply?.root?.cid)]
  return uri !== null && cid ? { uri, cid } : null
}

/** The post that this one quotes. If it has pictures as well, that is one level deeper. */
export const quotedBy = ({ embed }: PostRecord): string | null =>
  post(embed?.record?.uri) ?? post(embed?.record?.record?.uri)

/** Every address that this post leads to, in its text and in the card below it. */
export function linksIn(record: PostRecord): string[] {
  const card = text(record.embed?.external?.uri) ?? text(record.embed?.media?.external?.uri)
  const words = placesIn(record).map(({ url }) => url)
  return [...new Set(card !== null && isPage(card) ? [card, ...words] : words)]
}

/** The names that the site answers to: its own, and with it any that it had before or has besides. */
export type Hosts = string | readonly string[]

/** All of them, for a site at `origin` that `others` lead to as well. */
export const hostsOf = (origin: string, others: readonly string[] = []): string[] => [new URL(origin).host, ...others]

/** The question whose page an address leads to, if it is one of ours. */
export function questionAt(address: string, hosts: Hosts): string | null {
  const url = isReadable(address) ? URL.parse(address) : null
  if (!url || !(typeof hosts === "string" ? hosts === url.host : hosts.includes(url.host))) return null
  return url.pathname.match(/^\/q\/([\w-]{4,64})\/?$/)?.[1] ?? null
}

/** All the questions that a post links to. It can hide a great many links behind a few words, and nobody means that. */
export const questionsIn = (links: string[], host: Hosts): string[] =>
  [...new Set(links.flatMap((link) => questionAt(link, host) ?? []))].slice(0, 4)

/**
 * Where a post leads somewhere, and to what. Bluesky counts in bytes. A place that lies outside of the text or inside
 * of another place leads nowhere, as in Bluesky's own app.
 */
function placesIn({ text: words, facets }: PostRecord): { from: number; to: number; url: string }[] {
  if (typeof words !== "string" || !Array.isArray(facets) || JSON.stringify(facets).length > MOST_PLACES) return []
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
  const address = did
    ? `https://bsky.app/profile/${encodeURIComponent(did).replaceAll("%3A", ":")}`
    : tag
      ? `https://bsky.app/hashtag/${encodeURIComponent(tag)}`
      : link
  return address !== null && isPage(address) ? address : null
}
/** Nothing else is safe to open. */
export const isPage = (address: string): boolean => isReadable(address) && URL.canParse(address)

/**
 * Every post on Bluesky comes through here. The name of a site can be so long that it takes seconds to take apart, and
 * nobody else is served until then. Of fifty thousand posts, none led to one with more than 35 letters.
 */
const isReadable = (address: string): boolean =>
  address.length <= LONGEST_ADDRESS && /^https?:\/\/[^/\\?#]{1,100}(?:[/\\?#]|$)/i.test(address)

/** What a post says. Its paragraphs stay, but no more than one empty line in between. */
export function wordsOf(record: PostRecord): Words {
  if (typeof record.text !== "string") return []
  const bytes = Buffer.from(record.text)
  const words: Words = []
  let done = 0
  const add = (to: number, url?: string) => {
    const said = tidy(bytes.toString("utf8", done, to))
    // Where there is nothing to be seen, nobody expects to be led anywhere.
    const isPlain = url === undefined || said.trim() === ""
    if (said) words.push(isPlain ? said : [honest(said, url), url])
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
 * What is shown for the words that lead somewhere. Anybody can write anything there, such as the address of a bank, and
 * send people to a page of their own. So words that begin like an address have to be that one, letter for letter. And
 * unless they are nothing else, the site that they lead to comes after them.
 */
function honest(words: string, url: string): string {
  const { host, pathname, search } = new URL(url)
  // That is what people and tags look like, and from there it only goes on to Bluesky.
  if (host === "bsky.app" && /^[@#$＃]/.test(words)) return words
  const site = host.length > LONGEST_SITE ? `…${host.slice(-LONGEST_SITE)}` : host
  const said = words.trim()
  const [, claim] = said.match(/^(?:https?:\/\/)?((?:[\p{L}\p{N}-]+\.)+\p{L}{2,})(?=$|[\s/:?#@.…])/iu) ?? []
  const isTrue = claim?.toLowerCase().replace(/^www\./, "") === host.replace(/^www\./, "")
  if (isTrue && !/[\s@]/.test(said)) return words
  if (claim === undefined || isTrue) return words.replace(said, () => `${said} (${site})`)
  const rest = pathname.replace(/\/$/, "") + search
  return words.replace(said, () => site + (rest.length > 24 ? `${rest.slice(0, 24)}…` : rest))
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
export function wordsOn(question: string, words: Words, host: Hosts): Words {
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

/**
 * Whether this can be the name of a language, such as "en" or "pt-BR". That will do for a post that is read. One that
 * is written from here has to pass `isLanguageTag` in compose.ts, because Bluesky is stricter with those.
 */
const isLanguage = (tag: string): boolean => /^[a-z]{2,3}(-[a-z0-9]{2,8}){0,4}$/i.test(tag)

/** The language that a post says it is written in. */
export function languageOf({ langs }: PostRecord): string | null {
  const first = Array.isArray(langs) ? text(langs[0]) : null
  return first && isLanguage(first) ? first : null
}

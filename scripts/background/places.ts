/** Videos, posts and Wikipedia pages: their sites answer a program that asks about one of them, which a page cannot. */
import { setTimeout as sleep } from "node:timers/promises"
import { type Page, page, tidy } from "./pages.ts"
import { untagged } from "./tags.ts"
import { get, remember } from "./web.ts"

export interface Known {
  /** Of a post: what it says. */
  title: string
  from: string
  /** When a video came out: 2026-08-02. */
  date?: string
  /** How a Wikipedia page begins. */
  text?: string
  /** A Wikipedia page that is only a list of pages with that name. */
  isList?: boolean
  /** Where Wikipedia has the page, if the address leads on to another one. */
  address?: string
}

interface Embed {
  title: string
  author_name: string
  html: string
}

/** A place that answered, but did not say what it was asked. Any other error means that nobody reached it. */
export class Unhelpful extends Error {}

/** An address that nobody can take apart, so its place was not asked about it. The message says how to put it right. */
export class Miswritten extends Error {}

/**
 * What they answer, or null if they know no such thing. It throws if they do not say. A test puts a made-up
 * internet in the place of the careful fetch.
 */
export async function ask<T>(where: string, made?: Promise<typeof fetch>): Promise<T | null> {
  const { status, body } = await get(where, "application/json", made)
  if ([400, 404, 410].includes(status)) return null
  if (status === 200) {
    try {
      return JSON.parse(body) as T
    } catch {
      throw new Unhelpful("it does not say")
    }
  }
  throw new Unhelpful(status === 429 ? "it has had too many requests for now" : `it answers ${status}`)
}

async function video(address: string): Promise<Known | null> {
  const embed = await ask<Embed>(`https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(address)}`)
  if (!embed) return null
  // When it came out is only on its page.
  const watch = await get(address).catch(() => null)
  const date = watch?.body.match(/"publishDate":"(\d{4}-\d\d-\d\d)|itemprop="datePublished" content="(\d{4}-\d\d-\d\d)/)
  return { title: embed.title, from: embed.author_name, date: date?.[1] ?? date?.[2] }
}

const post = (embed: Embed | null): Known | null =>
  embed && { title: tidy(untagged(embed.html)), from: embed.author_name }

async function postOnX(address: string): Promise<Known | null> {
  const there = encodeURIComponent(address.replace("//x.com", "//twitter.com"))
  return post(await ask<Embed>(`https://publish.twitter.com/oembed?omit_script=1&url=${there}`))
}

async function postOnBluesky(address: string): Promise<Known | null> {
  return post(await ask<Embed>(`https://embed.bsky.app/oembed?url=${encodeURIComponent(address)}`))
}

interface WikipediaAnswer {
  query?: {
    /** How it writes a name, and where a name leads on to: "Fish_stock" is "Fish stock", and "Fishes" leads to "Fish". */
    normalized?: { from: string; to: string }[]
    redirects?: { from: string; to: string }[]
    pages?: WikipediaPage[]
  }
}

interface WikipediaPage {
  title: string
  missing?: boolean
  invalid?: boolean
  extract?: string
  pageprops?: { disambiguation?: string }
}

const WIKIPEDIA =
  "https://en.wikipedia.org/w/api.php?action=query&format=json&formatversion=2&redirects=1" +
  "&prop=pageprops|extracts&ppprop=disambiguation&exintro=1&explaintext=1&exchars=1200&titles="
/** It tells how that many pages begin in one answer, and no more. */
const MOST_TOGETHER = 20
const MOMENT_MS = 50

interface Batch {
  names: string[]
  answer: Promise<WikipediaAnswer | null>
}
let gathering: Batch | undefined

/** Wikipedia counts the questions of a program, and soon has enough. So those of one moment go to it together. */
function together(): Batch {
  const batch: Batch = {
    names: [],
    answer: sleep(MOMENT_MS).then(() => {
      if (gathering === batch) gathering = undefined
      return ask<WikipediaAnswer>(WIKIPEDIA + encodeURIComponent(batch.names.join("|")))
    }),
  }
  return batch
}

/**
 * The name of a page in its address. A “%” that begins no sign, as in “100%_renewable_energy”, cannot be taken
 * apart. Nobody is asked about such an address, so it is neither a site that is gone nor a missing network.
 */
export function nameIn(address: string): string {
  try {
    return decodeURIComponent(new URL(address).pathname.replace("/wiki/", ""))
  } catch {
    throw new Miswritten(
      "cannot be taken apart, because of a “%” in it. Copy it from the page itself: there “%” is “%25”",
    )
  }
}

async function wikipedia(address: string): Promise<Known | null> {
  const name = nameIn(address)
  if (!gathering || gathering.names.length === MOST_TOGETHER) gathering = together()
  gathering.names.push(name)
  const { query } = (await gathering.answer) ?? {}
  const leads = new Map([...(query?.normalized ?? []), ...(query?.redirects ?? [])].map(({ from, to }) => [from, to]))
  let title = name
  for (let hop = 0; hop < 5 && leads.has(title); hop++) title = leads.get(title)!
  const found = query?.pages?.find((each) => each.title === title)
  // Only what it says is missing is missing. A page that it passes over may well be there.
  if (!found) throw new Unhelpful("it does not say")
  if (found.missing || found.invalid) return null
  const path = encodeURIComponent(found.title.replaceAll(" ", "_"))
    .replaceAll("%2C", ",")
    .replaceAll("%3A", ":")
    .replaceAll("%2F", "/")
  return {
    title: found.title,
    from: "Wikipedia",
    isList: found.pageprops?.disambiguation !== undefined,
    text: found.extract,
    address: `https://en.wikipedia.org/wiki/${path}`,
  }
}

const PLACES: Record<string, (address: string) => Promise<Known | null>> = {
  "www.youtube.com": video,
  "x.com": postOnX,
  "bsky.app": postOnBluesky,
  "en.wikipedia.org": wikipedia,
}

/**
 * What the place itself says about a video, a post or a Wikipedia page. Null if it knows no such thing, and
 * undefined for any other address. It throws if the place cannot be asked just now.
 */
export async function known(address: string): Promise<Known | null | undefined> {
  const place = PLACES[new URL(address).hostname]
  if (!place) return undefined
  return remember(
    `known ${address}`,
    () => place(address),
    () => true,
  )
}

/** The two ways to ask about an address. A test puts made-up answers in their place. */
export interface Sites {
  known: (address: string) => Promise<Known | null | undefined>
  page: (address: string) => Promise<Page>
}

export const SITES: Sites = { known, page }

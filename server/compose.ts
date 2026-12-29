import { MOST_LETTERS } from "../shared/talk.ts"
import { isPage, POST, type Reference } from "./record.ts"

/** Besides the letters that people count, Bluesky counts the bytes, and lets a post have so many. */
const MOST_BYTES = 3_000
/** A picture that goes with a card has to be smaller than this, or Bluesky does not take the post. */
export const LARGEST_PICTURE = 1_000_000

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" })

/** How long a text is to whoever reads it: a flag is one letter, whatever it is made of. */
export function lengthOf(text: string): number {
  let length = 0
  for (const _ of letters.segment(text)) length++
  return length
}

/** What is wrong with a text for a post, if anything. */
export function unfit(text: string): "empty" | "too-long" | null {
  if (text.trim() === "") return "empty"
  return lengthOf(text) > MOST_LETTERS || Buffer.byteLength(text) > MOST_BYTES ? "too-long" : null
}

interface Place {
  $type: "app.bsky.richtext.facet"
  index: { byteStart: number; byteEnd: number }
  features: [{ $type: "app.bsky.richtext.facet#link"; uri: string }]
}

/**
 * Where a text names a page. Bluesky shows only those as links that the post itself points out, and it counts in bytes.
 * A full stop or a bracket after an address is not part of it, as in Bluesky's own app. Names of people and tags stay
 * plain text: whoever is named in a post is told about it, and nobody has asked for that here.
 */
export function addressesIn(text: string): Place[] {
  const places: Place[] = []
  for (const found of text.matchAll(/(?<=^|[\s(])https?:\/\/\S+/giu)) {
    let uri = found[0].replace(/[.,;:!?…]+$/u, "")
    if (uri.endsWith(")") && !uri.includes("(")) uri = uri.slice(0, -1).replace(/[.,;:!?…]+$/u, "")
    if (!isPage(uri)) continue
    const byteStart = Buffer.byteLength(text.slice(0, found.index))
    const index = { byteStart, byteEnd: byteStart + Buffer.byteLength(uri) }
    places.push({ $type: "app.bsky.richtext.facet", index, features: [{ $type: "app.bsky.richtext.facet#link", uri }] })
  }
  return places
}

/** A language, and after it at most a script, a region and variants: "en", "pt-BR", "zh-Hant-TW", "de-1996". */
const LANGUAGE = /^[a-z]{2,3}(?:-[A-Za-z]{4})?(?:-(?:[A-Za-z]{2}|\d{3}))?((?:-(?:[A-Za-z\d]{5,8}|\d[A-Za-z\d]{3}))*)$/

/**
 * Whether Bluesky takes this as the language of a post. It refuses a whole post for a tag that is not well formed, so
 * this is stricter than what is good enough for reading one (`languageOf` in record.ts). It also leaves out the rare
 * kinds that no browser names. Without a tag the post says nothing about its language, and that is always taken.
 */
export function isLanguageTag(tag: string): boolean {
  const [, variants] = tag.match(LANGUAGE) ?? []
  if (variants === undefined) return false
  // No variant twice: of the two checks that Bluesky's own code has, the stricter one refuses that as well.
  const each = variants.toLowerCase().split("-").slice(1)
  return new Set(each).size === each.length
}

/** What Bluesky hands back for a file, and wants to see again in the post that uses it. */
export interface Blob {
  $type: "blob"
  ref: { $link: string }
  mimeType: string
  size: number
}
export const isBlob = (value: unknown): value is Blob => {
  const { $type, ref, mimeType, size } = (value ?? {}) as Partial<Blob>
  return $type === "blob" && typeof ref?.$link === "string" && typeof mimeType === "string" && Number.isInteger(size)
}

export interface Draft {
  /** What they wrote. Nothing is added to it. */
  text: string
  /** What it is written in, if that is known. */
  lang?: string | null
  /** Unix milliseconds. */
  at: number
  /** The page that it is about, for a post that begins a thread. Bluesky does not look at the page: this is all of it. */
  card?: { uri: string; title: string; description: string; thumb?: Blob }
  /** The post that it answers, and the first one of that thread. */
  above?: { root: Reference; parent: Reference }
}

/** A post, the way its author's own server wants it. */
export function compose({ text, lang, at, card, above }: Draft): Record<string, unknown> {
  const facets = addressesIn(text)
  return {
    $type: POST,
    text,
    createdAt: new Date(at).toISOString(),
    ...(lang && { langs: [lang] }),
    ...(facets.length > 0 && { facets }),
    ...(above && { reply: { root: above.root, parent: above.parent } }),
    ...(card && { embed: { $type: "app.bsky.embed.external", external: card } }),
  }
}

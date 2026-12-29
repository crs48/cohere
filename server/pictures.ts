import { createHash } from "node:crypto"
import type { Context } from "hono"
import type { Sql } from "./db.ts"
import { type Card, describe, draw } from "./picture.ts"
import { rateLimit, takeTurns } from "./ratelimit.ts"

/**
 * Serves the picture of each question, at the address of the question with ".png" after it. Making one takes
 * the server's whole attention for a few hundredths of a second, so each is made once and kept, and only a few
 * new ones are made in a second. Whenever one cannot be had, the picture of the site stands in for it.
 */
export const SITE_PICTURE = "/og.png"

/** All of them fit in here for now, at about 60 kB each. Past that, those nobody asked for lately go first. */
const KEEP_BYTES = 64_000_000
/** For how many states of a question to remember what its picture is called, so that naming it costs nothing. */
const KEEP_KEYS = 5_000
/** Other threads turn the drawing into a picture. More at once would leave none for the rest of the server. */
const AT_ONCE = 2
/** New pictures, whoever asks for them: this many after a quiet while, and then this many a second. */
const NEW = { burst: 40, perSecond: 4 }
/** A picture that is exactly the one its address names never changes. Any other may be a new one soon. */
const [FOREVER, FOR_NOW] = ["public, max-age=31536000, immutable", "public, max-age=300"]

export interface PictureOptions {
  sql: Sql
  /** Turns a drawing into a PNG. Tests have their own. */
  render?: (svg: string) => Promise<Uint8Array<ArrayBuffer>>
  now?: () => number
}

let resvg: Promise<typeof import("@resvg/resvg-js")> | undefined
/** The program for this is made for one kind of computer. Where it is missing, every picture is the site's. */
async function toPng(svg: string): Promise<Uint8Array<ArrayBuffer>> {
  // To see which kind this is, it has Node write a report about itself. Unless told otherwise, Node looks up a name
  // for every open connection for that, one after the other, and answers nobody until it is through.
  if (!resvg && process.report) (process.report as { excludeNetwork?: boolean }).excludeNetwork = true
  resvg ??= import("@resvg/resvg-js")
  const { renderAsync } = await resvg
  // Every letter is an outline already, so there is no need to look through the fonts of this computer.
  const image = await renderAsync(svg, { font: { loadSystemFonts: false } })
  return new Uint8Array(image.asPng())
}

export function createPictures({ sql, render = toPng, now = Date.now }: PictureOptions) {
  const keys = new Map<string, string | null>()
  const kept = new Map<string, Uint8Array<ArrayBuffer>>()
  let bytes = 0
  /** The picture of each question as it stood when last asked for. Its older ones are of no use to anybody. */
  const latest = new Map<string, string>()
  const making = new Map<string, Promise<Uint8Array<ArrayBuffer>>>()
  const inTurn = takeTurns(AT_ONCE)
  const fresh = rateLimit(NEW, now)
  let complained = 0

  /** Link previews reach people who have never chosen to see spicy questions. */
  async function cardOf(id: string): Promise<Card | "spicy" | null> {
    const [row] = await sql<(Card & { spicy: boolean })[]>`
      select q.body, q.spicy, area.name as area, topic.name as topic,
        coalesce(s.agree, 0) as agree, coalesce(s.pass, 0) as pass, coalesce(s.disagree, 0) as disagree
      from questions q
      left join question_stats s on s.question_id = q.id
      left join topics topic on topic.id = q.topic_id and not topic.hidden
      left join topics area on area.id = topic.parent_id and not area.hidden
      where q.id = ${id} and q.status = 'live'`
    if (!row) return null
    const { spicy, ...card } = row
    return spicy ? "spicy" : card
  }

  const stateOf = (card: Card): string =>
    JSON.stringify([card.body, card.area, card.topic, card.agree, card.pass, card.disagree])

  /** A few letters made from the drawing itself, so that they change whenever the picture does, and only then. */
  function sign(state: string, svg: string | null): string | null {
    const key = svg && createHash("sha256").update(svg).digest("base64url").slice(0, 10)
    if (keys.size >= KEEP_KEYS) keys.clear()
    keys.set(state, key)
    return key
  }

  function safely(card: Card): string | null {
    try {
      return draw(card)
    } catch (error) {
      complain(error)
      return null
    }
  }

  /** Once a minute is enough to know that something is wrong. */
  function complain(error: unknown): void {
    if (now() - complained < 60_000) return
    complained = now()
    console.error("A picture could not be made:", (error as Error).message)
  }

  function keep(key: string, picture: Uint8Array<ArrayBuffer>): void {
    forget(key)
    kept.set(key, picture)
    bytes += picture.length
    for (const old of kept.keys()) {
      if (bytes <= KEEP_BYTES) break
      forget(old)
    }
  }

  function forget(key: string): void {
    bytes -= kept.get(key)?.length ?? 0
    kept.delete(key)
  }

  const instead = (c: Context): Response => {
    c.header("Cache-Control", "no-store")
    return c.redirect(SITE_PICTURE, 302)
  }

  /** Which picture a question has right now, and the drawing for it if that had to be made to tell. */
  function current(id: string, card: Card): { key: string; svg: string | null | undefined } | null {
    const state = stateOf(card)
    let svg: string | null | undefined
    let key = keys.get(state)
    if (key === undefined) {
      svg = safely(card)
      key = sign(state, svg)
    }
    if (!key) return null
    // What it showed before is of no use from here on, also if that is still being made and is finished last.
    const before = latest.get(id)
    if (before !== key) {
      if (before) forget(before)
      latest.set(id, key)
    }
    return { key, svg }
  }

  /** The picture itself. Nothing if it is not there, and no more may be made right now or it cannot be drawn. */
  async function pictureOf(
    id: string,
    card: Card,
    { key, svg }: NonNullable<ReturnType<typeof current>>,
    mayMake: () => boolean,
  ): Promise<Uint8Array<ArrayBuffer> | null> {
    const picture = kept.get(key)
    if (picture) {
      // Asked for again, so it is the last that has to go.
      kept.delete(key)
      kept.set(key, picture)
      return picture
    }
    let job = making.get(key)
    if (!job) {
      if (!mayMake() || !fresh.take("everybody")) return null
      const drawing = svg ?? safely(card)
      if (!drawing) return null
      job = inTurn(async () => {
        const picture = await render(drawing)
        if (latest.get(id) === key) keep(key, picture)
        return picture
      }).finally(() => making.delete(key))
      making.set(key, job)
    }
    return job
  }

  return {
    cardOf,

    /** Where the picture of a question is, and what it shows in words. Nothing if it cannot be drawn. */
    of(id: string, card: Card): { path: string; alt: string } | null {
      const state = stateOf(card)
      const known = keys.get(state)
      const key = known === undefined ? sign(state, safely(card)) : known
      return key ? { path: `/q/${id}.png?v=${key}`, alt: describe(card) } : null
    },

    /** `mayMake` is asked when a picture has to be made for this, which is the costly part. */
    async serve(c: Context, id: string, mayMake: () => boolean): Promise<Response> {
      try {
        const card = await cardOf(id)
        if (!card) {
          c.header("Cache-Control", "no-store")
          return c.text("Not found", 404)
        }
        const which = card === "spicy" ? null : current(id, card)
        if (card === "spicy" || !which) return instead(c)
        const { key } = which

        const headers = { ETag: `"${key}"`, "Cache-Control": c.req.query("v") === key ? FOREVER : FOR_NOW }
        if (c.req.header("if-none-match")?.includes(headers.ETag)) return c.body(null, 304, headers)

        const picture = await pictureOf(id, card, which, mayMake)
        if (!picture) return instead(c)
        return c.body(picture, 200, { ...headers, "Content-Type": "image/png" })
      } catch (error) {
        complain(error)
        return instead(c)
      }
    },

    /** The picture of a question as it stands now, to go along with a post about it. Nothing if it cannot be had. */
    async make(id: string, card: Card): Promise<Uint8Array<ArrayBuffer> | null> {
      try {
        const which = current(id, card)
        return which ? await pictureOf(id, card, which, () => true) : null
      } catch (error) {
        complain(error)
        return null
      }
    },
  }
}

export type Pictures = ReturnType<typeof createPictures>

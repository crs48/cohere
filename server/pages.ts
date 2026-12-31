import type { Context } from "hono"
import type { Me, SyncResponse } from "../shared/protocol.ts"
import type { Sql } from "./db.ts"
import { encode, preferredEncoding } from "./encode.ts"
import type { Live } from "./live.ts"
import { HEIGHT, WIDTH } from "./picture.ts"
import { type Pictures, SITE_PICTURE } from "./pictures.ts"
import { takeTurns } from "./ratelimit.ts"
import { pull } from "./sync.ts"

/**
 * The HTML page. Every address gets the same page with a few things filled in: a title and
 * description for link previews, what to show until the app is there, and a snapshot of the
 * questions, so that a first visit can show the list without waiting for a second request.
 */
interface Meta {
  title: string
  heading: string
  description: string
  /** What kind of page it is, for the shape it has while it loads (see index.html). */
  page: "home" | "list" | "topic" | "question" | "page"
  /** What a link preview shows, and the same in words. The picture of the site, unless the page has its own. */
  picture?: { path: string; alt: string }
}
const DEFAULT: Meta = {
  title: "Cohere",
  heading: "Find common ground",
  description: "Agree, disagree or pass. Answer quick questions and see where everyone stands.",
  page: "list",
}

/** What a link to a question says below its words. A post that is written from here has the same on its card. */
export const ABOUT_A_QUESTION = "Agree, disagree or pass? Answer to see where everyone stands."

/** What stands for the words of a spicy one, wherever people see it who have never chosen to. */
export const A_SPICY_QUESTION = "Spicy question"

/** Past this size it is quicker to show the page first and fetch the questions after. */
const MAX_SNAPSHOT = 600_000
/** However busy the site is, rebuild the shared snapshot at most this often. Browsers catch up from it. */
const SNAPSHOT_MS = 1_000
/** A page is a megabyte while it is being made. In a rush they wait for each other, so that memory never runs out. */
const PAGES_AT_ONCE = 8
/** How many finished pages to keep, at up to 100 kB each. */
const KEEP_PAGES = 200

export interface PageOptions {
  sql: Sql
  live: Live
  pictures: Pictures
  contact: string | null
  review: boolean
  canReview?: (me: Me | null) => boolean
  template: string
  /** Where this visitor found the site, for link previews: "https://example.com". */
  origin: (c: Context) => string
}

/** Whoever gets the page. Visitors are nobody, and all of them see the same. */
export interface Reader {
  me: Me | null
}

export function createPages({ sql, live, pictures, contact, review, canReview, template, origin }: PageOptions) {
  let shared: { version: number; at: number; snapshot: Promise<string> } | undefined
  /** Everybody who follows the same link for the first time gets the same page, until something changes. */
  let finished = { snapshot: "", bodies: new Map<string, Promise<Uint8Array<ArrayBuffer>>>() }
  const inTurn = takeTurns(PAGES_AT_ONCE)

  /** What a new visitor sees. The same for everybody, so it is built once and reused. */
  function sharedSnapshot(): Promise<string> {
    if (shared && (shared.version === live.version || Date.now() - shared.at < SNAPSHOT_MS)) return shared.snapshot
    const snapshot = readSnapshot(null)
    const entry = { version: live.version, at: Date.now(), snapshot }
    shared = entry
    snapshot.catch(() => {
      if (shared === entry) shared = undefined
    })
    return snapshot
  }

  async function readSnapshot(me: Me | null): Promise<string> {
    const pulled = await pull(sql, { epoch: null, since: 0, votesSince: 0, userId: me?.id ?? null })
    const text = embed({ ...pulled, me, contact, review, canReview: canReview?.(me) } satisfies SyncResponse)
    return text.length > MAX_SNAPSHOT ? "" : text
  }

  async function render(c: Context, meta: Meta, reader: Reader | null, status: 200 | 404 = 200): Promise<Response> {
    const url = origin(c) + c.req.path
    const fillIn = (snapshot: string) => fill(template, meta, { site: origin(c), url }, snapshot)
    c.header("Cache-Control", "private, no-cache")
    c.header("Vary", "Accept-Encoding, Cookie")
    // Two kilobytes, for whoever comes in a rush. Compressing those would cost more than it saves.
    if (!reader) return c.html(fillIn(""), status)

    const encoding = preferredEncoding(c.req.header("accept-encoding"))
    let body: Promise<Uint8Array<ArrayBuffer>>
    if (reader.me) {
      body = inTurn(async () => encode(fillIn(await readSnapshot(reader.me)), encoding))
    } else {
      const snapshot = await sharedSnapshot()
      if (finished.snapshot !== snapshot || finished.bodies.size >= KEEP_PAGES)
        finished = { snapshot, bodies: new Map() }
      const same = `${encoding} ${url}`
      body = finished.bodies.get(same) ?? inTurn(() => encode(fillIn(snapshot), encoding))
      finished.bodies.set(same, body)
    }

    // If this fails, they get another page, and what is said about this one here would be said about that one.
    const bytes = await body
    c.header("Content-Type", "text/html; charset=utf-8")
    if (encoding !== "identity") c.header("Content-Encoding", encoding)
    return c.body(bytes, status)
  }

  /** The app has the last word on what is here, but robots that try every address get no questions with it. */
  const missing = (c: Context) => render(c, DEFAULT, null, 404)

  return {
    /** Whoever is here for the first time is told what this is. */
    home: (c: Context, reader: Reader) =>
      render(c, reader.me === null ? { ...DEFAULT, page: "home" } : DEFAULT, reader),
    named: (name: string) => (c: Context, reader: Reader) =>
      render(c, { ...DEFAULT, title: `${name} · Cohere`, heading: name, page: "page" }, reader),

    async topic(c: Context, reader: Reader) {
      const [topic] = await sql<{ name: string; description: string }[]>`
        select name, description from topics where id = ${idOf(c)} and not hidden`
      if (!topic) return missing(c)
      const description = topic.description || DEFAULT.description
      return render(c, { title: `${topic.name} · Cohere`, heading: topic.name, description, page: "topic" }, reader)
    },

    async question(c: Context, reader: Reader) {
      const id = idOf(c)
      const card = await pictures.cardOf(id)
      if (!card) return missing(c)
      if (card === "spicy") {
        const heading = A_SPICY_QUESTION
        return render(c, { ...DEFAULT, title: `${heading} · Cohere`, heading, page: "question" }, reader)
      }
      const title = `${card.body} · Cohere`
      const picture = pictures.of(id, card) ?? undefined
      return render(c, { title, heading: card.body, description: ABOUT_A_QUESTION, page: "question", picture }, reader)
    },

    missing,

    /** The page with no data in it, for the service worker to keep for offline use. */
    shell: (c: Context) => render(c, DEFAULT, null),
  }
}

function fill(template: string, meta: Meta, { site, url }: { site: string; url: string }, snapshot: string): string {
  const picture = meta.picture ?? {
    path: SITE_PICTURE,
    alt: "Cohere. Agree, disagree or pass, and see where everyone stands.",
  }
  const head = [
    `<title>${escapeHtml(meta.title)}</title>`,
    `<meta name="description" content="${escapeHtml(meta.description)}">`,
    `<meta property="og:site_name" content="Cohere">`,
    `<meta property="og:type" content="website">`,
    `<meta property="og:title" content="${escapeHtml(meta.heading)}">`,
    `<meta property="og:description" content="${escapeHtml(meta.description)}">`,
    `<meta property="og:url" content="${escapeHtml(url)}">`,
    `<meta property="og:image" content="${escapeHtml(site + picture.path)}">`,
    `<meta property="og:image:type" content="image/png">`,
    `<meta property="og:image:width" content="${WIDTH}">`,
    `<meta property="og:image:height" content="${HEIGHT}">`,
    `<meta property="og:image:alt" content="${escapeHtml(picture.alt)}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
  ].join("\n    ")
  const data = snapshot && `<script type="application/json" id="snapshot">${snapshot}</script>`
  const filled: Record<string, string> = {
    "<!--heading-->": escapeHtml(meta.page === "home" || meta.page === "list" ? "Questions" : meta.heading),
    'data-page="home"': `data-page="${meta.page}"`,
    "<!--snapshot-->": data,
  }
  // All in one go, so that nothing is ever filled into somebody's question. And with a function, because
  // a "$&" in it must stay a "$&".
  const places = /<!--meta-->.*<!--\/meta-->|<!--heading-->|data-page="home"|<!--snapshot-->/gs
  return template.replace(places, (place) => filled[place] ?? head)
}

/** The id in the address, or "" for something that cannot be one and that Postgres might choke on. */
const idOf = (c: Context): string => c.req.param("id")?.match(/^[\w-]{1,64}$/)?.[0] ?? ""

const escapeHtml = (text: string) => text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

/** JSON that cannot break out of the <script> element it sits in. */
const embed = (value: unknown) => JSON.stringify(value).replace(/</g, "\\u003c")

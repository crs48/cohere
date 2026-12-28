/**
 * Asks other sites for what they have: under a general name, a few at a time, never two requests to the same site
 * at once, and not for long. What came back is kept for a day, so that nothing is asked for again and again.
 */
import { createHash } from "node:crypto"
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"

/** It says that this is a program, and nothing about who runs it. Many sites refuse a name without the first part. */
const AGENT = "Mozilla/5.0 (compatible; site-check/1.0)"
const PATIENCE_MS = 20_000
const AT_ONCE = 6
/** A site has this long to itself between two requests. */
const PAUSE_MS = 1_000
/** A site that wants more rest than this gets it: nobody asks it again in this run. */
const LONGEST_REST_MS = 90_000
/** More than this of one page is not read. */
const MOST_BYTES = 3_000_000
const MOST_HOPS = 8
const MOST_TRIES = 3
const KEEP_MS = 24 * 60 * 60_000
/** Git does not look in there, and it is gone when somebody deletes node_modules. */
const MEMORY = join(import.meta.dirname, "..", "..", "node_modules", ".cache", "background")
/** This computer and its neighbours, as far as a name says so. No address in a text has any business there. */
const PRIVATE =
  /^(localhost|\[.*|(0|10|127)(\.\d+){3}|(169\.254|192\.168|172\.(1[6-9]|2\d|3[01]))(\.\d+){2}|.*\.(local|localhost|internal))$/

/** What the careful fetch says when a name, or a number that the rule above does not know, leads there after all. */
const LEADS_INSIDE = /non-unicast|not a public domain/
/** The names under which a computer is told to reach the web through a proxy. */
const PROXY = ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "http_proxy", "ALL_PROXY", "all_proxy"]
/** What to do where the commands cannot ask any site. Other people's pages are still there for a reader of your own. */
const BY_HAND = "open each page with a reader of your own, and say so in the pull request."

/**
 * A fetch that looks at where a name leads at the moment it connects, and goes only to the public internet. A name
 * says little: "localhost." and many a public name lead to this computer. The server uses the same for the servers
 * of strangers. It is big, so it is only made when the first page is asked for.
 */
let careful: Promise<typeof fetch> | undefined
const outside = (): Promise<typeof fetch> => {
  careful ??= import("@atproto-labs/fetch-node").then(({ createUnicastFetch, systemDnsLookup }) =>
    createUnicastFetch({ lookup: systemDnsLookup }),
  )
  return careful
}

/**
 * Whoever is about to ask other sites calls this first. If the careful fetch cannot be made, because nothing is
 * installed or because it does not know this Node, it says so once, and not for every page as if its site were gone.
 */
export async function prepare(made: Promise<unknown> = outside()): Promise<void> {
  await made.catch((error: Error) => {
    const why = `The commands that ask other sites cannot start. Has “npm install” run? (${error.message})`
    throw new Error(`${why}\nIf it cannot run here, ${BY_HAND}`)
  })
}

/**
 * What to do when not one site could be reached. The careful fetch connects to every site itself, because only so
 * does it see where a name leads. So where the one way out is a proxy, the commands have no network, and say why.
 */
export function offline(set: Record<string, string | undefined> = process.env): string {
  const advice = `If this computer keeps the commands off the network, ${BY_HAND}`
  const isSet = PROXY.some((name) => set[name])
  return isSet
    ? `${advice} A proxy is set here, and the commands do not use it: they ask each site themselves.`
    : advice
}

/** Says it in the same words as for a name that looks private. */
function refused(error: Error & { cause?: Error }): never {
  throw LEADS_INSIDE.test(error.cause?.message ?? "") ? new Error("not a public address") : error
}

export interface Reply {
  status: number
  /** Where it led in the end. */
  url: string
  /** What the site says it is, like text/html. */
  kind: string
  /** Empty for what is no text, like a PDF file. */
  body: string
  /** How many seconds it wants to be left alone, if it says so. */
  rest?: number
}

/** Lets only so many work at a time. The others wait for their turn. */
function atMost(count: number) {
  let free = count
  const waiting: (() => void)[] = []
  return async <T>(work: () => Promise<T>): Promise<T> => {
    if (free > 0) free--
    else await new Promise<void>((go) => waiting.push(go))
    try {
      return await work()
    } finally {
      const next = waiting.shift()
      if (next) next()
      else free++
    }
  }
}
const few = atMost(AT_ONCE)

/** What is known of a site in this run. */
interface Site {
  /** Lets one request to it through at a time. */
  inTurn: ReturnType<typeof atMost>
  /** When it was asked last. */
  asked: number
  /** It has said more than once that it has too many requests. Nobody asks it again in this run. */
  hasHadEnough: boolean
}
const sites = new Map<string, Site>()

/**
 * It throws if nobody answers. Whoever calls it can ask for as much as they like: it waits until there is room.
 * A site that has had enough answers 429 from then on, without being asked.
 */
export async function get(address: string, accept = "text/html,*/*"): Promise<Reply> {
  const name = new URL(address).hostname
  const site = sites.get(name) ?? { inTurn: atMost(1), asked: 0, hasHadEnough: false }
  sites.set(name, site)
  return site.inTurn(() => request(site, address, accept))
}

async function request(site: Site, address: string, accept: string): Promise<Reply> {
  for (let attempt = 1; ; attempt++) {
    if (site.hasHadEnough) return { status: 429, url: address, kind: "", body: "" }
    await sleep(Math.max(0, site.asked + PAUSE_MS - Date.now()))
    const asking = few(() => follow(address, accept).then(reply))
    const answer = await asking.finally(() => {
      site.asked = Date.now()
    })
    if (answer.status !== 429) return answer
    // It has had too many requests. Wait as long as it says. If that does not help, leave it alone.
    const rest = (answer.rest ?? 0) * 1000 || attempt * 5_000
    site.hasHadEnough = attempt === MOST_TRIES || rest > LONGEST_REST_MS
    if (!site.hasHadEnough) await sleep(rest + Math.random() * 2_000)
  }
}

/** Goes where a site sends it, but never to a computer that is not on the public internet. */
async function follow(address: string, accept: string): Promise<Response> {
  let url = new URL(address)
  for (let hop = 0; ; hop++) {
    const isPublic = /^https?:$/.test(url.protocol) && !PRIVATE.test(url.hostname)
    if (!isPublic) throw new Error("not a public address")
    const headers = { "user-agent": AGENT, accept, "accept-language": "en" }
    const ask = await outside()
    const signal = AbortSignal.timeout(PATIENCE_MS)
    const response = await ask(url, { headers, redirect: "manual", signal }).catch(refused)
    const next = response.headers.get("location")
    if (response.status < 300 || response.status > 399 || !next || hop === MOST_HOPS) return response
    await response.body?.cancel()
    url = new URL(next, url)
  }
}

/** Whether it is something to read. A PDF file and its like are not even fetched to their end. */
export const isText = (kind: string): boolean => /text|json|xml/.test(kind)

async function reply(response: Response): Promise<Reply> {
  const kind = response.headers.get("content-type") ?? ""
  const reader = isText(kind) ? response.body?.getReader() : undefined
  const parts: Uint8Array[] = []
  for (let size = 0; reader && size <= MOST_BYTES; ) {
    const { done, value } = await reader.read()
    if (done) break
    parts.push(value)
    size += value.length
  }
  await (reader ?? response.body)?.cancel()
  const rest = Number(response.headers.get("retry-after")) || undefined
  return { status: response.status, url: response.url, kind, body: decode(Buffer.concat(parts), kind), rest }
}

/** Most pages are in UTF-8, and those that are not say so. */
function decode(bytes: Uint8Array, kind: string): string {
  const named = kind.match(/charset=["']?([\w-]+)/i)?.[1] ?? "utf-8"
  try {
    return new TextDecoder(named).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

const asked = new Map<string, Promise<unknown>>()
let hasMadeRoom = false

/** What is older than a day is of no use to anybody. It goes when the first new answer of a run comes. */
function makeRoom(): void {
  mkdirSync(MEMORY, { recursive: true })
  for (const name of hasMadeRoom ? [] : readdirSync(MEMORY)) {
    const file = join(MEMORY, name)
    // Another run may have taken it away in the meantime.
    const written = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()
    if (Date.now() - written > KEEP_MS) rmSync(file, { force: true })
  }
  hasMadeRoom = true
}

/** The same answer for whoever asks again: at once in this run, and from the memory for a day. */
export function remember<T>(key: string, ask: () => Promise<T>, isWorthKeeping: (answer: T) => boolean): Promise<T> {
  const file = join(MEMORY, `${createHash("sha1").update(key).digest("hex")}.json`)
  const find = async (): Promise<T> => {
    try {
      if (Date.now() - statSync(file).mtimeMs < KEEP_MS) return JSON.parse(readFileSync(file, "utf8")).answer
    } catch {}
    const answer = await ask()
    if (isWorthKeeping(answer)) {
      makeRoom()
      writeFileSync(file, JSON.stringify({ answer }))
    }
    return answer
  }
  if (!asked.has(key)) asked.set(key, find())
  return asked.get(key) as Promise<T>
}

/**
 * Asks other sites for what they have: under a general name, a few at a time, never two addresses of one site at
 * once, and not for long. Where a site sends it on, it follows in the same turn. What came back is kept for a day,
 * so that nothing is asked for again and again.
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
const KEPT = join(import.meta.dirname, "..", "..", "node_modules", ".cache", "background")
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

/**
 * An address that is not on the public internet, or a name that leads to none from here. Nothing is asked of it,
 * so whoever hears of it must not take its site for one that is gone. `first` is the site that was asked for, and
 * `host` the one that was refused: another one, if a site sent the tool on. If it sent it on to what is no address
 * of the web at all, `host` is how that begins, like “file:”.
 */
export class Inside extends Error {
  readonly first: string
  readonly host: string

  constructor(first: string, host: string) {
    super("not a public address")
    this.first = first
    this.host = host
  }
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
 * A site that has had enough answers 429 from then on, without being asked. A test puts a made-up internet in the
 * place of the careful fetch.
 */
export async function get(address: string, accept = "text/html,*/*", made?: Promise<typeof fetch>): Promise<Reply> {
  const name = new URL(address).hostname
  const site = sites.get(name) ?? { inTurn: atMost(1), asked: 0, hasHadEnough: false }
  sites.set(name, site)
  return site.inTurn(() => request(site, address, accept, made))
}

async function request(site: Site, address: string, accept: string, made?: Promise<typeof fetch>): Promise<Reply> {
  for (let attempt = 1; ; attempt++) {
    if (site.hasHadEnough) return { status: 429, url: address, kind: "", body: "" }
    await sleep(Math.max(0, site.asked + PAUSE_MS - Date.now()))
    const asking = few(() => follow(address, accept, made))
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

/**
 * Goes where a site sends it, but never to a computer that is not on the public internet. Every hop is held against
 * the rule for names, and asked through the careful fetch, which sees where a name leads.
 */
async function follow(address: string, accept: string, made?: Promise<typeof fetch>): Promise<Reply> {
  const first = new URL(address)
  let url = first
  for (let hop = 0; ; hop++) {
    const isOfTheWeb = /^https?:$/.test(url.protocol)
    const inside = new Inside(first.hostname, isOfTheWeb || hop === 0 ? url.hostname : url.protocol)
    if (!isOfTheWeb || PRIVATE.test(url.hostname)) throw inside
    const headers = { "user-agent": AGENT, accept, "accept-language": "en" }
    const ask = await (made ?? outside())
    const signal = AbortSignal.timeout(PATIENCE_MS)
    const response = await ask(url, { headers, redirect: "manual", signal }).catch(
      (error: Error & { cause?: Error }) => {
        throw LEADS_INSIDE.test(error.cause?.message ?? "") ? inside : error
      },
    )
    const next = response.headers.get("location")
    if (response.status < 300 || response.status > 399 || !next || hop === MOST_HOPS) return reply(response, url)
    await response.body?.cancel()
    url = new URL(next, url)
  }
}

/**
 * Whether it is something to read. A PDF file and its like are not even fetched to their end. It goes by how the
 * kind begins: a spreadsheet is an “application/vnd.openxmlformats-…”, and has “xml” in its name and none to read.
 */
export const isText = (kind: string): boolean => /^(?:text\/|application\/(?:[\w.-]+\+)?(?:json|xml)\b)/i.test(kind)

/** What came back, as far as it is something to read. A made-up answer does not say where it is from. */
async function reply(response: Response, asked: URL): Promise<Reply> {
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
  const url = response.url || asked.href
  return { status: response.status, url, kind, body: decode(Buffer.concat(parts), kind), rest }
}

/** How a page names its alphabet: in what its site sends with it, or in a <meta> tag where the page begins. */
const ALPHABET = /charset=["']?([\w-]+)/i
const IN_ITS_HEAD = new RegExp(`<meta\\b[^>]*?${ALPHABET.source}`, "i")
/** So far into a page a browser looks for that tag. */
const HEAD_BYTES = 1024

/** Most pages are in UTF-8, and those that are not say so. What the site sends with a page counts before the page. */
function decode(bytes: Uint8Array, kind: string): string {
  const head = new TextDecoder("latin1").decode(bytes.subarray(0, HEAD_BYTES))
  const named = (kind.match(ALPHABET) ?? head.match(IN_ITS_HEAD))?.[1] ?? "utf-8"
  try {
    return new TextDecoder(named).decode(bytes)
  } catch {
    return new TextDecoder().decode(bytes)
  }
}

/** Where answers are kept, and what has been asked in this run. A test has a memory of its own for each run. */
export interface Memory {
  folder: string
  asked: Map<string, Promise<unknown>>
  hasRoom: boolean
}

export const memoryIn = (folder: string): Memory => ({ folder, asked: new Map(), hasRoom: false })
const MEMORY = memoryIn(KEPT)

/** What is older than a day is of no use to anybody. It goes when the first new answer of a run comes. */
function makeRoom(memory: Memory): void {
  mkdirSync(memory.folder, { recursive: true })
  for (const name of memory.hasRoom ? [] : readdirSync(memory.folder)) {
    const file = join(memory.folder, name)
    // Another run may have taken it away in the meantime.
    const written = statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? Date.now()
    if (Date.now() - written > KEEP_MS) rmSync(file, { force: true })
  }
  memory.hasRoom = true
}

/** The same answer for whoever asks again: at once in this run, and from the memory for a day. */
export function remember<T>(
  key: string,
  ask: () => Promise<T>,
  isWorthKeeping: (answer: T) => boolean,
  memory: Memory = MEMORY,
): Promise<T> {
  const { folder, asked } = memory
  const file = join(folder, `${createHash("sha1").update(key).digest("hex")}.json`)
  const find = async (): Promise<T> => {
    try {
      if (Date.now() - statSync(file).mtimeMs < KEEP_MS) return JSON.parse(readFileSync(file, "utf8")).answer
    } catch {}
    const answer = await ask()
    if (isWorthKeeping(answer)) {
      makeRoom(memory)
      writeFileSync(file, JSON.stringify({ answer }))
    }
    return answer
  }
  if (!asked.has(key)) asked.set(key, find())
  return asked.get(key) as Promise<T>
}

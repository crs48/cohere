import { type DBSchema, type IDBPDatabase, openDB } from "idb"
import type { Background, BackgroundsResponse } from "../../shared/background.ts"
import { Signal } from "../lib/signal.ts"
import { after, type Engine, HttpError } from "./engine.ts"

/** What there is to know about one question. With "none", nobody has written anything about it. */
export interface Known {
  state: "loading" | "ready" | "none" | "offline"
  background?: Background
}

/** How far this copy goes, when the server was asked last, and which edition the site had by then. */
interface Position {
  epoch: string
  cursor: number
  askedAt: number
  edition: string
}
interface Schema extends DBSchema {
  rows: { key: string; value: Background }
  meta: { key: string; value: Position }
}

const NAME = "cohere:backgrounds"
/** Hardly anything but an update of the site changes them, so there is no need to ask more often than this. */
const FRESH_MS = 60 * 60_000
/** All of it is about as much as one large picture. On a slow line, that may take a while. */
const PATIENCE_MS = 120_000

/** The copy in this browser is quicker than that, unless it is busy. */
const PROMPT_MS = 250
/** And if it has not said anything by then, it is stuck. */
const STUCK_MS = 3_000

const LOADING: Known = { state: "loading" }
const NONE: Known = { state: "none" }
const known = (background: Background | null): Known => (background ? { state: "ready", background } : NONE)
const sleep = (ms: number) => new Promise<undefined>((done) => setTimeout(done, ms))

/**
 * What there is to know about the questions, for whoever wants to read up on one before they answer. This browser keeps
 * all of it in a database of its own, so that it comes up at once and without a connection. It is the same for
 * everybody, and nothing in it is about you. Until all of it is here, each question asks for its own.
 */
export class Backgrounds {
  readonly #engine: Engine
  readonly #edition: string
  readonly #now: () => number
  readonly #questions = new Map<string, { now: Signal<Known>; asked: Promise<void> | null }>()
  #database: Promise<IDBPDatabase<Schema>> | undefined
  /** When this page has asked for all of it. Its browser may not be able to keep that. */
  #askedAt = Number.NEGATIVE_INFINITY

  /** The `edition` is another one whenever an update of the site changes any of them. */
  constructor(engine: Engine, edition: string, now: () => number = Date.now) {
    this.#engine = engine
    this.#edition = edition
    this.#now = now
  }

  of(id: string): Signal<Known> {
    return this.#entry(id).now
  }

  /** Finds out, unless that has been done already. */
  look(id: string): Promise<void> {
    const entry = this.#entry(id)
    if (["ready", "none"].includes(entry.now.get().state)) return Promise.resolve()
    entry.asked ??= this.#find(id).then((found) => {
      entry.asked = null
      entry.now.set(found)
    })
    return entry.asked
  }

  async #find(id: string): Promise<Known> {
    const reading = this.#read(id)
    const saved = await Promise.race([reading, sleep(PROMPT_MS)])
    if (saved !== undefined) return known(saved)
    // It either does not know, or is busy: while it saves all of them, nobody gets to read. So whoever says it first.
    const asking = this.#ask(id)
    const late = reading.then((saved) => (saved === undefined ? asking : known(saved)))
    const inVain = async (found: Known) => (await Promise.race([late, sleep(STUCK_MS)])) ?? found
    return Promise.race([late, asking.then((found) => (found.state === "offline" ? inVain(found) : found))])
  }

  async #ask(id: string): Promise<Known> {
    try {
      const response = await this.#engine.request(`/api/background/${encodeURIComponent(id)}`)
      return known((await response.json()) as Background)
    } catch (error) {
      return error instanceof HttpError && error.status === 404 ? NONE : { state: "offline" }
    }
  }

  /**
   * Brings the copy in this browser up to date, once in a while. The first time, that is all there is, so `sparing`
   * does without it.
   */
  async keep({ sparing = false } = {}): Promise<void> {
    if (this.#now() - this.#askedAt < FRESH_MS) return
    try {
      const database = await this.#open()
      const saved = await database.get("meta", "position")
      const isFresh = saved?.edition === this.#edition && this.#now() - saved.askedAt < FRESH_MS
      if (saved ? isFresh : sparing) return
      const query = saved ? `?${new URLSearchParams({ epoch: saved.epoch, since: String(saved.cursor) })}` : ""
      const response = await this.#engine.request(`/api/background${query}`, { signal: after(PATIENCE_MS) })
      const changes = (await response.json()) as BackgroundsResponse
      this.#askedAt = this.#now()
      await this.#save(database, changes).finally(() => this.#tell(changes))
    } catch {
      // There is no connection, or this browser keeps nothing. Then each question asks for its own.
    }
  }

  async #save(database: IDBPDatabase<Schema>, { epoch, cursor, reset, rows }: BackgroundsResponse): Promise<void> {
    const tx = database.transaction(["rows", "meta"], "readwrite")
    const saved = tx.objectStore("rows")
    if (reset) void saved.clear()
    for (const [id, background] of rows) void (background ? saved.put(background, id) : saved.delete(id))
    void tx.objectStore("meta").put({ epoch, cursor, askedAt: this.#now(), edition: this.#edition }, "position")
    await tx.done
  }

  /** Whatever this page knows already is brought up to date as well. */
  #tell({ reset, rows }: BackgroundsResponse): void {
    const changed = new Map(rows)
    for (const [id, { now }] of this.#questions) {
      const background = changed.get(id)
      if (background !== undefined) now.set(known(background))
      else if (reset) now.set(NONE)
    }
  }

  /** Null if there is none, and undefined if this browser does not know. */
  async #read(id: string): Promise<Background | null | undefined> {
    try {
      const tx = (await this.#open()).transaction(["rows", "meta"])
      const [background, position] = await Promise.all([
        tx.objectStore("rows").get(id),
        tx.objectStore("meta").get("position"),
      ])
      // There may be one since the update.
      return background ?? (position?.edition === this.#edition ? null : undefined)
    } catch {
      this.#database = undefined
      return undefined
    }
  }

  #open(): Promise<IDBPDatabase<Schema>> {
    const forget = () => {
      this.#database = undefined
    }
    this.#database ??= openDB<Schema>(NAME, 1, {
      upgrade(database) {
        database.createObjectStore("rows")
        database.createObjectStore("meta")
      },
      blocking(_current, _blocked, event) {
        ;(event.target as IDBDatabase).close()
        forget()
      },
      terminated: forget,
    }).catch((error) => {
      forget()
      throw error
    })
    return this.#database
  }

  #entry(id: string) {
    const entry = this.#questions.get(id) ?? { now: new Signal<Known>(LOADING), asked: null }
    this.#questions.set(id, entry)
    return entry
  }
}

/** Once the page has nothing better to do, and again whenever somebody comes back to it. */
export function keepBackgrounds(backgrounds: Backgrounds, whenIdle: () => Promise<unknown>): void {
  const { connection } = navigator as { connection?: { saveData?: boolean } }
  const keep = () => backgrounds.keep({ sparing: connection?.saveData ?? false })
  // One tab does it for all of them.
  const inTurn = () =>
    navigator.locks ? navigator.locks.request(NAME, { ifAvailable: true }, (lock) => lock && keep()) : keep()
  setTimeout(() => void whenIdle().then(inTurn), 2_000)
  document.addEventListener("visibilitychange", () => document.hidden || void inTurn())
}

import type { ReportRequest, TalkResponse, Thread } from "../../shared/talk.ts"
import { Signal } from "../lib/signal.ts"
import type { Engine } from "./engine.ts"

/** What people say about a question on Bluesky. Until it is "ready", this is what is known so far. */
export interface Conversation {
  /** With "partly", some of it is missing, because Bluesky does not say enough about it right now. */
  state: "loading" | "ready" | "partly" | "offline"
  /** The newest first. */
  threads: Thread[]
  /** Where the older ones begin, if there are any. */
  next: string | null
  /** There is more for whoever signs in. */
  forMembers: boolean
}

const NOTHING: Conversation = { state: "loading", threads: [], next: null, forMembers: false }

/** Asks what people say while somebody looks at it. This browser keeps none of it. */
export class Conversations {
  readonly #engine: Engine
  readonly #questions = new Map<string, { now: Signal<Conversation>; latest: number }>()

  constructor(engine: Engine) {
    this.#engine = engine
  }

  of(question: string): Signal<Conversation> {
    return this.#entry(question).now
  }

  /** Asks for the newest ones. What is here already stays on the screen until the reply is. */
  async refresh(question: string): Promise<void> {
    const entry = this.#entry(question)
    const mine = ++entry.latest
    const reply = await this.#read(question).catch(() => null)
    if (mine !== entry.latest) return
    const known = entry.now.get()
    entry.now.set(reply ? join(reply, known) : { ...known, state: "offline" })
  }

  /** Asks for some that are older. Throws if there is no answer, or not for all of them. */
  async more(question: string): Promise<void> {
    const { now } = this.#entry(question)
    const { next } = now.get()
    if (next === null) return
    const reply = await this.#read(question, next)
    const known = now.get()
    // In the meantime, it goes on from somewhere else.
    if (known.next !== next) return
    now.set({
      ...known,
      threads: inOrder([...known.threads, ...without(reply.threads, known.threads)]),
      // If some of them are missing, whoever asks again gets the same ones, and by then maybe all of them.
      next: reply.incomplete ? next : reply.next,
      forMembers: known.forMembers || reply.forMembers,
    })
    if (reply.incomplete) throw new Error("Bluesky does not say enough about some of them")
  }

  /** Somebody should have a look at this one, and you need not see it any more. Throws if that did not work. */
  async report(question: string, uri: string): Promise<void> {
    await this.#engine.send(`/api/talk/${question}/report`, "POST", { uri } satisfies ReportRequest)
    const { now } = this.#entry(question)
    const known = now.get()
    const mark = <T extends { uri: string }>(post: T): T => (post.uri === uri ? { ...post, reported: true } : post)
    const threads = known.threads.map((thread) => mark({ ...thread, replies: thread.replies.map(mark) }))
    now.set({ ...known, threads })
    void this.refresh(question)
  }

  #read(question: string, before?: string): Promise<TalkResponse> {
    const query = before === undefined ? "" : `?${new URLSearchParams({ before })}`
    return this.#engine.read(`/api/talk/${question}${query}`, { forVisitors: true })
  }

  #entry(question: string) {
    const entry = this.#questions.get(question) ?? { now: new Signal(NOTHING), latest: 0 }
    this.#questions.set(question, entry)
    return entry
  }
}

const without = (threads: Thread[], others: Thread[]): Thread[] =>
  threads.filter(({ uri }) => !others.some((other) => other.uri === uri))
const inOrder = (threads: Thread[]): Thread[] => threads.sort((a, b) => b.at - a.at)

/**
 * The newest ones are what the server says now. What is older stays the way it was, if it goes on from there. And if
 * Bluesky does not say enough about some of them, nobody can tell which ones are gone, so all of them stay.
 */
function join({ threads, next, incomplete, forMembers }: TalkResponse, known: Conversation): Conversation {
  const state = incomplete ? "partly" : "ready"
  const [others, last] = [without(known.threads, threads), threads.at(-1)]
  const goesOn = next !== null && last !== undefined && others.length < known.threads.length
  const older = incomplete ? others : goesOn ? others.filter(({ at }) => at <= last.at) : []
  return {
    state,
    threads: inOrder([...threads, ...older]),
    next: older.length > 0 ? known.next : next,
    forMembers: forMembers || (older.length > 0 && known.forMembers),
  }
}

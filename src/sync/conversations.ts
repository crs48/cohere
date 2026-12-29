import type {
  ReportRequest,
  TalkResponse,
  Thread,
  ThreadResponse,
  WriteReply,
  WriteRequest,
} from "../../shared/talk.ts"
import { Signal } from "../lib/signal.ts"
import type { Engine } from "./engine.ts"
import { dueAt, type Expected, oneMore, stillExpected, stillKept, type Written, withWritten } from "./written.ts"

/** What people say about a question on Bluesky. Until it is "ready", this is what is known so far. */
export interface Conversation {
  /** With "partly", some of it is missing, because Bluesky does not say enough about it right now. */
  state: "loading" | "ready" | "partly" | "offline"
  /**
   * The newest first. A thread that somebody has asked for all of is here with all its answers, and what was just
   * written from here is among them before the server lists it.
   */
  threads: Thread[]
  /** Where the older ones begin, if there are any. */
  next: string | null
  /** There is more for whoever signs in. */
  forMembers: boolean
  /** The threads that are here with all their answers, by where their first post is. */
  whole: readonly string[]
  /** So many posts there are at least: more than the server has counted, right after one was written from here. */
  atLeast: number
  /** When some of what is only kept here runs out, in Unix milliseconds. Then it is time to `tidy`. */
  until: number | null
}

/** What the server lists. */
type Listed = Pick<Conversation, "state" | "threads" | "next" | "forMembers">

/** A thread that somebody wants to see all of. */
interface Whole {
  /** All of it, as far as the server has said. Null if it has only been asked for, and the answer is on its way. */
  thread: Thread | null
  /** Some of it may be missing, because Bluesky did not say enough about it, or the server nothing at all. */
  isCut: boolean
  forMembers: boolean
}

interface Entry {
  now: Signal<Conversation>
  latest: number
  listed: Listed
  whole: Map<string, Whole>
  written: Written[]
  /** How many posts the server counts, as far as this page has been told. */
  counted: number
  expected: Expected | null
}

const NOTHING: Listed = { state: "loading", threads: [], next: null, forMembers: false }
const show = (listed: Listed): Conversation => ({ ...listed, whole: [], atLeast: 0, until: null })

/** A post can take the server a while: it asks Bluesky a few things for it, and waits for each of them. */
const PATIENCE_MS = 45_000

/** Asks what people say while somebody looks at it, and writes what they say themselves. This browser keeps none of it. */
export class Conversations {
  readonly #engine: Engine
  readonly #clock: () => number
  readonly #questions = new Map<string, Entry>()

  constructor(engine: Engine, clock: () => number = Date.now) {
    this.#engine = engine
    this.#clock = clock
  }

  of(question: string): Signal<Conversation> {
    return this.#entry(question).now
  }

  /**
   * Asks for the newest ones, and once more for every thread that somebody has opened. What is here already stays on
   * the screen until the reply is.
   */
  async refresh(question: string): Promise<void> {
    const entry = this.#entry(question)
    const mine = ++entry.latest
    const opened = [...entry.whole.keys()]
    const [reply, ...threads] = await Promise.all([
      this.#read(question).catch(() => null),
      ...opened.map((uri) => this.#readThread(question, uri).catch(() => null)),
    ])
    if (mine !== entry.latest) return
    entry.listed = reply ? join(reply, entry.listed) : { ...entry.listed, state: "offline" }
    opened.forEach((uri, at) => {
      const [known, read] = [entry.whole.get(uri), threads[at]]
      if (!known) return
      // No answer, or none that says anything: then what was here stays, and it is worth another try.
      if (!read || (!read.thread && read.incomplete)) known.isCut = true
      // It is gone, or it is not for whoever asks.
      else if (!read.thread) entry.whole.delete(uri)
      else {
        const thread = read.incomplete && known.thread ? joinThread(read.thread, known.thread) : read.thread
        entry.whole.set(uri, { thread, isCut: read.incomplete, forMembers: read.forMembers })
      }
    })
    // A thread that the list has let go of is not asked for again. If Bluesky says too little, nobody can tell.
    if (reply && !reply.incomplete)
      for (const uri of opened) if (!entry.listed.threads.some((thread) => thread.uri === uri)) entry.whole.delete(uri)
    this.#publish(question)
  }

  /** Asks for some that are older. Throws if there is no answer, or not for all of them. */
  async more(question: string): Promise<void> {
    const entry = this.#entry(question)
    const { next } = entry.listed
    if (next === null) return
    const reply = await this.#read(question, next)
    const known = entry.listed
    // In the meantime, it goes on from somewhere else.
    if (known.next !== next) return
    entry.listed = {
      ...known,
      threads: inOrder([...known.threads, ...without(reply.threads, known.threads)]),
      // If some of them are missing, whoever asks again gets the same ones, and by then maybe all of them.
      next: reply.incomplete ? next : reply.next,
      forMembers: known.forMembers || reply.forMembers,
    }
    this.#publish(question)
    if (reply.incomplete) throw new Error("Bluesky does not say enough about some of them")
  }

  /**
   * Asks for all of the thread that a post is in, to show it in place of its first answers. From then on it comes whole
   * with every `refresh`. Returns whether it is there: it can be gone by now, or not be for whoever asks. Throws if
   * there is no answer, or none that says anything.
   */
  async open(question: string, uri: string): Promise<boolean> {
    const entry = this.#entry(question)
    const { thread, incomplete, forMembers } = await this.#readThread(question, uri)
    if (!thread && incomplete) throw new Error("Bluesky does not say enough about this thread")
    // It is known by the post that it begins with, whichever of its posts was asked about.
    if (thread) entry.whole.set(thread.uri, { thread, isCut: incomplete, forMembers })
    else entry.whole.delete(uri)
    this.#publish(question)
    // Then the list is not right any more either.
    if (!thread) void this.refresh(question)
    return thread !== null
  }

  /**
   * Writes a post about a question for whoever is signed in, or an answer to one. If a post comes of it, it is here at
   * once. With `again`, this very draft was sent before and nobody knows what became of it, so the server may have
   * counted it long ago. Throws if there is no answer.
   */
  async write(question: string, draft: WriteRequest, again = false): Promise<WriteReply> {
    const entry = this.#entry(question)
    const before = Math.max(entry.counted, entry.expected?.count ?? 0)
    const reply = await this.#engine.send<WriteReply>(`/api/talk/${question}/post`, "POST", draft, PATIENCE_MS)
    if (!("post" in reply)) return reply
    const { post, root } = reply
    const since = this.#clock()
    entry.written = [...entry.written.filter((each) => each.post.uri !== post.uri), { post, root, since }]
    // Whoever has answered in a thread wants to see where that went, and in a long one it is not among the first.
    if (root !== null && !entry.whole.has(root))
      entry.whole.set(root, { thread: null, isCut: false, forMembers: false })
    if (!again) entry.expected = oneMore(entry.expected, before, since)
    this.#publish(question)
    void this.refresh(question)
    return reply
  }

  /** What the server counts now. Once it has counted what was written from here, its number is the one to go by. */
  counted(question: string, count: number): void {
    const entry = this.#entry(question)
    entry.counted = count
    if (entry.expected) this.#publish(question)
  }

  /** Lets go of what was only kept here for a while, if its time is over. */
  tidy(question: string): void {
    this.#publish(question)
  }

  /** Somebody should have a look at this one, and you need not see it any more. Throws if that did not work. */
  async report(question: string, uri: string): Promise<void> {
    await this.#engine.send(`/api/talk/${question}/report`, "POST", { uri } satisfies ReportRequest)
    const entry = this.#entry(question)
    const mark = <T extends { uri: string }>(post: T): T => (post.uri === uri ? { ...post, reported: true } : post)
    const markAll = (thread: Thread): Thread => mark({ ...thread, replies: thread.replies.map(mark) })
    entry.listed = { ...entry.listed, threads: entry.listed.threads.map(markAll) }
    for (const whole of entry.whole.values()) whole.thread &&= markAll(whole.thread)
    this.#publish(question)
    void this.refresh(question)
  }

  #read(question: string, before?: string): Promise<TalkResponse> {
    const query = before === undefined ? "" : `?${new URLSearchParams({ before })}`
    return this.#engine.read(`/api/talk/${question}${query}`, { forVisitors: true })
  }

  #readThread(question: string, post: string): Promise<ThreadResponse> {
    return this.#engine.read(`/api/talk/${question}/thread?${new URLSearchParams({ post })}`, { forVisitors: true })
  }

  /** Puts together what the server lists, the threads that are here whole, and what was just written from here. */
  #publish(question: string): void {
    const entry = this.#entry(question)
    const { listed, whole } = entry
    const now = this.#clock()
    const threads = listed.threads.map((thread) => whole.get(thread.uri)?.thread ?? thread)
    const opened = [...whole.values()]
    entry.written = stillKept(entry.written, threads, now)
    entry.expected = stillExpected(entry.expected, entry.counted, now)
    entry.now.set({
      state: listed.state === "ready" && opened.some(({ isCut }) => isCut) ? "partly" : listed.state,
      threads: withWritten(threads, entry.written),
      next: listed.next,
      forMembers: listed.forMembers || opened.some(({ forMembers }) => forMembers),
      whole: threads.flatMap(({ uri }) => (whole.get(uri)?.thread ? [uri] : [])),
      atLeast: entry.expected?.count ?? 0,
      until: dueAt(entry.written, entry.expected),
    })
  }

  #entry(question: string): Entry {
    const entry = this.#questions.get(question) ?? {
      now: new Signal(show(NOTHING)),
      latest: 0,
      listed: NOTHING,
      whole: new Map(),
      written: [],
      counted: 0,
      expected: null,
    }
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
function join({ threads, next, incomplete, forMembers }: TalkResponse, known: Listed): Listed {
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

/** The same for the answers of one thread, the oldest first: where Bluesky says too little, those that were here stay. */
function joinThread(fresh: Thread, known: Thread): Thread {
  const kept = known.replies.filter(({ uri }) => !fresh.replies.some((reply) => reply.uri === uri))
  const replies = [...fresh.replies, ...kept].sort((a, b) => a.at - b.at)
  return { ...fresh, replies, more: Math.max(0, fresh.more - kept.length) }
}

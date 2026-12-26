import type { Comment, CommentProblem, CommentReply, CommentRequest, CommentsResponse } from "../../shared/comments.ts"
import { Signal } from "../lib/signal.ts"
import { type Engine, HttpError } from "./engine.ts"

/** One of your own is there at once, and then it goes out. */
export type Shown = Comment & { sending?: true }

/** What people say about a question. Until it is "ready", these are the comments that are known so far. */
export interface Conversation {
  /** With "partly", some are missing, because nobody could say whether they may be shown to you. */
  state: "loading" | "ready" | "partly" | "offline"
  /** The newest first. */
  comments: Shown[]
  /** Where the older ones begin, if there are any. */
  next: string | null
}

/** Asks for comments while somebody looks at them, and passes on what they say themselves. This browser keeps none of it. */
export class Conversations {
  readonly #engine: Engine
  readonly #now: () => number
  readonly #questions = new Map<string, { now: Signal<Conversation>; latest: number }>()

  constructor(engine: Engine, now: () => number = Date.now) {
    this.#engine = engine
    this.#now = now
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

  /** Asks for some that are older. Throws if there is no answer. */
  async more(question: string): Promise<void> {
    const { now } = this.#entry(question)
    const { next } = now.get()
    if (next === null) return
    const reply = await this.#read(question, next)
    const known = now.get()
    // In the meantime, it goes on from somewhere else.
    if (known.next !== next) return
    now.set({ ...known, comments: [...known.comments, ...without(reply.comments, known.comments)], next: reply.next })
  }

  /** Returns what is wrong with it, or null if others can read it now. The same one can be sent again. */
  async write(question: string, request: CommentRequest): Promise<CommentProblem | "offline" | null> {
    const { me } = this.#engine.store
    if (!me) return "offline"
    const mine: Shown = { ...request, by: me, at: this.#now(), sending: true }
    this.#change(question, (comments) => [mine, ...without(comments, [mine])])
    const reply = await this.#engine
      .send<CommentReply>(`/api/comments/${question}`, "POST", request)
      .catch((error) => ({ problem: isTooMuch(error) ? "limit" : "offline" }) as const)
    if ("comment" in reply) {
      this.#change(question, (comments) => [reply.comment, ...without(comments, [mine])])
      void this.refresh(question)
      return null
    }
    // It may have got there, and only the reply has not come back.
    if (reply.problem === "offline") {
      await this.refresh(question)
      const { comments } = this.of(question).get()
      if (comments.some(({ id, sending }) => id === mine.id && !sending)) return null
    }
    this.#change(question, (comments) => without(comments, [mine]))
    void this.refresh(question)
    return reply.problem
  }

  /** Deletes one of your own. Throws if that did not work. */
  async remove(question: string, id: string): Promise<void> {
    await this.#engine.send(`/api/comments/${id}`, "DELETE")
    this.#change(question, (comments) => comments.filter((comment) => comment.id !== id))
    void this.refresh(question)
  }

  /** Somebody should have a look at this one, and you need not see it any more. Throws if that did not work. */
  async report(question: string, id: string): Promise<void> {
    await this.#engine.send(`/api/comments/${id}/report`, "POST")
    this.#change(question, (comments) =>
      comments.map((comment) => (comment.id === id ? { ...comment, reported: true } : comment)),
    )
    void this.refresh(question)
  }

  #read(question: string, before?: string): Promise<CommentsResponse> {
    const query = before === undefined ? "" : `?${new URLSearchParams({ before })}`
    return this.#engine.read(`/api/comments/${question}${query}`)
  }

  #change(question: string, change: (comments: Shown[]) => Shown[]): void {
    const entry = this.#entry(question)
    // A reply that is still on its way may be from before this.
    entry.latest++
    const known = entry.now.get()
    entry.now.set({ ...known, comments: change(known.comments) })
  }

  #entry(question: string) {
    const nothing: Conversation = { state: "loading", comments: [], next: null }
    const entry = this.#questions.get(question) ?? { now: new Signal(nothing), latest: 0 }
    this.#questions.set(question, entry)
    return entry
  }
}

const isTooMuch = (error: unknown): boolean => error instanceof HttpError && error.status === 429

const without = (comments: Shown[], others: Comment[]): Shown[] =>
  comments.filter(({ id }) => !others.some((other) => other.id === id))

/** The newest ones are what the server says now. What is older stays the way it was, if it goes on from there. */
function join({ comments, next, incomplete }: CommentsResponse, known: Conversation): Conversation {
  const state = incomplete ? "partly" : "ready"
  const [others, last] = [without(known.comments, comments), comments.at(-1)]
  const sending = others.filter(({ sending }) => sending)
  const goesOn = next !== null && last !== undefined && others.length < known.comments.length
  const older = goesOn ? others.filter(({ at, sending }) => !sending && at <= last.at) : []
  return { state, comments: [...sending, ...comments, ...older], next: older.length > 0 ? known.next : next }
}

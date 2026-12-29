import type { PostingAskReply, PostingAskRequest, PostingState } from "../../shared/talk.ts"
import { Signal } from "../lib/signal.ts"
import type { Engine } from "./engine.ts"

/** Where somebody stands with writing posts from here: see PostingState in shared/talk.ts. */
export type Standing = PostingState["state"]

const ALL: readonly string[] = ["off", "sign-in", "ask", "ready"] satisfies Standing[]
/** Our server asks Bluesky where to send them, and waits up to ten seconds for that. */
const ASKING_MS = 20_000
/** And it tells Bluesky that a yes was taken back, for up to eight. */
const STOPPING_MS = 20_000

/**
 * Whether posts can be written on Bluesky from here, for whoever looks at this page. The whole page goes by this one
 * answer: where it is "off", there is no field and no button that could fail.
 */
export class Posting {
  readonly #engine: Engine
  /** "off" until the server has said otherwise, and again whenever it cannot be reached. */
  readonly now = new Signal<Standing>("off")
  /** Whether that is what the server said. Until then nobody knows, and the page only behaves as if it were off. */
  readonly known = new Signal(false)
  #latest = 0

  constructor(engine: Engine) {
    this.#engine = engine
  }

  /** Asks the server. Of two that are on their way, the later one counts. */
  async look(): Promise<void> {
    const mine = ++this.#latest
    const reply = await this.#engine.read<PostingState>("/api/posting", { forVisitors: true }).catch(() => null)
    if (mine !== this.#latest) return
    // A server that is newer than this page may know states that it does not.
    this.now.set(reply && ALL.includes(reply.state) ? reply.state : "off")
    this.known.set(reply !== null)
  }

  /**
   * What the page knew when it left for Bluesky, for the moment until the server has answered again. Whoever comes
   * back from there left from a field, and finds it again at once that way.
   */
  assume(state: Standing): void {
    if (!this.known.get()) this.now.set(state)
  }

  /** Where to go to say yes at Bluesky, which sends them `back` to this page. Throws if there is no answer. */
  ask(back: string): Promise<PostingAskReply> {
    return this.#engine.send("/api/posting/ask", "POST", { back } satisfies PostingAskRequest, ASKING_MS)
  }

  /** Takes the yes back. Throws if the server may not have heard of it. */
  async stop(): Promise<void> {
    await this.#engine.send("/api/posting/stop", "POST", {}, STOPPING_MS)
    await this.look()
  }
}

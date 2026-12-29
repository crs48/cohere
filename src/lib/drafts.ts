/**
 * What somebody is writing about a question, or as an answer to a post: one for each of them. It is kept with the tab,
 * so it is still there after a reload and after the way to Bluesky and back, and it is never on the server.
 */
export interface Draft {
  /**
   * What the server knows this one post by. Whoever sends the same again, because no reply came, gets the post that
   * there already is. So it stays with the draft until the post is there, whatever becomes of the text.
   */
  key: string
  text: string
  /** It has been sent, and nobody knows what became of it. The post may be on Bluesky. */
  tried?: true
}

const LETTERS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_-"

/** A name for one post that nobody could guess, and that no other post will ever have. */
export function newKey(): string {
  const random = crypto.getRandomValues(new Uint8Array(24))
  return Array.from(random, (byte) => LETTERS[byte % LETTERS.length]).join("")
}

/** A draft that nobody has written anything into yet. */
export const newDraft = (): Draft => ({ key: newKey(), text: "" })

type Kept = Pick<Storage, "getItem" | "setItem" | "removeItem" | "key" | "length">

const NAME = "cohere:say:"
const nameOf = (question: string, parent: string | null): string =>
  parent === null ? NAME + question : `${NAME}${question}:${parent}`

/**
 * Keeps drafts where the tab keeps things. A browser can refuse that, or have no room left. Then a draft lasts for as
 * long as the page is open, and everything else works as it does.
 */
export class Drafts {
  readonly #kept: () => Kept
  /** What could not be kept there, so that at least this page still has it. */
  readonly #here = new Map<string, Draft>()

  constructor(kept: () => Kept) {
    this.#kept = kept
  }

  /** What somebody was writing: about the question, or to the post that it answers. */
  of(question: string, parent: string | null = null): Draft | null {
    const name = nameOf(question, parent)
    try {
      const draft: unknown = JSON.parse(this.#kept().getItem(name) ?? "null")
      if (isDraft(draft)) return draft
    } catch {
      // Then it is only what this page remembers.
    }
    return this.#here.get(name) ?? null
  }

  /**
   * Keeps it, or drops it if nothing is written in it. One that has been sent stays even then, for its key: the next
   * text in that field must not become a second post beside one that may have gone through.
   */
  keep(question: string, parent: string | null, draft: Draft): void {
    if (draft.text === "" && !draft.tried) {
      this.drop(question, parent)
      return
    }
    const name = nameOf(question, parent)
    try {
      this.#kept().setItem(name, JSON.stringify(draft))
      this.#here.delete(name)
    } catch {
      // Then it stays for as long as the page is open.
      this.#here.set(name, draft)
    }
  }

  /** The post is there, or they have thrown it away. */
  drop(question: string, parent: string | null): void {
    const name = nameOf(question, parent)
    this.#here.delete(name)
    try {
      this.#kept().removeItem(name)
    } catch {
      // Then there was nothing kept either.
    }
  }

  /** Whether anything is kept at all. It would stay behind if the page went to another address. */
  any(): boolean {
    if (this.#here.size > 0) return true
    try {
      const kept = this.#kept()
      return Array.from({ length: kept.length }, (_, at) => kept.key(at)).some((name) => name?.startsWith(NAME))
    } catch {
      return false
    }
  }
}

/** The drafts of this tab. */
export const drafts = new Drafts(() => sessionStorage)

function isDraft(draft: unknown): draft is Draft {
  const { key, text, tried } = (draft ?? {}) as Partial<Record<keyof Draft, unknown>>
  const isKey = typeof key === "string" && /^[\w-]{16,64}$/.test(key)
  return isKey && typeof text === "string" && (tried === undefined || tried === true)
}

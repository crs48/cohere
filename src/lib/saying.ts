import { useLayoutEffect, useRef, useState } from "react"
import { allowing } from "@/lib/allowing"
import { composerFor, postOn, textForBluesky } from "@/lib/bluesky"
import { type Draft, drafts, newDraft, newKey } from "@/lib/drafts"
import { roomFor } from "@/lib/letters"
import { notify } from "@/lib/notice"
import { asking } from "@/lib/signin"
import type { Place } from "@/lib/talking"
import { isUnknown, OFFLINE, troubleWith, withoutAnswer } from "@/lib/trouble"
import { conversations, posting, usePostingOff } from "@/sync/client"
import { HttpError } from "@/sync/engine"
import { says } from "@/sync/written"
import type { Post } from "../../shared/talk.ts"

/** What somebody is writing in one field, and what becomes of it when they send it. */
export interface Saying {
  text: string
  /** The server has confirmed that this draft can only be finished on Bluesky. */
  off: boolean
  write: (text: string) => void
  /** How many more letters fit. Below zero, so many have to go. */
  room: number
  /** There is something to send, and it is not too long. */
  isFit: boolean
  /** It is on its way. */
  isBusy: boolean
  /** Why the last try came to nothing, in words, or nothing. */
  problem: string
  /**
   * Sends it, or leads to what has to happen first: signing in, or saying yes at Bluesky. Nothing is ever sent without
   * this being called. Returns the post once it is there and the field is empty again.
   */
  send: () => Promise<Post | null>
}

/** The address of a post on Bluesky, for the message that says it is there. */
const open = (uri: string) => ({
  label: "Open",
  run: () => void window.open(postOn(uri), "_blank", "noopener,noreferrer"),
})

/**
 * The server says that nobody can write from here after all. The page finds out, and offers the way to Bluesky
 * instead. Their text goes along if it is a post about the question: an answer can only be written over there.
 */
export function turnedOff({ question, parent }: Place): void {
  void posting.look()
  const text = drafts.of(question, parent)?.text ?? ""
  const way = parent === null ? composerFor(question, text) : postOn(parent)
  notify("You can’t post from here right now.", {
    label: "Write it on Bluesky",
    run: () => void window.open(way, "_blank", "noopener,noreferrer"),
  })
}

/**
 * Keeps what somebody writes about a question, or to a post, and sends it when they say so. The draft is kept with the
 * tab from the first letter on, so nothing that happens to the page takes it away.
 */
export function useSaying(place: Place): Saying {
  const { question, parent } = place
  const off = usePostingOff()
  const here = useRef(false)
  useLayoutEffect(() => {
    here.current = true
    return () => {
      here.current = false
    }
  }, [])
  const [draft, setDraft] = useState<Draft>(() => drafts.of(question, parent) ?? newDraft())
  const [isBusy, setBusy] = useState(false)
  const [problem, setProblem] = useState("")
  const keep = (next: Draft) => {
    drafts.keep(question, parent, next)
    setDraft(next)
  }
  // Only the handoff to Bluesky needs the link in the text. A post sent here carries a card.
  const room = roomFor(off && parent === null ? textForBluesky(question, draft.text) : draft.text)
  const isFit = draft.text.trim() !== "" && room >= 0

  const send = async (): Promise<Post | null> => {
    if (isBusy || !isFit) return null
    setProblem("")
    // The field is available immediately, even if the first check was slow or the connection failed.
    if (!posting.known.get()) {
      if (!navigator.onLine) {
        setProblem(OFFLINE)
        return null
      }
      setBusy(true)
      await posting.look()
      setBusy(false)
      if (!here.current) return null
      if (!posting.known.get()) {
        setProblem("Couldn’t check posting permission. Try again.")
        return null
      }
    }
    const standing = posting.now.get()
    if (standing === "sign-in") asking.set({ say: place })
    if (standing === "ask") allowing.set(place)
    if (standing !== "ready") return null
    // A post is never kept to go out later by itself. Whoever is offline sends it again when they are not.
    if (!navigator.onLine) {
      setProblem(OFFLINE)
      return null
    }
    const { key, text } = draft
    const wasTried = draft.tried === true
    const untried: Draft = wasTried ? draft : { key, text }
    // From here on nobody knows whether the post is there until the server says so, and the tab can go at any time.
    keep({ key, text, tried: true })
    setBusy(true)
    try {
      const request = { key, text, ...(parent !== null && { parent }), lang: navigator.language }
      const reply = await conversations.write(question, request, wasTried)
      if ("post" in reply) {
        // An earlier try with this key may have gone through with what the text was then.
        const isIt = !wasTried || says(reply.post, text)
        keep(isIt ? newDraft() : { key: newKey(), text })
        if (isIt) notify("Posted. It’s on Bluesky as well.", open(reply.post.uri))
        else notify("Your first try had gone through. It’s posted as it was then, and what you changed is still here.")
        return isIt ? reply.post : null
      }
      // This time nothing was written, and the server said so, unless it could not tell either.
      if (reply.problem !== "unreachable") keep(untried)
      if (reply.problem === "ask") {
        void posting.look()
        allowing.set(place)
      } else if (reply.problem === "off") turnedOff(place)
      else setProblem(troubleWith(reply.problem, { ...reply, isReply: parent !== null }))
    } catch (error) {
      if (!isUnknown(error)) keep(untried)
      if (error instanceof HttpError && error.status === 401) {
        // They were signed out in the meantime. What they wrote waits for them, like a visitor's.
        void posting.look()
        asking.set({ say: place })
      } else setProblem(withoutAnswer(error, navigator.onLine))
    } finally {
      setBusy(false)
    }
    return null
  }

  return {
    off,
    text: draft.text,
    write: (text) => {
      keep({ ...draft, text })
      setProblem("")
    },
    room,
    isFit,
    isBusy,
    problem,
    send,
  }
}

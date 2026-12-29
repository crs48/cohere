import { AlertDialog } from "@base-ui/react/alert-dialog"
import { ArrowUpRight } from "lucide-react"
import { useLayoutEffect, useRef, useState } from "react"
import { Out } from "@/components/out"
import { Button } from "@/components/ui/button"
import { allowing, keepPlace } from "@/lib/allowing"
import { composerFor, postOn } from "@/lib/bluesky"
import { drafts } from "@/lib/drafts"
import { type Look, useComing } from "@/lib/presence"
import { turnedOff } from "@/lib/saying"
import { useSignal } from "@/lib/signal"
import { asking } from "@/lib/signin"
import type { Place } from "@/lib/talking"
import { posting } from "@/sync/client"
import { HttpError } from "@/sync/engine"

const VEIL: Look = { opacity: (out) => 1 - out }
const CARD: Look = {
  opacity: (out) => 1 - out,
  transform: (out) => `translateY(${out * 8}px) scale(${1 - out * 0.03})`,
}
/** With very large letters, a button can take more than one line. */
const ACT = "h-auto min-h-11 max-w-full px-4 py-1.5 text-md whitespace-normal lg:min-h-8 lg:px-3 lg:text-2sm"

const close = () => allowing.set(null)

/**
 * Says what Bluesky is about to ask, before it does: whether Cohere may write posts for somebody. It comes up the first
 * time they send one from here, and again if their yes has been taken back or has run out.
 */
export function AllowPosting() {
  const place = useSignal(allowing)
  return (
    <AlertDialog.Root open={place !== null} onOpenChange={(open) => !open && close()}>
      <AlertDialog.Portal>
        <Card place={place} />
      </AlertDialog.Portal>
    </AlertDialog.Root>
  )
}

function Card({ place }: { place: Place | null }) {
  const shown = place !== null
  // On its way out it still says the same.
  const last = useRef(place)
  if (shown) last.current = place
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState("")
  const [veil, card, main] = [
    useRef<HTMLDivElement>(null),
    useRef<HTMLDivElement>(null),
    useRef<HTMLButtonElement>(null),
  ]
  useComing(shown, veil, VEIL)
  useComing(shown, card, CARD)
  // The focus goes back to the field that they were writing in, where their text still is.
  const before = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (shown) before.current = document.activeElement
    else if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true })
  }, [shown])

  const go = async () => {
    const from = last.current
    if (busy || !from) return
    setBusy(true)
    setProblem("")
    try {
      const reply = await posting.ask(location.pathname + location.search)
      if ("url" in reply) {
        keepPlace(from)
        location.assign(reply.url)
        // The other page takes a moment, and until then the button stays busy. Whoever comes back can use it again.
        await new Promise((done) => setTimeout(done, 5_000))
      } else if (reply.problem === "off") {
        close()
        turnedOff(from)
      } else setProblem("Bluesky isn’t answering. Try again in a moment.")
    } catch (error) {
      const status = error instanceof HttpError ? error.status : 0
      if (status === 401) {
        // They were signed out in the meantime, so that comes first.
        close()
        void posting.look()
        asking.set({ say: from })
      } else if (status === 429) setProblem("That’s a lot of tries in a row. Wait a few minutes, then try again.")
      else setProblem("That didn’t work. Check your connection and try again.")
    }
    setBusy(false)
  }

  const { question = "", parent = null } = last.current ?? {}
  // An answer can only be written where the post is. A post about the question takes along what they wrote here.
  const way = parent === null ? composerFor(question, drafts.of(question)?.text) : postOn(parent)
  return (
    <>
      <AlertDialog.Backdrop ref={veil} className="veil" />
      <AlertDialog.Popup
        ref={card}
        initialFocus={main}
        // By then the focus is where it was, unless that has gone.
        finalFocus={() => !before.current?.isConnected}
        className="floating fixed top-1/2 left-1/2 z-50 max-h-[calc(100dvh-1.5rem)] w-[min(24rem,calc(100vw-1.5rem))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-xl p-5 outline-none"
      >
        <AlertDialog.Title className="text-base font-semibold lg:text-md">Let Cohere post for you?</AlertDialog.Title>
        <AlertDialog.Description className="mt-1.5 text-sm text-pretty wrap-anywhere text-muted-foreground lg:text-2sm">
          Bluesky asks you once whether Cohere may write posts for you. That is all it allows: Cohere can’t read your
          messages, follow anybody, or change or delete anything. You can take it back at any time under You.
        </AlertDialog.Description>
        <p role="alert" className={problem ? "mt-3 text-sm text-pretty text-destructive lg:text-2sm" : undefined}>
          {problem}
        </p>
        <div className="mt-5 flex flex-col-reverse gap-2 lg:flex-row lg:justify-end">
          <AlertDialog.Close render={<Button variant="outline" size="lg" className={ACT} />}>Not now</AlertDialog.Close>
          <Button ref={main} size="lg" className={ACT} disabled={busy} onClick={go}>
            {busy ? "Going to Bluesky…" : "Continue at Bluesky"}
          </Button>
        </div>
        <p className="mt-4 text-center text-sm text-muted-foreground lg:mt-3 lg:text-right lg:text-xs">
          <Out href={way} className="post-act say-out" onClick={close}>
            <span>Write it on Bluesky instead</span>
            <ArrowUpRight strokeWidth={1.75} aria-hidden />
          </Out>
        </p>
      </AlertDialog.Popup>
    </>
  )
}

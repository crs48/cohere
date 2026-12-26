import { Dialog } from "@base-ui/react/dialog"
import { ArrowRight, ArrowUpRight, MessageCircle, X } from "lucide-react"
import { Fragment, useEffect, useLayoutEffect, useRef } from "react"
import { Chip, Cited, Everything, Part, Sides, Unknown } from "@/components/background"
import { Keys } from "@/components/kbd"
import { Out } from "@/components/talk"
import { Button } from "@/components/ui/button"
import { focusOn } from "@/lib/answering"
import { composerFor } from "@/lib/bluesky"
import { plain } from "@/lib/citing"
import { play, still } from "@/lib/motion"
import { say } from "@/lib/notice"
import { plural } from "@/lib/numbers"
import { depthOf, placeOf } from "@/lib/parts"
import { close, isSheet, type Peek as Peeking, peek } from "@/lib/peek"
import { type Look, useComing, usePresence } from "@/lib/presence"
import { usePullDown } from "@/lib/pull-down"
import { cover, Link, usePlace } from "@/lib/router"
import { useSignal } from "@/lib/signal"
import { useBackground, useQuestion, useView } from "@/sync/client"

/** What there is to know about a question, beside the question. When it comes and goes is told in src/lib/peek.ts. */
export function Peek() {
  const now = useSignal(peek)
  const { key } = usePlace()
  // biome-ignore lint/correctness/useExhaustiveDependencies: on another page, that question is not there any more
  useEffect(() => close, [key])
  const sheet = now !== null && isSheet(now)
  return (
    <>
      <Card now={sheet ? null : now} />
      <Sheet id={sheet ? now.id : null} />
    </>
  )
}

/** Between the card and the edge of the screen, and between the card and its question, in pixels. */
const MARGIN = 8
const GAP = 6
/** From one question to the next, the card goes along. Any further, in pixels, and it is there at once. */
const BESIDE = 160

interface Spot {
  left: number
  top: number
  isAbove: boolean
}

function Card({ now }: { now: Peeking | null }) {
  // On its way out it is still about the same.
  const last = useRef(now)
  if (now) last.current = now
  const { id = "", by } = last.current ?? {}
  const { state, background } = useBackground(id)
  const [place, card] = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)]
  const spot = useRef<Spot>(null)

  // It has to have its place before it comes up, so this is first.
  // biome-ignore lint/correctness/useExhaustiveDependencies: with other words in it, it is higher or lower
  useLayoutEffect(() => {
    const question = now && placeOf(now.id)
    if (now && !question) close()
    if (!question || !place.current || !card.current) return
    const before = spot.current
    spot.current = findPlace(question, card.current)
    const { left, top, isAbove } = spot.current
    Object.assign(place.current.style, { left: `${left}px`, top: `${top}px` })
    place.current.toggleAttribute("data-above", isAbove)
    still(place.current)
    if (!before) return
    const [x, y] = [before.left - left, before.top - top]
    if (before.isAbove === isAbove && Math.hypot(x, y) < BESIDE)
      play(place.current, { transform: (left) => `translate(${x * left}px, ${y * left}px)` }, "swift")
    else play(card.current, { opacity: (left) => 1 - left }, "swift")
  }, [now, state])

  const look: Look = {
    opacity: (out) => 1 - out,
    // It comes out of its question.
    transform: (out) => `translateY(${out * (spot.current?.isAbove ? 8 : -8)}px) scale(${1 - out * 0.02})`,
  }
  const present = usePresence(now !== null, card, look)
  useLayoutEffect(() => {
    if (!present) spot.current = null
  }, [present])

  // Whoever listens to the page has to be told, because it has not come up where they are.
  const spoken = now?.by === "keys" ? background : undefined
  useEffect(() => {
    if (spoken) say(plain(`${spoken.about} Why people agree: ${spoken.agree} Why people disagree: ${spoken.disagree}`))
  }, [spoken])
  // The focus goes back to the question if it was in here.
  const shown = now !== null
  useLayoutEffect(() => {
    const question = placeOf(last.current?.id ?? "")
    if (!shown && question && document.activeElement?.closest(".peek")) focusOn(question)
  }, [shown])

  if (!present) return null
  return (
    <div ref={place} className="peek" inert={!shown}>
      <aside ref={card} aria-label="Background" className="floating" data-by={by}>
        {background ? (
          // A browser that translates the page takes the words apart. So those of another question are not put into them.
          <Fragment key={id}>
            <p className="about">
              <Cited text={background.about} links={background.links} />
            </p>
            <Sides background={background} />
            <Part title="Where it comes from">
              <p>
                <Cited text={background.origin} links={background.links} />
              </p>
            </Part>
          </Fragment>
        ) : (
          <Unknown state={state} />
        )}
        {background && (
          <div className="peek-links">
            {background.links.slice(0, 4).map((source) => (
              <Chip key={source.url} source={source} />
            ))}
          </div>
        )}
        <div className="peek-foot">
          <p>{background && "Researched and written by AI. It can be wrong."}</p>
          <More id={id} />
        </div>
      </aside>
    </div>
  )
}

/**
 * Above the question, because whoever goes through a list goes down. Without enough room there, it is below. The
 * question itself and its answers are never covered.
 */
function findPlace(question: HTMLElement, card: HTMLElement): Spot {
  card.style.removeProperty("max-height")
  const { offsetWidth: width, offsetHeight: height } = card
  // Once it has got there, if the list is still on its way.
  const top = depthOf(question) - scrollY
  const bottom = top + question.offsetHeight
  const room = { above: top - GAP - MARGIN, below: innerHeight - bottom - GAP - MARGIN }
  const isAbove = room.above >= height || (room.below < height && room.above > room.below)
  const high = Math.min(height, Math.max(isAbove ? room.above : room.below, 120))
  if (high < height) card.style.maxHeight = `${high}px`
  const words = question.querySelector("h3")?.getBoundingClientRect() ?? question.getBoundingClientRect()
  // Its words begin where those of the question do.
  const inset = Number.parseFloat(getComputedStyle(card).paddingLeft)
  const left = Math.max(MARGIN, Math.min(words.left - inset, innerWidth - width - MARGIN))
  // The gap is a part of it, so that a mouse on its way there does not leave.
  return { left, top: isAbove ? top - GAP - high : bottom, isAbove }
}

/** The way to everything else about a question, and to what people say about it. */
function More({ id }: { id: string }) {
  const { posts } = useView(id)
  return (
    <span className="-mr-2 ml-auto flex flex-none items-center gap-1">
      {posts > 0 && (
        <Link to={`/q/${id}#talk`} className="chip-link">
          <MessageCircle strokeWidth={1.75} aria-hidden />
          <span>{plural(posts, "post")}</span>
        </Link>
      )}
      <Link to={`/q/${id}`} className="chip-link" data-plain>
        More
        <Keys of={["O"]} className="max-lg:hidden pointer-coarse:hidden" />
      </Link>
    </span>
  )
}

const ON = "mt-4 -mb-1 flex min-h-11 items-center gap-2 text-sm font-medium outline-none"
const ICON = "size-4.5 text-muted-foreground"
const ARROW = "ml-auto size-4 text-muted-foreground"

const VEIL: Look = { opacity: (out) => 1 - out }
const SHEET: Look = { transform: (out) => `translateY(${out * 100}%)` }

/** On a small screen, all of it comes up from below. */
function Sheet({ id }: { id: string | null }) {
  const shown = id !== null
  useEffect(() => (shown ? cover(close) : undefined), [shown])
  return (
    <Dialog.Root open={shown} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Pages id={id} />
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Pages({ id }: { id: string | null }) {
  const [veil, sheet] = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)]
  const shown = id !== null
  const last = useRef(id)
  if (shown) last.current = id
  const about = last.current ?? ""
  const question = useQuestion(about)
  const { posts } = useView(about)
  const from = usePullDown({ sheet, veil, shown, close })
  const way = { coming: "glide", going: "swift", from } as const
  useComing(shown, veil, VEIL, way)
  useComing(shown, sheet, SHEET, way)
  return (
    <>
      <Dialog.Backdrop ref={veil} className="veil" />
      <Dialog.Popup ref={sheet} initialFocus={sheet} className="floating sheet">
        <Dialog.Title className="pr-10 text-lg leading-6 font-semibold text-pretty">{question?.body}</Dialog.Title>
        <Dialog.Close
          render={<Button variant="ghost" size="icon-lg" aria-label="Close" />}
          className="absolute top-2.5 right-2.5 size-11 text-muted-foreground"
        >
          <X className="size-5" strokeWidth={1.75} />
        </Dialog.Close>
        <Everything key={about} id={about} className="mt-3" />
        {/* Without any there is nothing to read, so it goes right to where somebody can write the first one. */}
        {posts > 0 ? (
          <Link to={`/q/${about}#talk`} className={ON}>
            <MessageCircle className={ICON} strokeWidth={1.75} aria-hidden />
            <span>{`${plural(posts, "post")} on Bluesky`}</span>
            <ArrowRight className={ARROW} strokeWidth={1.75} aria-hidden />
          </Link>
        ) : (
          <Out href={composerFor(about)} className={ON}>
            <MessageCircle className={ICON} strokeWidth={1.75} aria-hidden />
            <span>Talk about it on Bluesky</span>
            <ArrowUpRight className={ARROW} strokeWidth={1.75} aria-hidden />
          </Out>
        )}
      </Dialog.Popup>
    </>
  )
}

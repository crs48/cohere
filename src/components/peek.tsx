import { Dialog } from "@base-ui/react/dialog"
import { ArrowRight, ArrowUpRight, MessageCircle, X } from "lucide-react"
import { type MouseEvent, useEffect, useLayoutEffect, useRef } from "react"
import { Everything, From, Part, Sides, Unknown, whyUnknown } from "@/components/background"
import { Keys } from "@/components/kbd"
import { Out } from "@/components/out"
import { Button } from "@/components/ui/button"
import { composerFor } from "@/lib/bluesky"
import { plain } from "@/lib/citing"
import { isWide } from "@/lib/cursor"
import { play, still } from "@/lib/motion"
import { say } from "@/lib/notice"
import { plural } from "@/lib/numbers"
import { depthOf, placeOf } from "@/lib/parts"
import { close, isAsked, isSheet, type Peek as Peeking, peek } from "@/lib/peek"
import { type Look, useComing, usePresence } from "@/lib/presence"
import { usePullDown } from "@/lib/pull-down"
import { cover, Link, usePlace } from "@/lib/router"
import { useSignal } from "@/lib/signal"
import { talkAbout } from "@/lib/talking"
import { useBackground, usePosting, useQuestion, useView } from "@/sync/client"
import type { Background } from "../../shared/background.ts"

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

/** Between the card and the edges of the window, and between the card and its question, in pixels. */
const MARGIN = 8
const GAP = 6
/** Wide rather than high, so that there is room for all of it, and that it covers only a few questions. In pixels. */
const WIDEST = 960
/** From one question to the next, the card goes along. Any further, in pixels, and it is there at once. */
const BESIDE = 160

interface Spot {
  left: number
  top: number
  isAbove: boolean
  /** There is no room beside its question, so it covers some of it. */
  covers?: true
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
    spot.current = findPlace(question, place.current, card.current)
    const { left, top, isAbove, covers } = spot.current
    // Nobody has asked for it, and it would lie over the very words that they are reading.
    if (covers && !isAsked(now)) close()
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

  // Whoever listens to the page has to be told what they have asked for, because it has not come up where they are.
  const aloud = now === null || !isAsked(now) ? "" : background ? inShort(background) : whyUnknown(state)
  useEffect(() => {
    if (aloud) say(aloud)
  }, [aloud])

  if (!present) return null
  return (
    <div ref={place} className="peek">
      <aside ref={card} aria-label="Background" className="floating" data-by={by}>
        {/* A browser that translates the page takes the words apart. So those of another question are not put into them. */}
        {background ? <Summary key={id} id={id} background={background} /> : <Unknown state={state} />}
      </aside>
    </div>
  )
}

const inShort = ({ about, agree, disagree }: Background): string =>
  plain(`${about} Why people agree: ${agree} Why people disagree: ${disagree}`)

/** Nobody can press anything on the card, so the numbers that lead to the sources are left out, and those are named. */
function Summary({ id, background }: { id: string; background: Background }) {
  const { about, agree, disagree, origin, links } = background
  const { posts } = useView(id)
  return (
    <>
      <p className="about">{plain(about)}</p>
      <div className="columns">
        <Sides background={{ ...background, agree: plain(agree), disagree: plain(disagree) }} />
        <Part title="Where it comes from" className="origin">
          <p>{plain(origin)}</p>
        </Part>
      </div>
      <footer>
        <From links={links} />
        <div className="foot">
          <p>Researched and written by AI. It can be wrong.</p>
          {/* In a narrow window, a click on a question only shows its answers at first. */}
          <p className="max-lg:hidden">
            Click or press <Keys of={["O"]} /> for all of it
            {posts > 0 && ` and ${plural(posts, "post")} on Bluesky`}
          </p>
        </div>
      </footer>
    </>
  )
}

/** What the card leaves out if the window is so low that there is no room for all of it: the sources first. */
const LESS = ["", "from", "origin"]

/**
 * Above the question, because whoever goes through a list goes down. Without enough room there, it is below. Whatever
 * is on the card can be seen at once. The mouse goes right through it, so nobody could scroll there.
 */
function findPlace(question: HTMLElement, place: HTMLElement, card: HTMLElement): Spot {
  const words = question.querySelector("h3")?.getBoundingClientRect() ?? question.getBoundingClientRect()
  // Its words begin where those of the question do.
  const left = Math.max(MARGIN, words.left - Number.parseFloat(getComputedStyle(card).paddingLeft))
  place.style.width = `${Math.min(WIDEST, innerWidth - left - 2 * MARGIN)}px`
  // Once it has got there, if the list is still on its way.
  const top = depthOf(question) - scrollY
  const bottom = top + question.offsetHeight
  const room = { above: top - GAP - MARGIN, below: innerHeight - bottom - GAP - MARGIN }
  for (const less of LESS) {
    card.dataset.without = less
    const height = card.offsetHeight
    if (height <= room.above) return { left, top: top - GAP - height, isAbove: true }
    if (height <= room.below) return { left, top: bottom + GAP, isAbove: false }
  }
  const isAbove = room.above > room.below
  return { left, top: isAbove ? MARGIN : innerHeight - card.offsetHeight - MARGIN, isAbove, covers: true }
}

const ON = "mt-4 -mb-1 flex min-h-11 items-center gap-2 text-sm font-medium outline-none"
const ICON = "size-4.5 text-muted-foreground"
const ARROW = "ml-auto size-4 text-muted-foreground"

const VEIL: Look = { opacity: (out) => 1 - out }
const SHEET: Look = { transform: (out) => `translateY(${out * 100}%)` }
const CARD: Look = {
  opacity: (out) => 1 - out,
  transform: (out) => `translateY(${out * 8}px) scale(${1 - out * 0.03})`,
}

/** What has the focus. Safari does not put it on a button that is pressed, but leaves it on the page as a whole. */
const whereFrom = (id: string): Element | null =>
  (document.activeElement?.matches("body, main") && placeOf(id)?.querySelector("[data-sign=background]")) ||
  document.activeElement

/** For a finger, all of it comes up from below. */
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
  const canPost = usePosting() !== "off"
  // In a new tab it is an address like any other. Here it also says what they came for.
  const leadTo = (event: MouseEvent) => {
    if (event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return
    event.preventDefault()
    talkAbout(about)
  }
  // On a large screen it is in the middle, and has not come from below.
  const wide = isWide()
  const from = usePullDown({ sheet, veil, shown: shown && !wide, close })
  const way = wide ? {} : ({ coming: "glide", going: "swift", from } as const)
  useComing(shown, veil, VEIL, way)
  useComing(shown, sheet, wide ? CARD : SHEET, way)
  const before = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (shown) before.current = whereFrom(id)
    else if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true })
  }, [shown, id])
  return (
    <>
      <Dialog.Backdrop ref={veil} className="veil" />
      {/* By then the focus is where it was, unless a link has led to another page, which takes care of it by itself. */}
      <Dialog.Popup ref={sheet} initialFocus={sheet} finalFocus={false} className="floating sheet" data-wide>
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
        ) : canPost ? (
          // That is the field on the question's own page, which takes the focus once it is there.
          <Link to={`/q/${about}#talk`} className={ON} onClick={leadTo}>
            <MessageCircle className={ICON} strokeWidth={1.75} aria-hidden />
            <span>Talk about it</span>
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

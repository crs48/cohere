import { type FormEvent, useEffect, useId, useRef, useState } from "react"
import { flushSync } from "react-dom"
import { Column, Header, PAGE_TITLE, PageTitle, Title } from "@/components/chrome"
import { SkeletonRows } from "@/components/question-list"
import { ReportedCard } from "@/components/reported-card"
import { ReviewCard } from "@/components/review-card"
import { ReviewProposals } from "@/components/review-proposals"
import { SignedOut } from "@/components/signed-out"
import { Button } from "@/components/ui/button"
import { useMakingRoom } from "@/lib/making-room"
import { plural } from "@/lib/numbers"
import { forgetKey, mayReview, queue, refresh, reviewAccess, trouble } from "@/lib/review"
import { Link } from "@/lib/router"
import { useSignal } from "@/lib/signal"
import { useTitle } from "@/lib/title"
import { cn } from "@/lib/utils"
import { store, useConnection, useSubject } from "@/sync/client"
import type { Question } from "../../shared/protocol.ts"
import type { Reported } from "../../shared/review.ts"

/** Each of them comes with every topic to pick from, so not too many at a time. */
const BATCH = 10
/** Nobody tells this page when somebody reports a post, so it asks. */
const AGAIN_MS = 60_000

/** For the owners only: what people have asked, to edit, to join with others or to turn down, and what was reported. */
export function Review() {
  const access = useSignal(reviewAccess)
  useTitle("Review")
  return (
    <>
      {/* The list has a heading of its own, and a page has only one. */}
      <Header title={mayReview(access) ? <p className="font-medium">Review</p> : <Title>Review</Title>} />
      <Column>
        <div className="lg:max-w-2xl lg:pt-9">
          {access === "checking" && <SkeletonRows />}
          {access === "locked" && <KeyForm />}
          {access === "restricted" && <ReviewersOnly />}
          {mayReview(access) && <Queue key={access} withKey={access === "key"} />}
        </div>
      </Column>
    </>
  )
}

function ReviewersOnly() {
  const { signedOut } = useConnection()
  if (!store.who || signedOut)
    return <SignedOut title="Sign in to review">Use the Bluesky account you review with.</SignedOut>
  return (
    <div className="px-5">
      <PageTitle>Review</PageTitle>
      <p className="mt-1 text-sm text-muted-foreground">This account can’t review submissions.</p>
    </div>
  )
}

function KeyForm() {
  const problem = useSignal(trouble)
  const [busy, setBusy] = useState(false)
  const input = useRef<HTMLInputElement>(null)
  const id = useId()
  // What went wrong here is of no interest to somebody who comes back later.
  useEffect(() => () => trouble.set(null), [])

  const submit = async (event: FormEvent) => {
    event.preventDefault()
    const key = input.current!.value.trim()
    if (busy) return
    if (!key) return input.current!.focus()
    setBusy(true)
    await refresh(key)
    setBusy(false)
    if (mayReview(reviewAccess.get())) toTheTop()
  }

  return (
    <form onSubmit={submit} data-rise className="px-5 pt-1 pb-6" noValidate>
      <PageTitle>Review</PageTitle>
      <p className="mt-1 mb-5 text-sm text-pretty text-muted-foreground">
        Review questions sent directly to Cohere, public proposals where available, and posts that somebody has
        reported.
      </p>
      <label htmlFor={id} className="mb-1.5 block text-sm font-medium">
        Key
      </label>
      <input
        ref={input}
        id={id}
        type="password"
        autoComplete="current-password"
        aria-invalid={problem !== null || undefined}
        aria-describedby={`${id}-problem`}
        className="h-11 w-full rounded-xl bg-raised px-3.5 text-base shadow-(--raised-edge) outline-none focus-visible:ring-2 focus-visible:ring-ring-soft aria-invalid:ring-1 aria-invalid:ring-destructive lg:h-9 lg:rounded-lg lg:text-sm"
      />
      <p id={`${id}-problem`} role="alert" className="mt-1.5 min-h-5 text-2sm text-destructive">
        {!busy && problem}
      </p>
      <Button type="submit" size="lg" className="mt-2 h-12 w-full text-base lg:h-8 lg:w-auto lg:px-3 lg:text-2sm">
        {busy ? "One moment…" : "Open"}
      </Button>
    </form>
  )
}

const Intro = ({ children, className }: { children: string; className?: string }) => (
  <p className={cn("text-sm text-pretty text-muted-foreground", className)}>{children}</p>
)

function aboutQuestions(total: number): string {
  if (total > 0)
    return `${plural(total, "question")} waiting${total > 1 ? ", the oldest first" : ""}. You can change the words. Then whoever asked is told, and can answer it again.`
  if (store.review) return "No questions waiting. New submissions show up here by themselves."
  return "New questions go live at once, because the server is set up that way."
}

/** The form and the list take each other's place. Whoever uses the keyboard goes on from the top. */
const toTheTop = () => document.querySelector("main")?.focus({ preventScroll: true })

/**
 * New ones join at the end. One that somebody else has just dealt with stays where it is, or the next one would slip
 * under your finger. If you decide about it as well, you hear that it is done.
 */
function useCards<T>(idOf: (card: T) => string, waiting: T[] = []) {
  const [cards, setCards] = useState(waiting)
  // Whatever there is news about stays in its place as well: in a map, only what it says there changes.
  const latest = [...new Map([...cards, ...waiting].map((card) => [idOf(card), card])).values()]
  if (latest.some((card, at) => card !== cards[at])) setCards(latest)
  /** The focus goes on to the next one that is left. */
  const remove = (isDone: (id: string) => boolean) => {
    const at = cards.findIndex((card) => isDone(idOf(card)))
    const next = cards.slice(at + 1).find((card) => !isDone(idOf(card))) ?? cards[at - 1]
    flushSync(() => setCards((cards) => cards.filter((card) => !isDone(idOf(card)))))
    const place = next && document.getElementById(idOf(next))
    ;(place ?? document.querySelector<HTMLElement>("main h1"))?.focus()
  }
  return [cards, setCards, remove] as const
}

const idOf = ({ id }: Question): string => id
const uriOf = ({ uri }: Reported): string => uri

function Queue({ withKey }: { withKey: boolean }) {
  const catalogue = useSubject("catalogue")
  const { online } = useConnection()
  const known = useSignal(queue)
  const problem = useSignal(trouble)
  const [cards, setCards, remove] = useCards(idOf, known?.waiting)
  const [reported, setReported, removeReported] = useCards(uriOf, known?.reported)
  const [shown, setShown] = useState(BATCH)
  const [list, talk] = [useRef<HTMLOListElement>(null), useRef<HTMLOListElement>(null)]
  useMakingRoom(list)
  useMakingRoom(talk)

  // Whoever asks something, or decides about it, sets off a small change that every page hears of.
  // biome-ignore lint/correctness/useExhaustiveDependencies: again whenever something has changed
  useEffect(() => void refresh(), [catalogue, online])
  // When you arrive, or come back later, the list is the way it is by then.
  // biome-ignore lint/correctness/useExhaustiveDependencies: what sets the cards is always the same
  useEffect(() => {
    const begin = async () => {
      if (document.hidden) return
      await refresh()
      setCards(queue.get()?.waiting ?? [])
      setReported(queue.get()?.reported ?? [])
    }
    void begin()
    const timer = setInterval(() => !document.hidden && void refresh(), AGAIN_MS)
    document.addEventListener("visibilitychange", begin)
    return () => {
      clearInterval(timer)
      document.removeEventListener("visibilitychange", begin)
    }
  }, [])

  return (
    <>
      <div data-rise className="px-5 pt-1 pb-5">
        <h1 tabIndex={-1} className={cn(PAGE_TITLE, "mb-1 outline-none lg:sr-only")}>
          To review
        </h1>
        <p className="text-sm text-pretty text-muted-foreground">
          Edit feed priority on any{" "}
          <Link to="/?show=all" className="underline">
            published question
          </Link>
          .
        </p>
        {problem && (
          <p role="alert" className="mb-1 text-sm text-destructive">
            {problem}{" "}
            <button type="button" className="font-medium underline" onClick={() => refresh()}>
              Try again
            </button>
          </p>
        )}
      </div>
      {!known && !problem && <SkeletonRows />}
      {/* Everybody may still be able to see these, so they come first. */}
      {reported.length > 0 && (
        <section className="pb-3">
          <h2 className="section-title">Reported posts</h2>
          <Intro className="px-5 pt-1 pb-3.5">
            {reported.length === 1
              ? "Somebody thinks that this one should not be here. May it stay?"
              : "Somebody thinks that these should not be here. May they stay?"}
          </Intro>
          <ol ref={talk}>
            {reported.map((card) => (
              <ReportedCard key={card.uri} reported={card} onDone={removeReported} />
            ))}
          </ol>
        </section>
      )}
      {known?.openProposals !== undefined && <ReviewProposals total={known.openProposals} />}
      {known && (
        <>
          <h2 className="section-title">Direct submissions</h2>
          <Intro className="px-5 pt-1 pb-4">{aboutQuestions(known.total)}</Intro>
        </>
      )}
      <ol ref={list}>
        {cards.slice(0, shown).map((question) => (
          <ReviewCard key={question.id} question={question} onDone={() => remove((id) => id === question.id)} />
        ))}
      </ol>
      <div className="px-5 pt-1 pb-6">
        {cards.length > shown && (
          <Button
            variant="outline"
            size="lg"
            className="mb-4 h-11 w-full lg:h-9"
            onClick={() => setShown(shown + BATCH)}
          >
            Show more
          </Button>
        )}
        {withKey && (
          <Button
            variant="ghost"
            size="lg"
            className="-ml-2.5 h-auto min-h-9 py-1 text-left whitespace-normal text-muted-foreground lg:text-2sm"
            onClick={() => {
              forgetKey()
              toTheTop()
            }}
          >
            Forget the key on this device
          </Button>
        )}
      </div>
    </>
  )
}

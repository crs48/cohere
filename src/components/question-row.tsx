import { CornerDownRight, MessageCircle } from "lucide-react"
import { type MouseEvent, memo, useRef } from "react"
import { Answers } from "@/components/answers"
import { useHasAround, WithYou } from "@/components/around"
import { Signs } from "@/components/caring"
import { Status } from "@/components/glyph"
import { Tally } from "@/components/progress"
import { Remark } from "@/components/remark"
import { Unsure } from "@/components/sit-sign"
import { SpicyMark } from "@/components/spicy"
import { answer, meantBy, open } from "@/lib/answering"
import { cursor, isWide, useIsCurrent } from "@/lib/cursor"
import { useFarAway } from "@/lib/far-away"
import { isOnItsWay } from "@/lib/glide"
import { formatCount, plural } from "@/lib/numbers"
import { titleOf } from "@/lib/parts"
import { choiceOf, type Side } from "@/lib/reveal"
import { Link, navigate } from "@/lib/router"
import { isAtPlaceOf } from "@/lib/twice"
import { store, useQuestion, useView } from "@/sync/client"

/** Where the finger or the mouse went down last. */
let pressed: { target: Element; x: number; y: number; isNew: boolean } | null = null
/** Nobody holds a finger quite still. From here on, in pixels, it has gone somewhere else. */
const SLID = 10
/**
 * The question somebody has opened last, where, and when. Its words stay under the finger, and a tap on them leads to
 * its page. Only at the top of the page there is nothing left to scroll, and they make way for one of the answers.
 */
let opened: { id: string; x: number; y: number; at: number } | null = null
/** For so long, in milliseconds, a tap at that place still means the words. After that, one has seen what is there now. */
const STILL_THERE = 700

/** One question in a list. Each row follows only its own question, so an answer redraws two rows, not the list. */
export const QuestionRow = memo(function QuestionRow({
  id,
  within = null,
  nested = false,
  depth = 0,
}: {
  id: string
  within?: string | null
  nested?: boolean
  depth?: number
}) {
  const question = useQuestion(id)
  const { choice } = useView(id)
  const current = useIsCurrent(id)
  const waiting = choice === null
  const row = useRef<HTMLLIElement>(null)
  const hasAround = useHasAround(id)
  useFarAway(row, question?.body, current, waiting, hasAround, depth, question?.refines)
  if (!question) return null

  const click = (event: MouseEvent<HTMLElement>) => {
    const target = event.target as Element
    if (event.defaultPrevented) return
    // Whoever listens to the page or goes by keys gets what the link says it is.
    const byHand = event.detail > 0 && !event.metaKey && !event.ctrlKey && !event.shiftKey
    if (byHand && opened?.id === id && isAtPlaceOf(event, opened, STILL_THERE)) {
      event.preventDefault()
      event.stopPropagation()
      navigate(`/q/${id}`)
      return
    }
    if (target.closest(".answer, .sign, .remark, .refines")) return
    const down = byHand && pressed && event.currentTarget.contains(pressed.target) ? pressed : null
    // Whoever presses a button and slides off it has thought better of it.
    const hasSlid = down !== null && Math.hypot(event.clientX - down.x, event.clientY - down.y) > SLID
    if (hasSlid && down.target.closest(".answers")) return
    if (byHand && waiting && !current) {
      event.preventDefault()
      open(id)
      opened = { id, x: event.clientX, y: event.clientY, at: event.timeStamp }
      return
    }
    // If it is the list that has moved on below the finger, what the finger came down on is what counts.
    const button = waiting ? down?.target.closest<HTMLElement>(".answer") : null
    // The room below the topic's name is part of it, unless the buttons are on their way there.
    const isName = target.closest(".meta a") !== null && !isOnItsWay()
    const isForWords = isName || down?.isNew
    const meant =
      (button?.dataset.side as Side | undefined) ?? (byHand && !isForWords && meantBy(event.currentTarget, event))
    // Somebody who answers one question after the other may be faster than the list. That tap was for no page.
    if (meant || (byHand && isOnItsWay())) {
      event.preventDefault()
      if (meant) answer(id, choiceOf(meant))
      return
    }
    if (target.closest(".meta a") || (target.closest(".answers") && !down?.isNew)) return
    // The one you open is the one you are on when you come back.
    if (byHand && isWide()) cursor.set(id)
    if (!target.closest("a") && getSelection()?.isCollapsed) navigate(`/q/${id}`)
  }

  return (
    // Its text is a link, which does the same for the keyboard.
    <li
      ref={row}
      className="question-row"
      data-question={id}
      data-current={current || undefined}
      data-answered={!waiting || undefined}
      onPointerDownCapture={({ target, currentTarget, clientX: x, clientY: y }) => {
        // The answers may have come up under the mouse only just now (see src/lib/follow.ts).
        const isNew = currentTarget.querySelector(".answers[data-new]") !== null
        pressed = { target: target as Element, x, y, isNew }
      }}
      onClickCapture={click}
    >
      <div className="card">
        <span className="lens" aria-hidden />
        <div className="face">
          <Status choice={choice} />
          <div className={depth ? "flex min-w-0 items-start" : "min-w-0"}>
            {!nested && question.refines && <Refines id={question.refines} depth={depth} />}
            <h3 className="min-w-0" id={titleOf(id)} data-shared={`q/${id}`}>
              {question.spicy && <SpicyMark />}
              <Link to={`/q/${id}`}>{question.body}</Link>
            </h3>
          </div>
          <p className="meta">
            <Topic topicId={question.topicId} within={within} />
            <Count id={id} />
            <Talk id={id} />
          </p>
          <Answers id={id} open={current} />
          <WithYou id={id} />
          {waiting ? current && <Unsure id={id} /> : <Signs id={id} />}
          {!waiting && <Remark id={id} choice={choice} />}
        </div>
      </div>
    </li>
  )
})

/** The original may be outside the current list, for example if it has already been answered. */
function Refines({ id, depth }: { id: string; depth: number }) {
  const original = useQuestion(id)
  if (!original) return null
  const label = `Refines ${original.body}`
  if (depth) {
    return (
      <Link
        to={`/q/${id}`}
        aria-label={label}
        data-tip={label}
        className="refines -my-1.5 size-8 shrink-0 pl-1"
        style={{ marginLeft: `${Math.min(depth - 1, 2) * 1.25 - 0.25}rem` }}
      >
        <CornerDownRight className="size-4" strokeWidth={1.75} aria-hidden />
      </Link>
    )
  }
  return (
    <Link to={`/q/${id}`} className="refines mb-0.5 w-fit max-w-full gap-1.5 text-2sm hover:underline lg:text-xs">
      <CornerDownRight className="size-3.5 shrink-0" aria-hidden />
      <span className="truncate">{label}</span>
    </Link>
  )
}

/** The topic a question belongs to, unless you are in it already. */
function Topic({ topicId, within }: { topicId: string; within: string | null }) {
  const topic = store.topics.get(topicId)
  if (!topic || topicId === within) return null
  return <Link to={`/t/${topicId}`}>{topic.name}</Link>
}

/** How many posts there are about it on Bluesky, if there are any. */
function Talk({ id }: { id: string }) {
  const { posts } = useView(id)
  if (posts === 0) return null
  return (
    <span className="talk">
      <MessageCircle strokeWidth={1.75} aria-hidden />
      <span>{formatCount(posts)}</span>
      <span className="sr-only">{posts === 1 ? " post on Bluesky" : " posts on Bluesky"}</span>
    </span>
  )
}

export function Count({ id }: { id: string }) {
  const { total, choice } = useView(id)
  const asked = store.asked.get(id)
  let text = total > 0 ? plural(total, "answer") : ""
  // Both are equally long, so nothing moves once it has been sent.
  if (asked) text = asked.status === "review" ? "In review" : "Sending…"
  else if (total === 1 && choice !== null) text = "You’re the first"
  return <Tally text={text} className="shrink-0" />
}

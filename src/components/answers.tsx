import { Undo2 } from "lucide-react"
import { type CSSProperties, useLayoutEffect, useRef } from "react"
import { Glyph } from "@/components/glyph"
import { answer, takeBack } from "@/lib/answering"
import { play } from "@/lib/motion"
import { formatCount, percent, shares } from "@/lib/numbers"
import { titleOf } from "@/lib/parts"
import { adjustResult, choiceOf, clipOf, perform, SIDES, segments } from "@/lib/reveal"
import { useView } from "@/sync/client"
import type { Choice } from "../../shared/protocol.ts"
import type { View } from "../sync/store.ts"

const LABELS = { agree: "Agree", pass: "Pass", disagree: "Disagree" }
const KEYS = { agree: "A", pass: "S", disagree: "D" }
const SAID: Record<Choice, string> = { 1: "You agree", 0: "You passed", [-1]: "You disagree" }

/** In a list, the buttons turn into the result. They still take a tap if you change your mind. */
export function Answers({ id, open }: { id: string; open: boolean }) {
  const view = useView(id)
  const answered = view.choice !== null
  const block = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => perform(block.current!, { open, view }), [open, view])

  return (
    // biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out as a grid in every browser
    <div
      ref={block}
      role="group"
      aria-labelledby={titleOf(id)}
      className="answers"
      data-open={(open && !answered) || undefined}
      data-answered={answered || undefined}
    >
      {answered && <Bar view={view} />}
      <AnswerButtons view={view} say={(choice) => answer(id, choice)} results={answered} />
    </div>
  )
}

/** On the question's own page the buttons stay put, and the result has room of its own below them. */
export function YourAnswer({ id, exact }: { id: string; exact: boolean }) {
  const view = useView(id)
  return (
    <>
      {/* biome-ignore lint/a11y/useSemanticElements: a fieldset cannot be laid out as a grid in every browser */}
      <div role="group" aria-labelledby={titleOf(id)} className="answers" data-open={view.choice === null || undefined}>
        <AnswerButtons view={view} say={(choice) => answer(id, choice)} />
      </div>
      {view.choice !== null && (
        <div data-rise data-result className="mt-1 flex flex-wrap items-center justify-between gap-x-3 lg:mt-2">
          <p className="text-sm font-medium">{SAID[view.choice]}</p>
          <button
            type="button"
            onClick={() => takeBack(id)}
            className="-mx-2 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 text-2sm font-medium outline-none hover:bg-lens focus-visible:ring-2 focus-visible:ring-ring-soft active:bg-lens lg:min-h-8"
          >
            <Undo2 className="size-4" strokeWidth={1.75} aria-hidden />
            Take back my answer
          </button>
        </div>
      )}
      <Results view={view} exact={exact} />
    </>
  )
}

export function AnswerButtons({
  view,
  say,
  results = false,
}: {
  view: View
  say: (choice: Choice) => void
  results?: boolean
}) {
  const share = results && shares(view)
  const caring = { agree: view.agreeCare, pass: null, disagree: view.disagreeCare }
  return SIDES.map((side) => {
    const choice = choiceOf(side)
    return (
      <button
        key={side}
        type="button"
        className="answer"
        data-side={side}
        aria-pressed={view.choice === choice}
        data-tip={results && caring[side] ? `${caring[side]}% of them care a lot` : undefined}
        onClick={() => say(choice)}
      >
        <span className="mark" aria-hidden>
          <Glyph side={side} />
          <span className="dot" />
        </span>
        {share && <Share value={share[side]} />}
        <span className="word">{LABELS[side]}</span>
        <kbd aria-hidden data-key={KEYS[side]} />
      </button>
    )
  })
}

function Results({ view, exact }: { view: View; exact: boolean }) {
  const block = useRef<HTMLDivElement>(null)
  const last = useRef(view)
  useLayoutEffect(() => {
    const before = last.current
    last.current = view
    if (!block.current) return
    if (before.choice === null) play(block.current, { opacity: (left) => 1 - left }, "swift")
    else adjustResult(block.current, before, view)
  }, [view])
  if (view.choice === null) return null
  const share = shares(view)
  return (
    <div ref={block} data-rise data-result data-answered className="results">
      <Bar view={view} />
      <ul aria-label="All answers">
        {SIDES.map((side) => (
          <li key={side} data-side={side}>
            <Share value={share[side]} />
            <span className="word">{LABELS[side]}</span>
            {exact && (
              <span className="count">
                <span>{` ${formatCount(view[side])}`}</span>
                <span className="sr-only">{view[side] === 1 ? " answer" : " answers"}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
    </div>
  )
}

const Share = ({ value }: { value: number }) => (
  <span className="share">
    <span className="value">{`${percent(value)} `}</span>
    <span className="roll" aria-hidden />
  </span>
)

const Bar = ({ view }: { view: View }) => (
  <span className="bar" aria-hidden>
    {segments(view).map((segment, i) => (
      <span
        key={SIDES[i]}
        className="part"
        data-side={SIDES[i]}
        style={{ "--clip": clipOf(segment) } as CSSProperties}
      />
    ))}
  </span>
)

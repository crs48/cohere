import { type RefObject, useLayoutEffect, useRef } from "react"
import { Avatar } from "@/components/avatar"
import { Glyph } from "@/components/glyph"
import { useCompanion } from "@/lib/companion"
import { isWide } from "@/lib/cursor"
import { play } from "@/lib/motion"
import { formatCount } from "@/lib/numbers"
import { pageOf } from "@/lib/people"
import { Link } from "@/lib/router"
import { answersOf, type Tally } from "@/sync/circle"
import { store, useCircle, useCircleAnswers, useCircleSize, useConnection, useView } from "@/sync/client"
import type { Choice, Person } from "../../shared/protocol.ts"

/** Those of them who said the same as you. Whoever has passed has taken no side, so then it is how many agree. */
const sameAs = (choice: Choice, { agree, disagree }: Tally): number => (choice === -1 ? disagree : agree)

/** Whether there is anything to say about the people around you. A question is higher with a line about them. */
export function useHasAround(id: string): boolean {
  const { following, followers } = useCircle(id)
  const companion = useCompanion()
  return companion ? companion.said.has(id) : following !== null || followers !== null
}

/** The list has room for counts. Open the question to see who took each side. */
export function WithYou({ id }: { id: string }) {
  const { choice } = useView(id)
  const { following, followers } = useCircle(id)
  const companion = useCompanion()
  const line = useRef<HTMLParagraphElement>(null)
  const said = companion?.said.get(id)
  const around = companion
    ? []
    : [following && { tally: following, who: "you follow" }, followers && { tally: followers, who: "followers" }]
        .filter((each) => each !== null)
        .map(({ tally, who }) => ({ tally, who, text: `${sameAs(choice ?? 0, tally)} of ${tally.total} ${who}` }))
  const isThere = choice !== null && (said !== undefined || around.length > 0)
  const text = isThere ? `${said ?? ""} ${around.map(({ text }) => text).join()}` : null
  useArrival(line, text)

  if (!isThere) return null
  if (companion && said) {
    const side = said === 1 ? "agree" : "disagree"
    return (
      <p ref={line} data-result className="with flex-nowrap">
        <span className="with-sign">
          <Glyph side={side} />
        </span>
        <span className="min-w-0 wrap-anywhere">{`${companion.name} ${side}s`}</span>
      </p>
    )
  }
  return (
    <p ref={line} data-result className="with">
      <span>{choice === 0 ? "Agree:" : "With you:"}</span>
      {around.map(({ tally: { agree, disagree }, who, text }) => (
        <span
          key={who}
          className="with-part"
          data-tip={`${formatCount(agree)} agree, ${formatCount(disagree)} disagree`}
        >
          {text}
        </span>
      ))}
    </p>
  )
}

/** The result is there first, and then what it means among the people you know, and what else there is to say. */
export const AFTER_RESULT = 0.14

/** Lets a line come up once there is something to say. */
function useArrival(line: RefObject<HTMLElement | null>, text: string | null): void {
  // Nobody has seen this question before the first time it is drawn.
  const last = useRef<string | null | undefined>(undefined)
  useLayoutEffect(() => {
    const before = last.current
    last.current = text
    if (before === undefined || before === text || !line.current) return
    play(line.current, { opacity: (left) => 1 - left }, "swift", { delay: before === null ? AFTER_RESULT : 0 })
    if (before === null) makeRoom(line.current)
  }, [text, line])
}

/** On a wide screen it goes below the question, which moves up a little for it. */
function makeRoom(line: HTMLElement): void {
  const title = line.closest(".face")?.querySelector<HTMLElement>("h3")
  if (!isWide() || !title) return
  const now = title.offsetTop
  line.style.display = "none"
  const by = title.offsetTop - now
  line.style.removeProperty("display")
  play(title, { transform: (left) => `translateY(${left}px)` }, "glide", { from: by })
}

/** On a question's own page: its result once more, among the people you follow and among your followers. */
export function AroundYou({ id }: { id: string }) {
  const { choice } = useView(id)
  const { signedOut } = useConnection()
  const block = useRef<HTMLElement>(null)
  const isThere = choice !== null && store.who !== null && !signedOut
  // Whoever comes to a question they have answered finds all of it there.
  const last = useRef(isThere)
  useLayoutEffect(() => {
    const appeared = isThere && !last.current
    last.current = isThere
    if (appeared && block.current)
      play(block.current, { opacity: (left) => 1 - left }, "glide", { delay: AFTER_RESULT * 2 })
  }, [isThere])
  if (!isThere) return null

  return (
    <section ref={block} data-rise data-result aria-label="People around you" className="mt-9 flex flex-col gap-5">
      <Groups id={id} choice={choice} />
    </section>
  )
}

function Groups({ id, choice }: { id: string; choice: Choice }) {
  const { following, followers } = useCircle(id)
  const { ready, following: here, followers: there } = useCircleSize()
  const page = useCircleAnswers(id)
  const answers = following || followers ? page : null
  return (
    <>
      {(here > 0 || following) && (
        <Sum title="People you follow" choice={choice} group={answersOf("following", following, answers)} />
      )}
      {(there > 0 || followers) && (
        <Sum title="Your followers" choice={choice} group={answersOf("follower", followers, answers)} />
      )}
      {answers && answers.next !== null && (
        <button
          type="button"
          className="-my-2 min-h-11 self-start rounded-md text-2sm text-muted-foreground hover:text-foreground focus-visible:ring-2 lg:min-h-8"
          disabled={answers.adding}
          onClick={answers.more}
        >
          {answers.adding ? "Loading…" : "Show more people"}
        </button>
      )}
      {here + there === 0 && !following && !followers && (
        <p className="text-sm text-pretty text-muted-foreground lg:text-2sm">
          {ready
            ? "Nobody you follow on Bluesky, and none of your followers, is on Cohere yet."
            : "Looking up who you follow on Bluesky…"}
        </p>
      )}
    </>
  )
}

const SIDES = ["agree", "disagree"] as const

type Group = ReturnType<typeof answersOf>

function Sum({ title, choice, group }: { title: string; choice: Choice; group: Group }) {
  const { tally } = group
  const bar = useRef<HTMLSpanElement>(null)
  useLayoutEffect(() => {
    if (bar.current)
      play(bar.current, { clipPath: (left) => `inset(0 ${left * 100}% 0 0 round 99px)` }, "glide", {
        delay: AFTER_RESULT * 2,
      })
  }, [])
  return (
    <div>
      <div className="flex items-baseline justify-between gap-3 text-2sm lg:text-xs">
        <h2 className="text-sm font-medium lg:text-2sm">{title}</h2>
        {tally && choice !== 0 && (
          <span className="text-muted-foreground tabular-nums">
            {`${formatCount(sameAs(choice, tally))} of ${formatCount(tally.total)} with you`}
          </span>
        )}
      </div>
      {tally ? (
        <>
          <span ref={bar} className="sum" aria-hidden>
            {SIDES.map((side) =>
              tally[side] > 0 ? <span key={side} data-side={side} style={{ flexGrow: tally[side] }} /> : null,
            )}
          </span>
          <p className="flex flex-wrap items-center gap-x-6 gap-y-2 text-2sm text-muted-foreground tabular-nums lg:text-xs">
            {SIDES.map((side) => (
              <span key={side} data-side={side} className="flex min-h-8 items-center gap-2 lg:min-h-7">
                <span className="whitespace-nowrap">{`${formatCount(tally[side])} ${side}`}</span>
                <Stack people={group[side]} />
              </span>
            ))}
          </p>
        </>
      ) : (
        <p className="mt-1 text-2sm text-muted-foreground">None of them has answered this yet.</p>
      )}
    </div>
  )
}

function Stack({ people }: { people: Person[] }) {
  if (!people.length) return null
  return (
    <span className="isolate flex flex-wrap gap-y-1 pl-1.5">
      {people.map((person) => {
        const name = person.name?.trim()
        const label = name ? `${name} @${person.handle}` : `@${person.handle}`
        return (
          <Link
            key={person.did}
            to={pageOf(person.did)}
            aria-label={label}
            data-tip={label}
            data-tip-above
            className="z-0 -ml-1.5 flex rounded-full bg-background ring-2 ring-background outline-none not-last:*:pr-1 hover:z-10 focus-visible:z-10 focus-visible:ring-ring"
          >
            <Avatar person={person} className="size-8 text-[0.6875rem] lg:size-7 lg:text-[0.625rem]" />
          </Link>
        )
      })}
    </span>
  )
}

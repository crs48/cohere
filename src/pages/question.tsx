import { MessageCircle, Share } from "lucide-react"
import { type ReactNode, useMemo, useRef } from "react"
import { Answers } from "@/components/answers"
import { AroundYou } from "@/components/around"
import { AskedBy } from "@/components/asked-by"
import { Everything } from "@/components/background"
import { Caring } from "@/components/caring"
import { Column, Header } from "@/components/chrome"
import { Nowhere } from "@/components/nowhere"
import { PublishedPriority } from "@/components/priority"
import { ProposalSources } from "@/components/proposal-list"
import { SkeletonRows } from "@/components/question-list"
import { Count, QuestionRow } from "@/components/question-row"
import { SitButton } from "@/components/sit-sign"
import { SpicyInvitation, SpicyMark, SpicyToggle } from "@/components/spicy"
import { Talk } from "@/components/talk"
import { Button, buttonVariants } from "@/components/ui/button"
import { Waiting } from "@/components/waiting"
import { TopicPath } from "@/components/where"
import { takeBack, useStart } from "@/lib/answering"
import { arrange } from "@/lib/arrange"
import { formatCount, plural } from "@/lib/numbers"
import { goTo } from "@/lib/part"
import { titleOf } from "@/lib/parts"
import { hasBackground } from "@/lib/peek"
import { type Look, usePresence } from "@/lib/presence"
import { Link, usePlace } from "@/lib/router"
import { shareQuestion } from "@/lib/sharing"
import { talkAbout } from "@/lib/talking"
import { useTitle } from "@/lib/title"
import { cn } from "@/lib/utils"
import { store, useConnection, usePosts, useQuestion, useSubject, useView } from "@/sync/client"

/** One question on a page of its own, for sharing. */
export function QuestionPage({ id }: { id: string }) {
  const { key } = usePlace()
  const question = useQuestion(id)
  const { choice } = useView(id)
  const answered = choice !== null
  const { caughtUp, online } = useConnection()
  useSubject("catalogue")
  const hidden = !question && store.questions.get(id)?.spicy
  useTitle(hidden ? "Spicy question" : question?.body)
  const more = useMore(id, question?.topicId)
  const all = useMemo(() => (question ? [id, ...more] : NONE), [id, more, question])
  // The keys are about this question, answered or not, until you go on to another one.
  useStart(key, all, { atFirst: true })

  if (hidden) return <SpicyInvitation />
  if (!question && (caughtUp || !online)) {
    return (
      <Nowhere title="This question isn’t here">
        {caughtUp ? "It may have been taken down." : "It will load when you are back online."}
      </Nowhere>
    )
  }
  if (!question) {
    return (
      <>
        <Header back />
        <SkeletonRows />
      </>
    )
  }
  const waiting = store.isWaiting(id)
  return (
    <>
      <Header back title={<TopicPath topicId={question.topicId} inBar />}>
        {question.spicy && <SpicyToggle />}
        {!waiting && <ShareButton id={id} />}
      </Header>
      <Column>
        <article
          id="question"
          data-question={id}
          data-answered={answered || undefined}
          className="px-5 pt-1 pb-8 lg:max-w-2xl lg:pt-9 lg:pb-10"
        >
          <div data-moves>
            <div
              data-rise
              className="mb-2 flex flex-wrap items-center justify-between gap-x-3 text-2sm text-muted-foreground"
            >
              <span className="lg:hidden">
                <TopicPath topicId={question.topicId} />
              </span>
              <span className="flex items-center gap-3">
                <Count id={id} />
                {!waiting && <ToTalk id={id} />}
              </span>
            </div>
            <h1
              id={titleOf(id)}
              tabIndex={-1}
              data-shared={`q/${id}`}
              className="mb-6 text-2xl leading-[1.25] font-semibold text-balance outline-none lg:text-[1.75rem]"
            >
              {question.spicy && <SpicyMark />}
              {question.body}
            </h1>
            <Answers id={id} open exact={!waiting} />
            <Caring id={id} />
            {!waiting && <AroundYou id={id} />}
            {question.by && <AskedBy person={question.by} className="mt-6" />}
            {waiting ? <Waiting id={id} /> : <Invitation shown={!answered} />}
            {!waiting && <Undecided id={id} shown={!choice} />}
            <TakeBack id={id} shown={answered} />
          </div>
          {!waiting && store.contact && <Report id={id} text={question.body} to={store.contact} />}
          {!waiting && <PublishedPriority key={id} question={question} />}
        </article>
        {!waiting && <ProposalSources question={id} />}
        {hasBackground(id) && (
          <section
            id="background"
            tabIndex={-1}
            aria-labelledby={`${id}-background`}
            data-moves
            data-rise
            className="scroll-mt-14 outline-none"
          >
            <h2 id={`${id}-background`} className="section-title ruled">
              Background
            </h2>
            <Everything id={id} className="px-5 pt-1.5 pb-9 lg:max-w-2xl" />
          </section>
        )}
        {!waiting && <Talk id={id} />}
        {more.length > 0 && <More ids={more} />}
      </Column>
    </>
  )
}

/** What people say about it is further down, below what there is to know about it. */
function ToTalk({ id }: { id: string }) {
  const posts = usePosts(id)
  const text = posts > 0 ? plural(posts, "post") : "Talk about it"
  return (
    <button
      type="button"
      className="to-talk"
      aria-label={text}
      onClick={() => (posts > 0 ? goTo("talk") : talkAbout(id))}
    >
      <MessageCircle strokeWidth={1.75} aria-hidden />
      <span className="max-lg:hidden">{text}</span>
      <span className="lg:hidden">{posts > 0 && formatCount(posts)}</span>
    </button>
  )
}

const GONE: Look = { opacity: (out) => 1 - out }

const Invitation = ({ shown }: { shown: boolean }) => (
  <Line shown={shown} className="mt-4">
    Answer to see where everyone else stands.
  </Line>
)

/** Whoever has not answered, or has passed, may want to take some time for it. */
const Undecided = ({ id, shown }: { id: string; shown: boolean }) => (
  <Line shown={shown} className="mt-3 -mb-3">
    <SitButton id={id} />
  </Line>
)

/** Rarely needed, and so it is quiet. But whoever has second thoughts about something with their name on it has to find it. */
const TakeBack = ({ id, shown }: { id: string; shown: boolean }) => (
  <Line shown={shown} className="mt-5 -mb-3">
    <button
      type="button"
      onClick={() => takeBack(id)}
      className="-mx-2 inline-flex min-h-11 items-center rounded-lg px-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring-soft active:bg-lens lg:min-h-8 lg:rounded-md"
    >
      Take back my answer
    </button>
  </Line>
)

/** How far down something is in what it is a part of, to a fraction of a pixel. */
const topOf = (element: HTMLElement): number =>
  element.getBoundingClientRect().top - (element.offsetParent?.getBoundingClientRect().top ?? 0)

/** It fades where it was once it is no longer true, and nothing waits for that. */
function Line({ shown, className, children }: { shown: boolean; className: string; children: ReactNode }) {
  const line = useRef<HTMLParagraphElement>(null)
  const was = useRef<number>(undefined)
  // Until the answer has been drawn, it is where it was. After that, there are numbers in between.
  if (shown) was.current = undefined
  else if (line.current) was.current ??= topOf(line.current)
  if (!usePresence(shown, line, GONE, { belongs: true })) return null
  return (
    <p
      ref={line}
      data-rise
      inert={!shown}
      className={cn("text-2sm text-muted-foreground", shown ? className : "absolute")}
      style={shown ? undefined : { top: was.current }}
    >
      {children}
    </p>
  )
}

/** Up in the bar, where a list has its search. */
function ShareButton({ id }: { id: string }) {
  return (
    <Button
      variant="ghost"
      size="lg"
      aria-label="Share this question"
      data-rise="fade"
      data-same="share"
      className="size-11 px-0 lg:h-8 lg:w-auto lg:px-2.5 lg:text-2sm lg:text-muted-foreground"
      onClick={() => shareQuestion(id, store.question(id))}
    >
      <Share className="size-5 lg:size-4" strokeWidth={1.75} />
      <span className="max-lg:hidden">Share</span>
    </Button>
  )
}

function Report({ id, text, to }: { id: string; text: string; to: string }) {
  const body = `${location.origin}/q/${id}\n“${text}”\n\n`
  const mail = `mailto:${to}?subject=${encodeURIComponent("A question on Cohere")}&body=${encodeURIComponent(body)}`
  return (
    <p data-moves data-rise className="mt-6 text-2sm text-pretty text-muted-foreground">
      Is something wrong with this question? Write to{" "}
      <a href={mail} className="wrap-anywhere underline">
        {to}
      </a>
    </p>
  )
}

const NONE: string[] = []

/** Somebody who came for one question may well stay for a few more. */
function useMore(id: string, topicId: string | undefined): string[] {
  const catalogue = useSubject("catalogue")
  // Chosen once, so that they stay put while they are answered.
  // biome-ignore lint/correctness/useExhaustiveDependencies: again only when there are other questions
  return useMemo(() => {
    if (topicId === undefined) return NONE
    const wanted = { sort: "top", show: "unanswered", search: "", seed: 0 } as const
    const near = arrange(store, { ...wanted, topicId }).ids
    const others = near.length > 5 ? [] : arrange(store, { ...wanted, topicId: null }).ids
    return [...new Set([...near, ...others])].filter((other) => other !== id).slice(0, 5)
  }, [id, topicId, catalogue])
}

function More({ ids }: { ids: string[] }) {
  return (
    <section>
      <h2 data-moves data-rise className="section-title ruled">
        More questions
      </h2>
      <ol className="question-list">
        {ids.map((other) => (
          <QuestionRow key={other} id={other} />
        ))}
      </ol>
      <div data-moves data-rise id="end" className="flex justify-center py-5">
        <Link to="/" className={buttonVariants({ size: "main", variant: "outline" })}>
          All questions
        </Link>
      </div>
    </section>
  )
}

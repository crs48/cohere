import {
  type FormEvent,
  type KeyboardEvent,
  useDeferredValue,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react"
import { Column, Header, PageTitle, Title } from "@/components/chrome"
import { Composer } from "@/components/composer"
import { Keys } from "@/components/kbd"
import { Propose } from "@/components/propose"
import { QuestionRow } from "@/components/question-row"
import { leafTopic } from "@/components/topic-select"
import { Button } from "@/components/ui/button"
import { similar, simplify } from "@/lib/arrange"
import { explain, explainProposal, keepDraft, markSent, newQuestionId, savedDraft } from "@/lib/asking"
import { useIsCovered } from "@/lib/keyboard"
import { useMakingRoom } from "@/lib/making-room"
import { useWriter } from "@/lib/proposals"
import { Link, navigate, usePlace } from "@/lib/router"
import { asking } from "@/lib/signin"
import { useTitle } from "@/lib/title"
import { cn } from "@/lib/utils"
import { engine, store, useSubject } from "@/sync/client"
import { checkBody, tidyBody } from "../../shared/ask.ts"

export function Ask() {
  const { key, query } = usePlace()
  const catalogue = useSubject("catalogue")
  const publicPost = query.get("proposal") === "1"
  const writer = useWriter()
  const canPost = writer.state && writer.state !== "failed" && writer.state.enabled
  const title = "Propose a statement"
  useTitle(title)
  const [draft] = useState(() => savedDraft(key))
  const [text, setText] = useState(draft?.text ?? query.get("text") ?? "")
  const [wanted, setWanted] = useState(draft?.topicId ?? query.get("topic") ?? "")
  useEffect(() => keepDraft({ place: key, text, topicId: wanted }), [key, text, wanted])
  // Looked up each time, because the topics can arrive after this page, and one can go while you write.
  const topicId = leafTopic(wanted)
  const topic = store.topics.get(query.get("topic") ?? wanted)
  const area = topic?.parentId === null ? topic : null
  const [tried, setTried] = useState(false)
  const [newId] = useState(newQuestionId)
  const id = useId()

  const body = tidyBody(text)
  const typed = useDeferredValue(body)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the questions live in the store
  const close = useMemo(() => {
    const waiting = [...store.asked.values()].filter(({ status }) => status !== "rejected")
    return similar([...store.visibleQuestions(), ...waiting.map(({ question }) => question)], typed)
  }, [typed, catalogue])
  // As long as you write on a phone, its keyboard lies over the list of them. So the first one is above the field.
  const closest = useIsCovered() ? close[0] : undefined
  const same = close.find((question) => simplify(question.body) === simplify(body))
  const problem = checkBody(body) ?? (same ? "duplicate" : null)
  const describe = publicPost ? explain : explainProposal
  const repeated = publicPost ? "You have asked that already." : "You’ve already proposed this statement."
  const explained = same && store.asked.has(same.id) ? repeated : problem && describe(problem)
  const [rest, list] = [useRef<HTMLDivElement>(null), useRef<HTMLOListElement>(null)]
  useMakingRoom(rest)
  useMakingRoom(list)

  const submit = (event: FormEvent | KeyboardEvent) => {
    event.preventDefault()
    setTried(true)
    if (publicPost || problem || !topicId) return
    const question = { id: newId, topicId, body, createdAt: Date.now() }
    // Whoever is not signed in finds it where it belongs when they are back.
    if (!engine.ask(question)) return asking.set({ question })
    markSent(body)
    navigate(`/q/${newId}`, { replace: true })
  }

  return (
    <>
      <Header title={<Title>{title}</Title>} />
      <Column>
        <form onSubmit={submit} data-moves data-rise className="pt-1 pb-8 lg:pt-9" noValidate>
          <div className="px-5 lg:max-w-2xl">
            <PageTitle>{title}</PageTitle>
            <p
              id={`${id}-hint`}
              className="mt-1 mb-4 text-sm text-pretty text-muted-foreground max-sm:min-h-10 lg:mt-0 lg:text-2sm"
            >
              {closest ? (
                <Link to={`/q/${closest.id}`} className="animate-in fade-in line-clamp-2">
                  <span>Already here: </span>
                  <span className="font-medium text-foreground">{closest.body}</span>
                </Link>
              ) : publicPost ? (
                "Write something people can agree or disagree with. Keep it short, fair and about one thing."
              ) : (
                "Write a short, fair statement people can agree or disagree with. Stick to one idea."
              )}
              {!publicPost && area && (
                <span className="block">
                  Topics in <strong className="font-medium text-foreground">{area.name}</strong> come first.
                </span>
              )}
            </p>
            {publicPost ? (
              <Propose text={text} onText={setText} problem={explained} writer={writer} />
            ) : (
              <Composer
                label="Your statement"
                text={text}
                onText={setText}
                topicId={topicId}
                area={area}
                onTopic={setWanted}
                onEnter={submit}
                placeholder="Cities should have days without cars."
                autoFocus
                // What you have written becomes the heading of its page.
                data-shared={`q/${newId}`}
                describedBy={`${id}-hint`}
                isWrong={tried && problem !== null}
                isTopicMissing={tried && !topicId}
                problem={(tried || problem === "duplicate" || problem === "link") && explained}
                enterKeyHint="send"
              >
                {/* It lights up as soon as there is something to send. Until then it is only there. */}
                <Button
                  type="submit"
                  size="lg"
                  variant={body ? "default" : "outline"}
                  aria-describedby={`${id}-after`}
                  className={cn(
                    "roomy relative h-auto min-h-9 max-w-full px-3.5 text-md whitespace-normal lg:min-h-7 lg:gap-2 lg:rounded-md lg:pr-1.5 lg:pl-2.5 lg:text-2sm",
                    !body && "text-muted-foreground",
                  )}
                >
                  <span>{store.review ? "Send for review" : "Publish statement"}</span>
                  <span className="contents max-lg:hidden" aria-hidden>
                    <Keys of={["Enter"]} className={body ? "on-primary" : undefined} />
                  </span>
                </Button>
              </Composer>
            )}
            {(canPost || publicPost) && (
              <Link
                replace
                to={publicPost ? "/ask" : "/ask?proposal=1"}
                className="mt-2 inline-flex min-h-11 items-center text-sm underline underline-offset-2 lg:min-h-8 lg:text-2sm"
              >
                {publicPost
                  ? store.review
                    ? "Send it privately for review instead"
                    : "Ask on Cohere instead"
                  : "Propose it publicly on Bluesky"}
              </Link>
            )}
          </div>
          <div ref={rest}>
            {close.length > 0 && (
              // Whoever wanted to ask one of these can answer it right here.
              <section key="close" data-key="close" className="pt-3 pb-1">
                <h2 className="section-title">Already here</h2>
                <ol ref={list} className="question-list">
                  {close.map((question) => (
                    <QuestionRow key={question.id} id={question.id} />
                  ))}
                </ol>
              </section>
            )}
            {!publicPost && (
              <p
                key="after"
                data-key="after"
                id={`${id}-after`}
                className="px-5 pt-3 text-sm text-pretty text-muted-foreground lg:max-w-2xl lg:text-2sm"
              >
                {store.review
                  ? "We review every proposal. We may edit your statement, combine it with a similar one or decline it. If we publish it, your name appears with it."
                  : "Your name is shown with it."}
              </p>
            )}
          </div>
        </form>
      </Column>
    </>
  )
}

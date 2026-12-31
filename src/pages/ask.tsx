import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react"
import { Column, Header, PageTitle, Title } from "@/components/chrome"
import { Nowhere } from "@/components/nowhere"
import { Propose } from "@/components/propose"
import { QuestionRow } from "@/components/question-row"
import { SpicyInvitation } from "@/components/spicy"
import { leafTopic } from "@/components/topic-select"
import { similar, simplify } from "@/lib/arrange"
import { explainProposal, keepDraft, savedDraft } from "@/lib/asking"
import { useIsCovered } from "@/lib/keyboard"
import { useMakingRoom } from "@/lib/making-room"
import { Link, usePlace } from "@/lib/router"
import { useTitle } from "@/lib/title"
import { store, useConnection, useSubject } from "@/sync/client"
import { checkBody, tidyBody } from "../../shared/ask.ts"
import type { Question } from "../../shared/protocol.ts"

export function Ask() {
  const { query } = usePlace()
  const { online, caughtUp } = useConnection()
  const catalogue = useSubject("catalogue")
  const refines = query.get("refines")
  const original = refines ? store.questions.get(refines) : undefined
  const title = refines === null ? "Propose a statement" : "Propose a refinement"
  useTitle(title)
  if (original?.spicy && !store.showSpicy) return <SpicyInvitation />
  if (refines !== null && !original) {
    if (!caughtUp && online)
      return (
        <>
          <Header title={<Title>{title}</Title>} />
          <p role="status" className="p-5 text-sm text-muted-foreground">
            Loading the original statement…
          </p>
        </>
      )
    return (
      <Nowhere title="The original statement isn’t here" isLate={!caughtUp}>
        {caughtUp ? "It may have been taken down." : "It will load when you’re back online."}
      </Nowhere>
    )
  }
  return <ProposalForm key={refines} title={title} original={original} catalogue={catalogue} />
}

function ProposalForm({ title, original, catalogue }: { title: string; original?: Question; catalogue: number }) {
  const { key, query } = usePlace()
  const refines = original?.id
  const [draft] = useState(() => savedDraft(key, refines))
  const [text, setText] = useState(draft?.text ?? query.get("text") ?? original?.body ?? "")
  const [wanted, setWanted] = useState(draft?.topicId ?? query.get("topic") ?? "")
  // Opening a statement to refine it doesn't by itself leave an unsent draft.
  const edited = text === original?.body ? undefined : text
  useEffect(() => keepDraft({ place: key, text: edited, topicId: wanted, refines }), [key, edited, wanted, refines])
  // Looked up each time, because the topics can arrive after this page, and one can go while you write.
  const topicId = leafTopic(wanted)
  const topic = store.topics.get(query.get("topic") ?? wanted)
  const area = !original && topic?.parentId === null ? topic : null
  const id = useId()

  const body = tidyBody(text)
  const unchanged = !!original && simplify(body) === simplify(original.body)
  const typed = useDeferredValue(unchanged ? "" : body)
  // biome-ignore lint/correctness/useExhaustiveDependencies: the questions live in the store
  const close = useMemo(() => {
    if (!typed) return []
    const waiting = [...store.asked.values()].filter(({ status }) => status !== "rejected")
    const questions = [...store.visibleQuestions(), ...waiting.map(({ question }) => question)]
    return similar(
      questions.filter(({ id }) => id !== refines),
      typed,
    )
  }, [typed, catalogue, refines])
  // As long as you write on a phone, its keyboard lies over the list of them. So the first one is above the field.
  const closest = useIsCovered() ? close[0] : undefined
  const same = close.find((question) => simplify(question.body) === simplify(body))
  const problem = checkBody(body) ?? (same ? "duplicate" : null)
  const explained =
    same && store.asked.has(same.id) ? "You’ve already proposed this statement." : problem && explainProposal(problem)
  const [rest, list] = [useRef<HTMLDivElement>(null), useRef<HTMLOListElement>(null)]
  useMakingRoom(rest)
  useMakingRoom(list)

  return (
    <>
      <Header title={<Title>{title}</Title>} />
      <Column>
        <form
          onSubmit={(event) => event.preventDefault()}
          data-moves
          data-rise
          className="pt-1 pb-8 lg:pt-9"
          noValidate
        >
          <div className="px-5 lg:max-w-2xl">
            <PageTitle>{title}</PageTitle>
            <p id={id} className="mt-1 mb-3 text-sm text-pretty lg:mt-0 lg:text-2sm">
              <strong className="font-semibold">Proposals are public Bluesky posts.</strong> You post from your account
              for discussion and review by Cohere.
            </p>
            {original && (
              <blockquote id={`${id}-original`} className="mb-3 border-l-2 pl-3 text-md wrap-anywhere lg:text-sm">
                <span className="block text-sm text-muted-foreground lg:text-2sm">Original statement</span>
                <Link to={`/q/${original.id}`} className="font-medium hover:underline underline-offset-2">
                  {original.body}
                </Link>
              </blockquote>
            )}
            <p id={`${id}-hint`} className="mb-3 text-sm text-pretty text-muted-foreground lg:text-2sm">
              {closest ? (
                <Link to={`/q/${closest.id}`} className="animate-in fade-in line-clamp-2">
                  <span>Already here: </span>
                  <span className="font-medium text-foreground">{closest.body}</span>
                </Link>
              ) : original ? (
                "Edit the wording to make it more specific. People can answer each version separately."
              ) : (
                "Write one idea people can agree or disagree with."
              )}
              {area && (
                <span className="block">
                  Topics in <strong className="font-medium text-foreground">{area.name}</strong> come first.
                </span>
              )}
            </p>
            <Propose
              text={text}
              onText={setText}
              topicId={topicId}
              refines={refines}
              unchanged={unchanged}
              onTopic={setWanted}
              area={area}
              problem={explained}
              describedBy={`${id} ${id}-hint${original ? ` ${id}-original` : ""}`}
            />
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
          </div>
        </form>
      </Column>
    </>
  )
}

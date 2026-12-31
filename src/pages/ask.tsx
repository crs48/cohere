import { useDeferredValue, useEffect, useId, useMemo, useRef, useState } from "react"
import { Column, Header, PageTitle, Title } from "@/components/chrome"
import { Propose } from "@/components/propose"
import { QuestionRow } from "@/components/question-row"
import { leafTopic } from "@/components/topic-select"
import { similar, simplify } from "@/lib/arrange"
import { explainProposal, keepDraft, savedDraft } from "@/lib/asking"
import { useIsCovered } from "@/lib/keyboard"
import { useMakingRoom } from "@/lib/making-room"
import { Link, usePlace } from "@/lib/router"
import { useTitle } from "@/lib/title"
import { store, useSubject } from "@/sync/client"
import { checkBody, tidyBody } from "../../shared/ask.ts"

export function Ask() {
  const { key, query } = usePlace()
  const catalogue = useSubject("catalogue")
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
            <p id={`${id}-hint`} className="mb-3 text-sm text-pretty text-muted-foreground lg:text-2sm">
              {closest ? (
                <Link to={`/q/${closest.id}`} className="animate-in fade-in line-clamp-2">
                  <span>Already here: </span>
                  <span className="font-medium text-foreground">{closest.body}</span>
                </Link>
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
              onTopic={setWanted}
              area={area}
              problem={explained}
              describedBy={`${id} ${id}-hint`}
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

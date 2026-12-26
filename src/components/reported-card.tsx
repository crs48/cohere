import { useState } from "react"
import { Avatar } from "@/components/avatar"
import { Confirm } from "@/components/confirm"
import { Button } from "@/components/ui/button"
import { ago } from "@/lib/ago"
import { type Notice, notify } from "@/lib/notice"
import { plural } from "@/lib/numbers"
import { nameOf } from "@/lib/people"
import { settleComment } from "@/lib/review"
import { Link, navigate } from "@/lib/router"
import { useQuestion } from "@/sync/client"
import type { CommentSettled, CommentVerdict, Reported } from "../../shared/review.ts"

const BUTTON = "h-11 text-md lg:h-8 lg:px-3 lg:text-2sm"

/** One comment that somebody has reported, and whether it may stay. */
export function ReportedCard({ comment, onDone }: { comment: Reported; onDone: () => void }) {
  const { id, questionId, body, at, by, reports, held } = comment
  const question = useQuestion(questionId)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)

  const send = async (verdict: CommentVerdict) => {
    if (busy) return
    setProblem(null)
    setBusy(true)
    try {
      // After a double tap, the next one must not be under your finger yet.
      const [settled] = await Promise.all([settleComment(id, verdict), new Promise((done) => setTimeout(done, 400))])
      notify(...outcome(settled, questionId))
      return onDone()
    } catch (error) {
      setProblem((error as Error).message)
    }
    setBusy(false)
  }

  return (
    <li data-key={id}>
      <article id={id} tabIndex={-1} aria-label={body} aria-busy={busy} className="review-card">
        <div className="px-4 pt-3.5 pb-3">
          <p className="mb-1 flex items-center gap-2 text-2sm text-muted-foreground">
            <Avatar person={by} className="size-5 text-[0.5625rem]" />
            <span className="min-w-0 wrap-anywhere">{`${nameOf(by)}, ${ago(at, Date.now())}`}</span>
          </p>
          <p className="comment-words">{body}</p>
          <p className="comment-note mt-1.5">
            {question && (
              <>
                On{" "}
                <Link to={`/q/${questionId}#comments`} className="text-foreground underline underline-offset-2">
                  {question.body}
                </Link>{" "}
              </>
            )}
            {`Reported by ${plural(reports, "person", "people")}. `}
            {held ? "Nobody else can see it until you decide." : "Everybody else can still see it."}
          </p>
          <p role="alert" className="composer-problem">
            {problem}
          </p>
        </div>
        <div className="grid grid-cols-[repeat(auto-fit,minmax(7rem,1fr))] gap-2 border-t p-2.5 lg:flex lg:justify-end">
          <Confirm
            trigger={
              <Button variant="outline" size="lg" className={BUTTON}>
                Remove
              </Button>
            }
            title="Remove this comment?"
            action="Remove it"
            isDestructive
            onConfirm={() => void send({ action: "remove" })}
          >
            {`Nobody can see what ${nameOf(by)} has written here any more, not even they themselves. This can’t be undone.`}
          </Confirm>
          <Button size="lg" className={BUTTON} onClick={() => send({ action: "keep" })}>
            Keep it
          </Button>
        </div>
      </article>
    </li>
  )
}

/** What has become of it, which may have been somebody else's decision. */
function outcome({ done, already }: CommentSettled, questionId: string): [string, Notice["action"]?] {
  if (done === "gone") return ["That comment isn’t there any more."]
  if (done === "removed") return [already ? "That one has been removed already." : "Removed."]
  const see = { label: "See it", run: () => void navigate(`/q/${questionId}#comments`) }
  return [already ? "That one has been kept already." : "It stays.", see]
}

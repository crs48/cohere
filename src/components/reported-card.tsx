import { ArrowUpRight } from "lucide-react"
import { useState } from "react"
import { Avatar } from "@/components/avatar"
import { Confirm } from "@/components/confirm"
import { Out } from "@/components/out"
import { PostBody } from "@/components/talk"
import { Button } from "@/components/ui/button"
import { ago } from "@/lib/ago"
import { postOn } from "@/lib/bluesky"
import { type Notice, notify } from "@/lib/notice"
import { plural } from "@/lib/numbers"
import { nameOf } from "@/lib/people"
import { goesFor, settlePost } from "@/lib/review"
import { Link, navigate } from "@/lib/router"
import { cn } from "@/lib/utils"
import { useQuestion } from "@/sync/client"
import type { PostSettled, PostVerdict, Reported } from "../../shared/review.ts"

const BUTTON = "h-11 text-md lg:h-8 lg:px-3 lg:text-2sm"

interface Props {
  reported: Reported
  /** Says which ones are done with. That can be more than this one. */
  onDone: (isDone: (uri: string) => boolean) => void
}

/** One post that somebody has reported, and whether it may stay. */
export function ReportedCard({ reported: { uri, questionId, post, reports, held }, onDone }: Props) {
  const question = useQuestion(questionId)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  const name = post ? nameOf(post.by) : "whoever wrote it"

  const send = async (action: PostVerdict["action"]) => {
    if (busy) return
    setProblem(null)
    setBusy(true)
    try {
      // After a double tap, the next one must not be under your finger yet.
      const [settled] = await Promise.all([settlePost({ uri, action }), new Promise((done) => setTimeout(done, 400))])
      notify(...outcome(settled, questionId))
      return onDone(goesFor(uri, action))
    } catch (error) {
      setProblem((error as Error).message)
    }
    setBusy(false)
  }

  return (
    <li data-key={uri}>
      <article id={uri} tabIndex={-1} aria-label={`Reported post by ${name}`} aria-busy={busy} className="review-card">
        <div className="px-4 pt-3.5 pb-3">
          {post ? (
            <>
              <p className="mb-1 flex items-center gap-2 text-2sm text-muted-foreground">
                <Avatar person={post.by} className="size-5 text-[0.5625rem]" />
                <span className="min-w-0 wrap-anywhere">{`${name}, ${ago(post.at, Date.now())}`}</span>
              </p>
              <PostBody post={post} />
            </>
          ) : (
            <p className="post-note">Bluesky doesn’t answer right now, so what it says is missing here.</p>
          )}
          <p className="mt-2 text-2sm text-pretty text-muted-foreground lg:text-xs">
            {questionId === "proposals" && "On a proposal. "}
            {question && (
              <>
                On{" "}
                <Link to={`/q/${questionId}#talk`} className="text-foreground underline underline-offset-2">
                  {question.body}
                </Link>{" "}
              </>
            )}
            {reports > 0 ? `Reported by ${plural(reports, "person", "people")}. ` : "Reported a while ago. "}
            {held ? "Nobody else can see it here until you decide." : "Everybody else can still see it."}
          </p>
          <p className="post-foot">
            <Out href={postOn(uri)} className="post-act">
              <span>See it on Bluesky</span>
              <ArrowUpRight strokeWidth={1.75} aria-hidden />
            </Out>
          </p>
          <p role="alert" className="composer-problem">
            {problem}
          </p>
        </div>
        <div className="grid grid-cols-2 gap-2 border-t p-2.5 lg:flex lg:justify-end">
          <Confirm
            trigger={
              <Button variant="outline" size="lg" className={BUTTON}>
                Keep them out
              </Button>
            }
            title={`Keep ${name} out?`}
            action="Keep them out"
            isDestructive
            onConfirm={() => void send("keep out")}
          >
            Nothing that they post on Bluesky shows up here any more, and what is here already goes. They can still
            answer questions. This can only be undone in the database.
          </Confirm>
          <Confirm
            trigger={
              <Button variant="outline" size="lg" className={BUTTON}>
                Remove
              </Button>
            }
            title="Remove this post?"
            action="Remove it"
            isDestructive
            onConfirm={() => void send("remove")}
          >
            Nobody sees it here any more. On Bluesky, it stays. This can only be undone in the database.
          </Confirm>
          <Button size="lg" className={cn(BUTTON, "max-lg:col-span-full")} onClick={() => send("keep")}>
            Keep it
          </Button>
        </div>
      </article>
    </li>
  )
}

/** What has become of it, which may have been somebody else's decision. */
function outcome({ done, already }: PostSettled, questionId: string): [string, Notice["action"]?] {
  if (done === "gone") return ["That post isn’t there any more."]
  if (done === "removed") return [already ? "That one has been removed already." : "Removed."]
  if (done === "kept out")
    return [already ? "They have been kept out already." : "Nothing by them shows up here any more."]
  const see = {
    label: "See it",
    run: () => void navigate(questionId === "proposals" ? "/proposals" : `/q/${questionId}#talk`),
  }
  return [already ? "That one has been kept already." : "It stays.", see]
}

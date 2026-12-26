import { Flag, Trash2 } from "lucide-react"
import { type FormEvent, type KeyboardEvent, memo, type ReactElement, useEffect, useId, useRef, useState } from "react"
import { Avatar } from "@/components/avatar"
import { Confirm } from "@/components/confirm"
import { Keys } from "@/components/kbd"
import { Button } from "@/components/ui/button"
import { ago, useNow, when } from "@/lib/ago"
import { isNobody } from "@/lib/answering"
import { type Draft, explain, keepDraft, requestFor, savedDraft, takeWanted } from "@/lib/commenting"
import { lastInput } from "@/lib/cursor"
import { bits } from "@/lib/links"
import { useMakingRoom } from "@/lib/making-room"
import { notify, say } from "@/lib/notice"
import { plural } from "@/lib/numbers"
import { firstNameOf, nameOf, pageOf } from "@/lib/people"
import { Link, navigate } from "@/lib/router"
import { asking } from "@/lib/signin"
import { cn } from "@/lib/utils"
import { conversations, useConversation, useMe, useView } from "@/sync/client"
import { bodyLength } from "../../shared/ask.ts"
import { checkComment, MAX_COMMENT, tidyComment } from "../../shared/comments.ts"
import type { Me } from "../../shared/protocol.ts"
import type { Shown } from "../sync/conversations.ts"

/** Nobody has to think about how long a comment may be until it is about to get too long. */
const FEW = 60

/** What people have to say about a question, on its own page. */
export function Comments({ id }: { id: string }) {
  const { comments } = useView(id)
  const me = useMe()
  return (
    <section id="comments" tabIndex={-1} aria-labelledby={`${id}-comments`} className="scroll-mt-14 outline-none">
      <h2 id={`${id}-comments`} data-moves data-rise className="section-title ruled">
        {comments > 0 ? plural(comments, "comment") : "Comments"}
      </h2>
      <div data-moves data-rise className="px-5 pt-1.5 pb-9 lg:max-w-2xl">
        {me ? <Conversation id={id} me={me} /> : <Outside id={id} count={comments} />}
      </div>
    </section>
  )
}

/** Comments are in people's own names, so only those get to read them who are here in their own name as well. */
const Outside = ({ id, count }: { id: string; count: number }) => (
  <>
    <p className="mb-3 text-sm text-pretty text-muted-foreground lg:text-2sm">
      {count > 0
        ? "Sign in to read what people say, and to say something yourself."
        : "Sign in to say something about it."}
    </p>
    <Button
      variant="outline"
      size="lg"
      className="h-auto min-h-11 max-w-full py-1.5 whitespace-normal lg:min-h-8 lg:text-2sm"
      onClick={() => asking.set({ comment: id })}
    >
      Sign in with Bluesky
    </Button>
  </>
)

function Conversation({ id, me }: { id: string; me: Me }) {
  const { state, comments, next } = useConversation(id)
  const { comments: count } = useView(id)
  const list = useRef<HTMLOListElement>(null)
  useMakingRoom(list)
  const [busy, setBusy] = useState(false)
  const more = async () => {
    setBusy(true)
    await conversations.more(id).catch(() => notify("Older ones can’t be loaded right now. Try again in a moment."))
    setBusy(false)
  }
  return (
    <>
      <Writing key={id} id={id} me={me} />
      <ol ref={list} className="comments">
        {comments.map((comment) => (
          <Entry key={comment.id} question={id} comment={comment} isMine={comment.by.did === me.did} />
        ))}
      </ol>
      {state === "loading" && count > 0 && comments.length === 0 && (
        <div className="unknown mt-6 min-h-20" aria-hidden>
          <i />
          <i />
          <i />
        </div>
      )}
      {(state === "offline" || state === "partly") && (
        <p className="mt-5 text-sm text-pretty text-muted-foreground lg:text-2sm">
          {state === "offline"
            ? "What people say can’t be loaded right now. It comes up by itself once there is a connection."
            : "Some comments are missing, because Bluesky doesn’t answer right now. They come up by themselves."}
        </p>
      )}
      {next !== null && (
        <Button variant="outline" size="lg" className="mt-5 h-11 lg:h-8 lg:text-2sm" disabled={busy} onClick={more}>
          Show older ones
        </Button>
      )}
    </>
  )
}

/** Where a comment is written. What is in there stays until everybody can read it. */
function Writing({ id, me }: { id: string; me: Me }) {
  const [draft, setDraft] = useState(() => savedDraft(me.did, id))
  const [problem, setProblem] = useState<string | null>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (takeWanted(id)) field.current?.focus({ preventScroll: true })
  }, [id])
  const names = useId()
  const body = tidyComment(draft.text)
  const left = MAX_COMMENT - bodyLength(body)

  const change = (next: Draft) => {
    setDraft(next)
    keepDraft(me.did, id, next)
  }
  const send = async () => {
    const wrong = checkComment(body)
    if (wrong === "empty") return field.current!.focus()
    if (wrong) return setProblem(explain(wrong))
    if (isNobody()) return asking.set({ comment: id })
    const request = requestFor(draft, body)
    setProblem(null)
    setDraft({ text: "" })
    // The page may be gone before there is an answer.
    keepDraft(me.did, id, { text: draft.text, sent: request })
    // On a phone, its keyboard lies over what has been said.
    if (lastInput() === "touch") field.current!.blur()
    const trouble = await conversations.write(id, request)
    const isStillHere = field.current !== null
    // They may be writing the next one by now.
    const now = savedDraft(me.did, id)
    const isLast = now.sent?.id === request.id
    if (!trouble) {
      if (isLast) keepDraft(me.did, id, { text: "" })
      return say("Your comment is there.")
    }
    const back: Draft = isLast ? now : { text: `${request.body}\n\n${now.text}` }
    keepDraft(me.did, id, back)
    if (!isStillHere) {
      const look = { label: "Look", run: () => void navigate(`/q/${id}#comments`) }
      return notify("Your comment didn’t go out. It is still here.", look)
    }
    setDraft(back)
    setProblem(explain(trouble))
  }
  const submit = (event: FormEvent | KeyboardEvent) => {
    event.preventDefault()
    void send()
  }

  return (
    <form onSubmit={submit} noValidate>
      <div className="composer" data-small>
        <textarea
          ref={field}
          rows={1}
          value={draft.text}
          placeholder="What do you think, and why?"
          aria-label="Your comment"
          aria-describedby={`${names}-who ${names}-problem`}
          aria-invalid={left < 0 || undefined}
          onChange={(event) => {
            setProblem(null)
            change({ ...draft, text: event.target.value })
          }}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) submit(event)
          }}
        />
        <div className="flex flex-wrap items-center justify-end gap-x-3 gap-y-2 px-2.5 pb-2.5 lg:px-2 lg:pb-2">
          <p id={`${names}-who`} className="min-w-0 flex-[1_1_10rem] pl-1.5 text-xs text-pretty text-muted-foreground">
            Everyone who is signed in can read it, with your name on it.
          </p>
          {left <= FEW && (
            <p
              className="animate-in fade-in text-2sm text-muted-foreground data-wrong:text-destructive"
              data-wrong={left < 0 || undefined}
            >
              <span className="tabular-nums">{Math.abs(left)}</span> <span className="sr-only">characters </span>
              <span>{left < 0 ? "too many" : "left"}</span>
            </p>
          )}
          <Button
            type="submit"
            size="lg"
            variant={body ? "default" : "outline"}
            className={cn(
              "roomy relative px-3.5 text-md lg:h-7 lg:gap-2 lg:rounded-md lg:pr-1.5 lg:pl-2.5 lg:text-2sm",
              !body && "text-muted-foreground",
            )}
          >
            <span>Comment</span>
            <span className="contents max-lg:hidden" aria-hidden>
              <Keys of={["⌘", "Enter"]} className={body ? "on-primary" : undefined} />
            </span>
          </Button>
        </div>
      </div>
      <p id={`${names}-problem`} role="alert" className="composer-problem">
        {problem}
      </p>
    </form>
  )
}

interface EntryProps {
  question: string
  comment: Shown
  isMine: boolean
}

const Entry = memo(function Entry({ question, comment, isMine }: EntryProps) {
  const { id, by, body, at, reported, held, sending } = comment
  return (
    <li data-key={id} className="comment" data-sending={sending}>
      <Avatar person={by} className="size-8 text-xs lg:size-6 lg:text-[0.625rem]" />
      <div className="min-w-0">
        <p className="comment-head">
          <Link to={pageOf(by.did)}>{nameOf(by)}</Link>
          {sending ? <span>Sending…</span> : <Time at={at} />}
        </p>
        {reported ? (
          <p className="comment-note">You have reported this comment.</p>
        ) : (
          <p className="comment-words">
            <Words text={body} />
          </p>
        )}
        {held && (
          <p className="comment-note">
            Only you can see this right now. Several people have reported it, so we’ll look at it.
          </p>
        )}
      </div>
      {!sending &&
        !reported &&
        (isMine ? <Delete question={question} id={id} /> : <Report question={question} comment={comment} />)}
    </li>
  )
})

function Time({ at }: { at: number }) {
  const now = useNow()
  return (
    <time dateTime={new Date(at).toISOString()} data-tip={when(at)} data-tip-above>
      {ago(at, now)}
    </time>
  )
}

const Words = ({ text }: { text: string }) =>
  bits(text).map((bit, at) =>
    typeof bit === "string" ? (
      bit
    ) : (
      // biome-ignore lint/suspicious/noArrayIndexKey: the words of a comment stay in their order
      <a key={at} href={bit.url} target="_blank" rel="nofollow ugc noopener noreferrer">
        {bit.label}
      </a>
    ),
  )

/** What the focus was on is gone, so it goes back to where this began. */
const goBack = () => document.getElementById("comments")?.focus({ preventScroll: true })

const Delete = ({ question, id }: { question: string; id: string }) => (
  <Confirm
    trigger={act("Delete", <Trash2 className="size-4 lg:size-3.5" strokeWidth={1.75} aria-hidden />)}
    title="Delete your comment?"
    cancel="Keep it"
    action="Delete"
    doing="Deleting…"
    isDestructive
    onConfirm={async () => {
      await conversations.remove(question, id)
      goBack()
    }}
  >
    Nobody can read it any more after that. This can’t be undone.
  </Confirm>
)

const Report = ({ question, comment: { id, by } }: { question: string; comment: Shown }) => (
  <Confirm
    trigger={act("Report", <Flag className="size-4 lg:size-3.5" strokeWidth={1.75} aria-hidden />)}
    title="Report this comment?"
    action="Report it"
    doing="Reporting…"
    onConfirm={async () => {
      await conversations.report(question, id)
      goBack()
      notify("Thank you. We’ll look at it.")
    }}
  >
    {`You won’t see it any more, and the people who run Cohere will look at it. ${firstNameOf(by)} doesn’t hear of it.`}
  </Confirm>
)

const act = (name: string, icon: ReactElement) => (
  <button type="button" className="comment-act" aria-label={name} data-tip={name} data-tip-above>
    {icon}
  </button>
)

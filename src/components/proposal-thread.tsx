import { ArrowRight, ArrowUpRight, ChevronDown, Flag, Heart, MessageCircle } from "lucide-react"
import { useEffect, useRef, useState } from "react"
import { Avatar } from "@/components/avatar"
import { Confirm } from "@/components/confirm"
import { OriginalStatement } from "@/components/original-statement"
import { Out } from "@/components/out"
import { PostBody } from "@/components/talk"
import { Button } from "@/components/ui/button"
import { ConnectButton } from "@/components/writer"
import { ago, useNow, when } from "@/lib/ago"
import { postOn, profileOn } from "@/lib/bluesky"
import { notify } from "@/lib/notice"
import { formatCount, plural } from "@/lib/numbers"
import { nameOf } from "@/lib/people"
import { act, getProposals, proposalPath, usePostKey, type Writer } from "@/lib/proposals"
import { Link } from "@/lib/router"
import { cn } from "@/lib/utils"
import { store } from "@/sync/client"
import type { Proposal, ProposalPost } from "../../shared/proposals.ts"

interface ThreadProps {
  initial: Proposal
  writer: Writer
  expanded: boolean
  source: boolean
}

export function ProposalThread({ initial, writer, expanded, source }: ThreadProps) {
  const [post, update] = useState(initial)
  useEffect(() => update(initial), [initial])
  const [open, show] = useState(expanded)
  const [hidden, hide] = useState(false)
  const { uri, replies, more, question } = post
  const count = replies.length + more

  const posted = async (reply?: string) => {
    show(true)
    const page = await getProposals({ uri }, reply).catch(() => null)
    const next = page?.proposals[0]
    if (next) update(next)
  }

  if (hidden || post.reported) return <li className="thread post-note">You have reported this proposal.</li>
  return (
    <li className="thread">
      <Entry post={post} writer={writer} onPosted={posted} onReport={() => hide(true)}>
        {count > 0 && (
          <button type="button" className="post-act" aria-expanded={open} onClick={() => show(!open)}>
            <span>{plural(count, "reply", "replies")}</span>
            <ChevronDown className={cn("transition-transform", open && "rotate-180")} aria-hidden />
          </button>
        )}
      </Entry>
      {question && !source && (
        <div className="thread-more">
          <Link to={`/q/${question}`} className="post-act font-medium text-foreground">
            Answer the question <ArrowRight aria-hidden />
          </Link>
        </div>
      )}
      {open && replies.length > 0 && (
        <ol aria-label="Replies" className="max-sm:ml-3">
          {replies.map((reply) => (
            <li key={reply.uri}>
              <Entry
                post={reply}
                writer={writer}
                onPosted={posted}
                onReport={() =>
                  update((old) => ({
                    ...old,
                    replies: old.replies.map((item) => (item.uri === reply.uri ? { ...item, reported: true } : item)),
                  }))
                }
              />
            </li>
          ))}
        </ol>
      )}
      {open && more > 0 && (
        <Out className="thread-more post-act" href={postOn(uri)}>
          {plural(more, "more reply", "more replies")} on Bluesky <ArrowUpRight aria-hidden />
        </Out>
      )}
    </li>
  )
}

interface EntryProps {
  post: Proposal | ProposalPost
  writer: Writer
  onReport: () => void
  onPosted: (uri?: string) => void
  children?: React.ReactNode
}

function Entry({ post, writer, onReport, onPosted, children }: EntryProps) {
  const { at, by, uri } = post
  const { me, state } = writer
  const [replying, reply] = useState<"write" | "connect" | null>(null)
  const trigger = useRef<HTMLButtonElement>(null)
  const close = () => {
    reply(null)
    trigger.current?.focus({ preventScroll: true })
  }
  const now = useNow()
  const postUrl = postOn(uri)
  const connected = !!(state && state !== "failed" && state.connected && me)
  const canConnect = !!(state && state !== "failed" && state.enabled)
  const proposal = "body" in post
  const topic = proposal && post.topicId ? store.topics.get(post.topicId) : null
  if (post.reported) return <p className="post-note">You have reported this reply.</p>
  return (
    <article className="post" aria-label={`${proposal ? "Proposal" : "Reply"} by ${nameOf(by)}`}>
      <Avatar person={by} className="size-8 text-xs lg:size-6 lg:text-[0.625rem]" />
      <div className="min-w-0">
        <p className="post-head">
          <Out href={profileOn(by.did)}>{nameOf(by)}</Out>
          <time dateTime={new Date(at).toISOString()} data-tip={when(at)}>
            {ago(at, now)}
          </time>
        </p>
        {proposal ? (
          <h2 className="mt-1 text-base leading-snug font-medium text-pretty wrap-anywhere lg:text-md">
            <Link className="hover:underline underline-offset-2" to={proposalPath(uri)}>
              {post.body}
            </Link>
          </h2>
        ) : (
          <PostBody post={post} />
        )}
        {proposal && post.refines && <OriginalStatement id={post.refines} />}
        {topic && (
          <Link to={`/t/${topic.id}`} className="text-sm text-muted-foreground underline underline-offset-2">
            {topic.name}
          </Link>
        )}
        <div className="post-foot gap-y-4 py-1.5 lg:py-0.5">
          <Like post={post} writer={writer} connected={connected} />
          {canConnect || replying ? (
            <button
              ref={trigger}
              type="button"
              className="post-act"
              aria-expanded={!!replying}
              onClick={() => reply(replying ? null : connected ? "write" : "connect")}
            >
              <MessageCircle strokeWidth={1.75} aria-hidden /> Reply
            </button>
          ) : (
            <Out href={postUrl} className="post-act">
              <MessageCircle strokeWidth={1.75} aria-hidden /> Reply
            </Out>
          )}
          {children}
          <Out href={postUrl} className="post-act">
            Bluesky <ArrowUpRight strokeWidth={1.75} aria-hidden />
          </Out>
        </div>
        {replying &&
          (replying === "write" && me ? (
            <Reply
              post={post}
              writer={writer}
              onClose={close}
              onPosted={(uri) => {
                close()
                onPosted(uri)
              }}
            />
          ) : (
            <div className="mt-3 flex flex-wrap items-center gap-3">
              <ConnectButton writer={writer} />
              <Out className="min-w-0 text-sm wrap-anywhere underline" href={postUrl}>
                Reply on Bluesky
              </Out>
            </div>
          ))}
      </div>
      {me && me.did !== by.did && (
        <Confirm
          trigger={
            <button type="button" className="post-report" aria-label="Report" data-tip="Report">
              <Flag className="size-4 lg:size-3.5" strokeWidth={1.75} aria-hidden />
            </button>
          }
          title="Report this post?"
          action="Report it"
          doing="Reporting…"
          onConfirm={async () => {
            const result = await act({ action: "report", uri })
            if ("error" in result) throw new Error(result.error)
            onReport()
            notify("Thank you. We’ll look at it.")
          }}
        >
          We’ll hide it from you and review it on Cohere. To report it to Bluesky as well, open it there.
        </Confirm>
      )}
    </article>
  )
}

function Like({ post, writer, connected }: Pick<EntryProps, "post" | "writer"> & { connected: boolean }) {
  const [busy, setBusy] = useState(false)
  const [changed, setChanged] = useState<{ post: ProposalPost; liked: boolean }>()
  const { uri, cid } = post
  const liked = changed?.post === post ? changed.liked : post.liked
  const count = Math.max(0, post.likes + Number(!!liked) - Number(!!post.liked))
  const label = liked ? "Unlike on Bluesky" : "Like on Bluesky"
  const content = (
    <>
      <Heart aria-hidden strokeWidth={1.75} fill={liked ? "currentColor" : "none"} />
      <span>{count ? formatCount(count) : "Like"}</span>
    </>
  )

  const toggle = async () => {
    if (busy || liked === undefined) return
    setBusy(true)
    const result = await act({ action: liked ? "unlike" : "like", uri, cid })
    setBusy(false)
    if ("error" in result) return notify(writer.problem(result))
    setChanged({ post, liked: !liked })
  }

  if (!connected || liked === undefined)
    return (
      <Out href={postOn(uri)} className="post-act" aria-label={`View ${plural(count, "like")} on Bluesky`}>
        {content}
      </Out>
    )
  return (
    <button
      type="button"
      className="post-act aria-pressed:text-foreground disabled:opacity-50"
      aria-label={`${label}, ${plural(count, "like")}`}
      data-tip={label}
      aria-pressed={liked}
      disabled={busy}
      onClick={toggle}
    >
      {content}
    </button>
  )
}

const ACTION = "h-auto min-h-10 max-w-full py-1 wrap-anywhere whitespace-normal lg:min-h-8"

const characters = typeof Intl.Segmenter === "function" ? new Intl.Segmenter() : null

function Reply({
  post,
  writer,
  onClose,
  onPosted,
}: Pick<EntryProps, "post" | "writer" | "onPosted"> & {
  onClose: () => void
}) {
  const field = useRef<HTMLTextAreaElement>(null)
  useEffect(() => field.current?.focus(), [])
  const [text, setText] = useState("")
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState("")
  const keyFor = usePostKey()
  const body = text.trim()
  const length = characters ? [...characters.segment(body)].length : [...body].length
  const tooLong = length > 300 || new TextEncoder().encode(body).length > 3_000

  const { state } = writer
  const connected = state && state !== "failed" && state.connected
  // A grant can expire while somebody is writing. Keep the editor open until they have a copy.
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text)
      notify("Reply copied. You can paste it after reconnecting.")
    } catch {
      field.current?.focus()
      field.current?.select()
      notify("Your reply is selected. Copy it before reconnecting.")
    }
  }

  const send = async () => {
    if (!connected || busy || tooLong || !body) return
    setBusy(true)
    const result = await act({ action: "reply", uri: post.uri, cid: post.cid, key: keyFor(body), body })
    setBusy(false)
    if ("error" in result) return setError(writer.problem(result))
    notify("Reply posted on Bluesky.")
    onPosted(result.uri)
  }

  return (
    <div className="mt-3">
      <p className="mb-2 text-2sm wrap-anywhere text-muted-foreground">{`Public reply as @${writer.me!.handle}`}</p>
      <div className="composer">
        <textarea
          rows={2}
          ref={field}
          onKeyDown={(event) => {
            if (event.key !== "Escape" || event.nativeEvent.isComposing || busy || body) return
            event.preventDefault()
            onClose()
          }}
          aria-label={`Reply to ${nameOf(post.by)}`}
          value={text}
          placeholder="Suggest a change or share a thought…"
          readOnly={busy}
          onChange={(event) => {
            setText(event.target.value)
            setError("")
          }}
        />
        <div className="flex flex-wrap items-center justify-end gap-2 p-2">
          <span className="mr-auto text-2sm wrap-anywhere text-muted-foreground tabular-nums">{`${length}/300`}</span>
          <Button type="button" className={ACTION} variant="ghost" disabled={busy} onClick={onClose}>
            Cancel
          </Button>
          {connected ? (
            <Button type="button" className={ACTION} disabled={!body || tooLong || busy} onClick={send}>
              {busy ? "Posting…" : "Reply on Bluesky"}
            </Button>
          ) : (
            body && (
              <Button type="button" className={ACTION} onClick={copy}>
                Copy reply
              </Button>
            )
          )}
        </div>
      </div>
      {state && !connected && (
        <div className="mt-3 space-y-2 text-2sm wrap-anywhere text-muted-foreground">
          {body && <p>Copy your reply before leaving this page to reconnect.</p>}
          {state === "failed" ? (
            <Button type="button" className={ACTION} variant="outline" onClick={writer.refresh}>
              Try again
            </Button>
          ) : (
            state.enabled && <ConnectButton writer={writer} />
          )}
        </div>
      )}
      {(error || tooLong) && (
        <p role="alert" className="composer-problem">
          {error || "Shorten your reply."}
        </p>
      )}
    </div>
  )
}

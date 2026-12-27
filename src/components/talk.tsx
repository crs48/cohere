import { ArrowUpRight, Flag, Heart, MessageCircle } from "lucide-react"
import { type ComponentProps, type ReactNode, useEffect, useRef, useState } from "react"
import { Avatar } from "@/components/avatar"
import { Confirm } from "@/components/confirm"
import { Button, buttonVariants } from "@/components/ui/button"
import { ago, useNow, when } from "@/lib/ago"
import { composerFor, postOn, profileOn, siteOf } from "@/lib/bluesky"
import { useMakingRoom } from "@/lib/making-room"
import { notify } from "@/lib/notice"
import { formatCount, plural } from "@/lib/numbers"
import { firstNameOf, nameOf, pageOf } from "@/lib/people"
import { Link } from "@/lib/router"
import { asking } from "@/lib/signin"
import { takeWanted } from "@/lib/talking"
import { cn } from "@/lib/utils"
import { conversations, useConversation, useMe, useView } from "@/sync/client"
import type { Post, Thread } from "../../shared/talk.ts"

/** With very large letters, a button can take more than one line. */
const WRAPS = "h-auto min-h-11 max-w-full py-1.5 whitespace-normal lg:min-h-8 lg:text-2sm"

/** What people say about a question on Bluesky, on its own page. */
export function Talk({ id }: { id: string }) {
  const { posts } = useView(id)
  return (
    <section id="talk" tabIndex={-1} aria-labelledby={`${id}-talk`} className="scroll-mt-14 outline-none">
      <h2 id={`${id}-talk`} data-moves data-rise className="section-title ruled">
        {posts > 0 ? `${plural(posts, "post")} on Bluesky` : "On Bluesky"}
      </h2>
      <div data-moves data-rise className="px-5 pt-1.5 pb-9 lg:max-w-2xl">
        <Conversation key={id} id={id} />
      </div>
    </section>
  )
}

function Conversation({ id }: { id: string }) {
  const { state, threads, next, forMembers } = useConversation(id)
  const { posts } = useView(id)
  const me = useMe()
  const list = useRef<HTMLOListElement>(null)
  useMakingRoom(list)
  const [busy, setBusy] = useState(false)
  const more = async () => {
    setBusy(true)
    await conversations.more(id).catch(() => notify("Older ones can’t be loaded right now. Try again in a moment."))
    setBusy(false)
  }
  const isCut = state === "offline" || state === "partly"
  const isQuiet = posts === 0 && threads.length === 0 && !isCut
  return (
    <>
      <Begin id={id} isQuiet={isQuiet} />
      <ol ref={list} className="threads">
        {threads.map((thread) => (
          <Said key={thread.uri} question={id} thread={thread} me={me?.did ?? null} />
        ))}
      </ol>
      {state === "loading" && posts > 0 && threads.length === 0 && (
        <div className="unknown mt-6 min-h-20" aria-hidden>
          <i />
          <i />
          <i />
        </div>
      )}
      {isCut && (
        <p className="mt-5 text-sm text-pretty text-muted-foreground lg:text-2sm">
          {state === "offline"
            ? "What people say can’t be loaded right now. It comes up by itself once there is a connection."
            : "Some posts are missing, because Bluesky doesn’t answer right now. They come up by themselves."}
        </p>
      )}
      {next !== null && (
        <Button variant="outline" size="lg" className="mt-5 h-11 lg:h-8 lg:text-2sm" disabled={busy} onClick={more}>
          Show older ones
        </Button>
      )}
      {forMembers && !me && <ForMembers />}
    </>
  )
}

/** Whoever wants to say something does that on Bluesky, and it comes back here. */
function Begin({ id, isQuiet }: { id: string; isQuiet: boolean }) {
  const way = useRef<HTMLAnchorElement>(null)
  useEffect(() => {
    if (takeWanted(id)) way.current?.focus({ preventScroll: true })
  }, [id])
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
      <Out
        ref={way}
        href={composerFor(id)}
        className={cn(buttonVariants({ variant: "outline", size: "lg" }), WRAPS, "talk-begin")}
      >
        <span>Talk about it on Bluesky</span>
        <ArrowUpRight className="size-4 text-muted-foreground lg:size-3.5" strokeWidth={1.75} aria-hidden />
      </Out>
      <p className="flex-[1_1_14rem] text-sm text-pretty text-muted-foreground lg:text-2sm">
        {isQuiet
          ? "Nobody has yet. Your post shows up here, as long as you leave the link in it."
          : "Your post shows up here, as long as you leave the link in it."}
      </p>
    </div>
  )
}

/** On Bluesky, people can ask that only those get to see them who are signed in. That goes for here as well. */
const ForMembers = () => (
  <div className="mt-5 text-sm text-muted-foreground lg:text-2sm">
    <p className="mb-3 text-pretty">Some people only show their posts to whoever is signed in.</p>
    <Button variant="outline" size="lg" className={cn(WRAPS, "text-foreground")} onClick={() => asking.set({})}>
      Sign in with Bluesky
    </Button>
  </div>
)

/** A post, and the first of what others have said about it. */
function Said({ question, thread, me }: { question: string; thread: Thread; me: string | null }) {
  const { uri, replies, more } = thread
  return (
    <li data-key={uri} className="thread">
      <Entry question={question} post={thread} me={me} />
      {replies.length > 0 && (
        <ol aria-label="Replies">
          {replies.map((reply) => (
            <li key={reply.uri}>
              <Entry question={question} post={reply} me={me} />
            </li>
          ))}
        </ol>
      )}
      {more > 0 && (
        <Out href={postOn(uri)} className="post-act thread-more">
          <span>{`${plural(more, "more reply", "more replies")} on Bluesky`}</span>
          <ArrowUpRight strokeWidth={1.75} aria-hidden />
        </Out>
      )}
    </li>
  )
}

function Entry({ question, post, me }: { question: string; post: Post; me: string | null }) {
  const { uri, by, here, at, reported } = post
  return (
    <article className="post" aria-label={`${nameOf(by)} on Bluesky`}>
      <Avatar person={by} className="size-8 text-xs lg:size-6 lg:text-[0.625rem]" />
      <div className="min-w-0">
        <p className="post-head">
          {/* Only whoever is signed in can open somebody's page here. */}
          {here && me ? (
            <Link to={pageOf(by.did)}>{nameOf(by)}</Link>
          ) : (
            <Out href={profileOn(by.did)}>{nameOf(by)}</Out>
          )}
          <Time at={at} />
        </p>
        {reported ? <p className="post-note">You have reported this post.</p> : <PostBody post={post} />}
        {!reported && (
          <p className="post-foot">
            <Out href={postOn(uri)} className="post-act" aria-label={`Reply to ${nameOf(by)} on Bluesky`}>
              <MessageCircle strokeWidth={1.75} aria-hidden />
              <span>Reply</span>
            </Out>
            <Likes count={post.likes} />
          </p>
        )}
      </div>
      {me && me !== by.did && !reported && <Report question={question} post={post} />}
    </article>
  )
}

/** What a post says, and what comes with it. */
export function PostBody({ post: { uri, words, lang, link, media, quotes } }: { post: Post }) {
  const hasMore = Boolean(link || media || quotes)
  return (
    <>
      {words.length > 0 && (
        <p className="post-words" lang={lang}>
          {/* Each part has a place of its own, because a browser that translates the page takes the words apart. */}
          {words.map((part, at) =>
            typeof part === "string" ? (
              // biome-ignore lint/suspicious/noArrayIndexKey: the words of a post stay in their order
              <span key={at}>{part}</span>
            ) : (
              // biome-ignore lint/suspicious/noArrayIndexKey: the words of a post stay in their order
              <Out key={at} href={part[1]}>
                {part[0]}
              </Out>
            ),
          )}
        </p>
      )}
      {words.length === 0 && !hasMore && <p className="post-note">Shared this question.</p>}
      {link && (
        <Out href={link.url} className="post-link">
          <span>{link.title || siteOf(link.url)}</span>
          <span>{siteOf(link.url)}</span>
        </Out>
      )}
      {(media || quotes) && (
        <p className="post-note">
          {quotes && <Elsewhere to={postOn(quotes.uri)}>{`Quotes ${quotes.name}`}</Elsewhere>}
          {media && <Elsewhere to={postOn(uri)}>{media === "picture" ? "With a picture" : "With a video"}</Elsewhere>}
        </p>
      )}
    </>
  )
}

const Elsewhere = ({ to, children }: { to: string; children: string }) => (
  <Out href={to} className="post-act">
    <span>{children}</span>
    <ArrowUpRight strokeWidth={1.75} aria-hidden />
  </Out>
)

function Likes({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <span className="post-likes">
      <Heart strokeWidth={1.75} aria-hidden />
      <span>{formatCount(count)}</span>
      <span className="sr-only">{count === 1 ? " like" : " likes"}</span>
    </span>
  )
}

function Time({ at }: { at: number }) {
  const now = useNow()
  return (
    <time dateTime={new Date(at).toISOString()} data-tip={when(at)} data-tip-above>
      {ago(at, now)}
    </time>
  )
}

/** Leads to some other site. What people link to is their business, and that site does not hear where they came from. */
export const Out = (props: ComponentProps<"a"> & { children: ReactNode }) => (
  <a target="_blank" rel="nofollow ugc noopener noreferrer" {...props} />
)

const Report = ({ question, post: { uri, by } }: { question: string; post: Post }) => (
  <Confirm
    trigger={
      <button type="button" className="post-report" aria-label="Report" data-tip="Report" data-tip-above>
        <Flag className="size-4 lg:size-3.5" strokeWidth={1.75} aria-hidden />
      </button>
    }
    title="Report this post?"
    action="Report it"
    doing="Reporting…"
    onConfirm={async () => {
      await conversations.report(question, uri)
      // What the focus was on is gone, so it goes back to where this began.
      document.getElementById("talk")?.focus({ preventScroll: true })
      notify("Thank you. We’ll look at it.")
    }}
  >
    {`You won’t see it here any more, and the people who run Cohere will look at it. ${firstNameOf(by)} doesn’t hear of it. To report it to Bluesky as well, open it there.`}
  </Confirm>
)

import { ArrowUpRight, Flag, Heart, MessageCircle, Trash2 } from "lucide-react"
import { type ComponentProps, type RefObject, useEffect, useLayoutEffect, useRef, useState } from "react"
import { Avatar } from "@/components/avatar"
import { Confirm } from "@/components/confirm"
import { Out } from "@/components/out"
import { Reply, SayIt } from "@/components/say"
import { Steady } from "@/components/steady"
import { Button, buttonVariants } from "@/components/ui/button"
import { ago, useNow, when } from "@/lib/ago"
import { threadOf, withAnswered } from "@/lib/answered"
import { composerFor, postOn, profileOn, siteOf } from "@/lib/bluesky"
import { drafts } from "@/lib/drafts"
import { land, type Spot } from "@/lib/flight"
import { useMakingRoom } from "@/lib/making-room"
import { isCalm } from "@/lib/motion"
import { type Answer, nest } from "@/lib/nesting"
import { notify } from "@/lib/notice"
import { formatCount, plural } from "@/lib/numbers"
import { firstNameOf, nameOf, pageOf } from "@/lib/people"
import { followFocus } from "@/lib/post-mark"
import { Link } from "@/lib/router"
import { asking } from "@/lib/signin"
import { takeWanted, takeWantedReply, wantedReply } from "@/lib/talking"
import { cn } from "@/lib/utils"
import { conversations, useConversation, useMe, usePosting, usePosts } from "@/sync/client"
import type { Post, Thread } from "../../shared/talk.ts"

/** With very large letters, a button can take more than one line. */
const WRAPS = "h-auto min-h-11 max-w-full py-1.5 whitespace-normal lg:min-h-8 lg:text-2sm"

/** What people say about a question on Bluesky, on its own page, and where they say it. */
export function Talk({ id }: { id: string }) {
  const posts = usePosts(id)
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

/** What a post needs to know about answering: which one is being answered right now, and what to do about it. */
interface Replying {
  /** Whether somebody can write here at all. Where not, an answer is written on Bluesky. */
  isHere: boolean
  /** Where the post is that somebody is answering, if any. Only one at a time. */
  to: string | null
  toggle: (uri: string) => void
  done: (to: string, reply: Post, from: Spot | null) => void
  leave: (from: string) => void
  resized: () => void
}

const isShown = (threads: Thread[], uri: string): boolean =>
  threads.some((thread) => thread.uri === uri || thread.replies.some((reply) => reply.uri === uri))
const isWritingIn = (list: HTMLElement | null): boolean =>
  document.activeElement instanceof HTMLTextAreaElement && (list?.contains(document.activeElement) ?? false)

function Conversation({ id }: { id: string }) {
  const { state, threads: listed, next, forMembers, whole } = useConversation(id)
  const posts = usePosts(id)
  const me = useMe()
  const isHere = usePosting() !== "off"
  const list = useRef<HTMLOListElement>(null)
  const [to, setTo] = useState<string | null>(null)
  const open = useRef(to)
  open.current = to
  // The post that somebody is answering stays on the page whatever becomes of it, and with it the field below it. They
  // hear that it is gone when they send their answer, and until then not a letter of theirs goes anywhere.
  const answered = useRef<Thread | null>(null)
  const threads = withAnswered(listed, isHere ? to : null, answered.current)
  answered.current = to === null ? null : (threadOf(threads, to) ?? null)
  // While somebody writes in the list, nothing in it moves by itself: the page keeps their field where it is instead
  // (see Steady). Making room for the field that they have just asked for is another matter.
  const held = useRef(to)
  const resized = useMakingRoom(list, {
    within: ".thread, .thread ol, .thread li",
    isHeld: () => {
      const isSame = held.current === to
      held.current = to
      return isSame && isWritingIn(list.current)
    },
  })
  const [busy, setBusy] = useState(false)
  const more = async () => {
    setBusy(true)
    await conversations.more(id).catch(() => notify("Older ones can’t be loaded right now. Try again in a moment."))
    setBusy(false)
  }
  const find = (uri: string, what = "") =>
    list.current?.querySelector<HTMLElement>(`[data-post="${CSS.escape(uri)}"] ${what}`) ?? null

  // What has just been written goes to its place, once it has one. The focus goes along with an answer, because the
  // field that it was in has gone, and stays in the other field for whatever comes next.
  const [written, setWritten] = useState<{ to: string | null; uri: string; from: Spot | null } | null>(null)
  useLayoutEffect(() => {
    if (!written) return
    setWritten(null)
    const { to, uri, from } = written
    const place = find(uri)
    if (to !== null) {
      // In a thread that is not shown here, it has no place. Then the post that it answers is the nearest thing.
      const post = place ?? find(to) ?? document.getElementById("talk")
      post?.focus({ preventScroll: true })
      // This has to be before it sets off, or the page goes to where it is then and not to where it lands.
      post?.scrollIntoView({ block: "nearest", behavior: isCalm() ? "auto" : "smooth" })
    }
    if (place && from) land(place, from)
  })

  // Whoever is back from Bluesky in the middle of an answer finds it open again, with what they wrote. The post
  // that it answers may be further down in its thread than the list shows, so its thread is asked for once.
  const wanted = wantedReply(id)
  const [looked, setLooked] = useState<"no" | "looking" | "done">("no")
  useEffect(() => {
    if (!wanted || !isHere || state === "loading" || looked === "looking") return
    if (isShown(threads, wanted)) setTo(wanted)
    else if (looked === "no") {
      setLooked("looking")
      const look = conversations.open(id, wanted).catch(() => false)
      void look.then(() => setLooked("done"))
      return
    }
    takeWantedReply()
  }, [id, wanted, isHere, state, threads, looked])

  const leave = (from: string) => {
    setTo(null)
    find(from, "button[aria-expanded]")?.focus({ preventScroll: true })
  }
  const replying: Replying = {
    isHere,
    to: isHere ? to : null,
    // The button that opened it closes it as well, and then has the focus that was in the field.
    toggle: (uri) => (to === uri ? leave(uri) : setTo(uri)),
    done: (from, reply, spot) => {
      // They may have gone on to answer somebody else while this one was on its way.
      if (open.current !== from) return
      setTo(null)
      setWritten({ to: from, uri: reply.uri, from: spot })
    },
    leave,
    resized,
  }
  const isCut = state === "offline" || state === "partly"
  const isQuiet = posts === 0 && threads.length === 0 && !isCut
  return (
    <>
      <Begin id={id} isQuiet={isQuiet} me={me} onDone={({ uri }, from) => setWritten({ to: null, uri, from })} />
      <Steady within={list}>
        <ol ref={list} className="threads" onFocus={followFocus}>
          {threads.map((thread) => (
            <Said
              key={thread.uri}
              question={id}
              thread={thread}
              isWhole={whole.includes(thread.uri)}
              me={me?.did ?? null}
              replying={replying}
            />
          ))}
        </ol>
      </Steady>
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

/**
 * Where somebody joins in: with a field, where posts can be written from here, and with the way to Bluesky where they
 * cannot. One can take the place of the other while somebody is on it, and then the focus stays.
 */
function Begin({ id, isQuiet, ...writing }: Pick<ComponentProps<typeof SayIt>, "id" | "isQuiet" | "me" | "onDone">) {
  const isHere = usePosting() !== "off"
  const handOver = useRef(false)
  if (isHere) return <SayIt id={id} isQuiet={isQuiet} handOver={handOver} {...writing} />
  return <OnBluesky id={id} isQuiet={isQuiet} handOver={handOver} />
}

/** Whoever wants to say something does that on Bluesky, and it comes back here. */
function OnBluesky({ id, isQuiet, handOver }: { id: string; isQuiet: boolean; handOver: RefObject<boolean> }) {
  const way = useRef<HTMLAnchorElement>(null)
  useLayoutEffect(() => {
    const { current } = way
    const isWanted = takeWanted(id)
    if (handOver.current || isWanted) current?.focus({ preventScroll: true })
    handOver.current = false
    return () => {
      handOver.current = document.activeElement === current
    }
  }, [id, handOver])
  return (
    <div className="flex flex-wrap items-center gap-x-4 gap-y-2.5">
      <Out
        ref={way}
        // What they began to write here, when that was still possible, goes along.
        href={composerFor(id, drafts.of(id)?.text)}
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

interface Shown {
  question: string
  me: string | null
  replying: Replying
}

/** A post, and what others have said about it: the first of that, or all of it once somebody has asked for the rest. */
function Said({ thread, isWhole, ...shown }: Shown & { thread: Thread; isWhole: boolean }) {
  const { uri, replies, more } = thread
  const { question } = shown
  const item = useRef<HTMLLIElement>(null)
  const [opening, setOpening] = useState(false)
  // What was there before the rest came, and where the focus was, so that it can go to the first of what is new.
  const before = useRef<{ known: Set<string>; focus: Element | null }>(null)
  const openUp = async () => {
    setOpening(true)
    before.current = { known: new Set(replies.map((reply) => reply.uri)), focus: document.activeElement }
    try {
      if (!(await conversations.open(question, uri))) notify("That post isn’t there any more.")
    } catch {
      before.current = null
      notify("The rest can’t be loaded right now. Try again in a moment.")
    }
    setOpening(false)
  }
  useEffect(() => {
    const was = before.current
    if (opening || !was) return
    before.current = null
    const { known, focus } = was
    // The button is gone. It had the focus, except in Safari, which leaves that where it was when a button is pressed.
    // Whoever has gone elsewhere in the meantime stays there, and so does whoever is writing.
    const now = document.activeElement
    const isElsewhere = now !== focus && !now?.matches("body, main") && !item.current?.contains(now)
    if (isElsewhere || now?.matches("textarea, input")) return
    const first = replies.find((reply) => !known.has(reply.uri))
    const post = item.current?.querySelector<HTMLElement>(`[data-post="${CSS.escape((first ?? thread).uri)}"]`)
    post?.focus({ preventScroll: true })
  }, [opening, replies, thread])
  const answers = nest(uri, replies)
  return (
    <li ref={item} data-key={uri} data-led={answers.length + more > 0 || undefined} className="thread">
      <Entry post={thread} {...shown} />
      {answers.length > 0 && <Answers to={uri} answers={answers} label="Replies" {...shown} />}
      {more > 0 &&
        (isWhole ? (
          <Out href={postOn(uri)} className="post-act thread-more" data-key={`${uri} more`}>
            <span>{`${plural(more, "more reply", "more replies")} on Bluesky`}</span>
            <ArrowUpRight strokeWidth={1.75} aria-hidden />
          </Out>
        ) : (
          <button
            type="button"
            className="post-act thread-more"
            data-key={`${uri} more`}
            disabled={opening}
            aria-busy={opening || undefined}
            onClick={openUp}
          >
            <span>{`Show ${plural(more, "more reply", "more replies")}`}</span>
          </button>
        ))}
    </li>
  )
}

/** Each answer, and below it what was said to that, a step further in. */
function Answers({ to, answers, label, ...shown }: Shown & { to: string; answers: Answer[]; label?: string }) {
  return (
    <ol aria-label={label} data-key={`${to} answers`}>
      {answers.map(({ post, to, answers }) => (
        <li key={post.uri} data-key={post.uri} data-led={answers.length > 0 || undefined}>
          <Entry post={post} isAnswer to={to} {...shown} />
          {answers.length > 0 && <Answers to={post.uri} answers={answers} {...shown} />}
        </li>
      ))}
    </ol>
  )
}

function Entry({ question, post, to, isAnswer, me, replying }: Shown & { post: Post; to?: Post; isAnswer?: boolean }) {
  const { uri, by, here, at, reported } = post
  const isAnswered = replying.to === uri
  return (
    <>
      {/* It can take the focus, for when it is new and what led to it has gone. */}
      <article className="post" aria-label={`${nameOf(by)} on Bluesky`} data-post={uri} tabIndex={-1}>
        <i className="post-mark" aria-hidden />
        <Avatar
          person={by}
          className={cn("post-face size-6 text-[0.625rem]", !isAnswer && "max-lg:size-8 max-lg:text-xs")}
        />
        <div className="min-w-0">
          <p className="post-head">
            {/* Only whoever is signed in can open somebody's page here. */}
            {here && me ? (
              <Link to={pageOf(by.did)}>{nameOf(by)}</Link>
            ) : (
              <Out href={profileOn(by.did)}>{nameOf(by)}</Out>
            )}
            {to && <span className="post-to">{`to ${firstNameOf(to.by)}`}</span>}
            <Time at={at} />
          </p>
          {reported ? <p className="post-note">You have reported this post.</p> : <PostBody post={post} />}
          {!reported && (
            <p className="post-foot">
              {replying.isHere ? (
                <button
                  type="button"
                  className="post-act post-reply"
                  aria-label={`Reply to ${nameOf(by)}`}
                  aria-expanded={isAnswered}
                  onClick={() => replying.toggle(uri)}
                >
                  <MessageCircle strokeWidth={1.75} aria-hidden />
                  <span>Reply</span>
                  <kbd className="key" data-key="r" aria-hidden>
                    R
                  </kbd>
                </button>
              ) : (
                <Out
                  href={postOn(uri)}
                  className="post-act post-reply"
                  aria-label={`Reply to ${nameOf(by)} on Bluesky`}
                >
                  <MessageCircle strokeWidth={1.75} aria-hidden />
                  <span>Reply</span>
                </Out>
              )}
              <Likes count={post.likes} />
            </p>
          )}
        </div>
        {me === by.did ? <Delete uri={uri} /> : me && !reported && <Report question={question} post={post} />}
      </article>
      {isAnswered && (
        <Reply
          question={question}
          to={post}
          onDone={(reply, from) => replying.done(uri, reply, from)}
          onLeave={() => replying.leave(uri)}
          onResize={replying.resized}
        />
      )}
    </>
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

/** Cohere was not given the right to delete a post, on purpose. So that is done where the post is. */
const Delete = ({ uri }: { uri: string }) => (
  <Out
    href={postOn(uri)}
    className="post-report"
    aria-label="Delete on Bluesky"
    data-tip="Delete on Bluesky"
    data-tip-above
  >
    <Trash2 className="size-4 lg:size-3.5" strokeWidth={1.75} aria-hidden />
  </Out>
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

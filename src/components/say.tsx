import { ArrowUpRight } from "lucide-react"
import { type KeyboardEvent, type RefObject, useEffect, useId, useLayoutEffect, useRef } from "react"
import { Avatar } from "@/components/avatar"
import { Out } from "@/components/out"
import { ACT, ACTS, Counter, Field, goOnIn, LINE, Sends } from "@/components/say-field"
import { Button } from "@/components/ui/button"
import { composerFor } from "@/lib/bluesky"
import { goToPosts } from "@/lib/conversing"
import { type Spot, spotIn } from "@/lib/flight"
import { isCalm } from "@/lib/motion"
import { holdOn, isHolding } from "@/lib/part"
import { firstNameOf } from "@/lib/people"
import { useSaying } from "@/lib/saying"
import { takeWanted } from "@/lib/talking"
import { cn } from "@/lib/utils"
import type { Person } from "../../shared/protocol.ts"
import type { Post } from "../../shared/talk.ts"

/**
 * Where somebody writes a post about a question. It becomes a post of theirs on Bluesky, and is on this page at once.
 * `handOver` says whether the focus was on what stood here before, and is told whether it is on this when it goes.
 */
export function SayIt({
  id,
  isQuiet,
  me,
  handOver,
  onDone,
}: {
  id: string
  isQuiet: boolean
  me: Person | null
  handOver: RefObject<boolean>
  /** The post is there. What it says stood in the field until then, at this place on the screen. */
  onDone: (post: Post, from: Spot | null) => void
}) {
  const saying = useSaying({ question: id, parent: null })
  const field = useRef<HTMLTextAreaElement>(null)
  const line = useId()
  useLayoutEffect(() => {
    const { current } = field
    const isWanted = takeWanted(id)
    if (handOver.current || isWanted) goOnIn(current)
    handOver.current = false
    return () => {
      handOver.current = document.activeElement === current
    }
  }, [id, handOver])
  const send = async () => {
    // Safari leaves the focus where it was when a button is pressed, and it belongs here for what comes next.
    field.current?.focus({ preventScroll: true })
    const post = await saying.send()
    if (post) onDone(post, field.current && spotIn(field.current))
  }
  return (
    <div className="saying">
      {me && <Avatar person={me} className="size-6 text-[0.625rem] max-lg:hidden" />}
      <Field
        field={field}
        saying={saying}
        label="Say something about this question"
        placeholder="What do you think?"
        describedBy={line}
        className="talk-begin"
        onSend={send}
        onDown={goToPosts}
      >
        <p id={line} className={LINE}>
          {isQuiet
            ? "Nobody has yet. It becomes a post of yours on Bluesky, with this question attached."
            : "It becomes a post of yours on Bluesky, with this question attached."}
        </p>
        <div className={ACTS}>
          <Counter saying={saying} className="mr-1" />
          <Out
            href={composerFor(id, saying.text)}
            className="post-act say-away"
            data-tip="Write it on Bluesky instead"
            data-tip-above
          >
            <span className="sr-only">Write it on Bluesky instead</span>
            <ArrowUpRight strokeWidth={1.75} aria-hidden />
          </Out>
          <Button size="lg" className={ACT} disabled={!saying.isFit || saying.isBusy} onClick={send}>
            {saying.isBusy ? "Posting…" : "Post"}
            {!saying.isBusy && <Sends />}
          </Button>
        </div>
      </Field>
    </div>
  )
}

/**
 * Where somebody answers a post, right below it. `onDone` is told once the answer is there, and `onLeave` when they
 * do not want to answer after all. What they have written by then is kept, and is here again the next time.
 */
export function Reply({
  question,
  to,
  onDone,
  onLeave,
  onResize,
}: {
  question: string
  to: Post
  onDone: (reply: Post, from: Spot | null) => void
  onLeave: () => void
  /** It has become higher or lower with what is written in it. */
  onResize: () => void
}) {
  const saying = useSaying({ question, parent: to.uri })
  const box = useRef<HTMLDivElement>(null)
  const field = useRef<HTMLTextAreaElement>(null)
  const line = useId()
  const name = `Reply to ${firstNameOf(to.by)}`
  useLayoutEffect(() => {
    goOnIn(field.current)
    // Whoever is back from Bluesky is shown where they were. Everybody else has it in front of them already.
    if (isHolding()) holdOn("replying")
    else box.current?.scrollIntoView({ block: "nearest", behavior: isCalm() ? "auto" : "smooth" })
  }, [])
  useEffect(() => {
    const sizes = new ResizeObserver(() => {
      onResize()
      // It grows with what is written in it, and its buttons stay in sight while it does.
      if (document.activeElement === field.current) box.current?.scrollIntoView({ block: "nearest" })
    })
    sizes.observe(box.current!)
    return () => sizes.disconnect()
  }, [onResize])
  const send = async () => {
    field.current?.focus({ preventScroll: true })
    const reply = await saying.send()
    if (reply) onDone(reply, field.current && spotIn(field.current))
  }
  const leave = (event: KeyboardEvent) => {
    // The page would take this key for the way back to the list.
    event.preventDefault()
    if (saying.text.trim() === "") onLeave()
    // The keys go on from the post that they are answering.
    else box.current?.parentElement?.querySelector<HTMLElement>(":scope > .post")?.focus({ preventScroll: true })
  }
  return (
    <div ref={box} id="replying" data-key={`${to.uri} field`} className="replying">
      <Field
        field={field}
        saying={saying}
        label={name}
        placeholder={name}
        describedBy={line}
        onSend={send}
        onEscape={leave}
      >
        <p id={line} className={LINE}>
          It becomes a reply of yours on Bluesky.
        </p>
        <div className={ACTS}>
          <Counter saying={saying} className="mr-1" />
          <Button variant="ghost" size="lg" className={cn(ACT, "text-muted-foreground")} onClick={onLeave}>
            Cancel
          </Button>
          <Button size="lg" className={ACT} disabled={!saying.isFit || saying.isBusy} onClick={send}>
            {saying.isBusy ? "Posting…" : "Reply"}
            {!saying.isBusy && <Sends />}
          </Button>
        </div>
      </Field>
    </div>
  )
}

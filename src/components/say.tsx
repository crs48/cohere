import { ArrowUpRight } from "lucide-react"
import { type KeyboardEvent, type RefObject, useEffect, useId, useLayoutEffect, useRef } from "react"
import { Out } from "@/components/out"
import { Button } from "@/components/ui/button"
import { composerFor } from "@/lib/bluesky"
import { useGrowing } from "@/lib/growing"
import { countOf } from "@/lib/letters"
import { isCalm } from "@/lib/motion"
import { say } from "@/lib/notice"
import { holdOn, isHolding } from "@/lib/part"
import { firstNameOf } from "@/lib/people"
import { type Saying, useSaying } from "@/lib/saying"
import { takeWanted } from "@/lib/talking"
import { cn } from "@/lib/utils"
import type { Post } from "../../shared/talk.ts"

/** As high as the other buttons of the page, and with very large letters it can take more than one line. */
const ACT = "h-auto min-h-11 max-w-full px-4 py-1.5 text-md whitespace-normal lg:min-h-8 lg:px-3 lg:text-2sm"
const LINE = "min-w-0 flex-[1_1_12rem] text-sm text-pretty text-muted-foreground lg:text-2sm"

/** Puts the cursor where somebody goes on writing: after what is there already. */
function goOnIn(field: HTMLTextAreaElement | null): void {
  if (!field) return
  field.focus({ preventScroll: true })
  field.setSelectionRange(field.value.length, field.value.length)
}

/**
 * Where somebody writes a post about a question. It becomes a post of theirs on Bluesky, and is on this page at once.
 * `handOver` says whether the focus was on what stood here before, and is told whether it is on this when it goes.
 */
export function SayIt({ id, isQuiet, handOver }: { id: string; isQuiet: boolean; handOver: RefObject<boolean> }) {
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
  const send = () => {
    // Safari leaves the focus where it was when a button is pressed, and it belongs here for what comes next.
    field.current?.focus({ preventScroll: true })
    void saying.send()
  }
  return (
    <div>
      <Field
        field={field}
        saying={saying}
        label="Say something about this question"
        placeholder="What do you think?"
        describedBy={line}
        className="talk-begin"
        onSend={send}
      />
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <p id={line} className={LINE}>
          {isQuiet
            ? "Nobody has yet. It becomes a post of yours on Bluesky, with this question attached."
            : "It becomes a post of yours on Bluesky, with this question attached."}
        </p>
        <div className="ml-auto flex flex-none items-center gap-3">
          <Counter saying={saying} />
          <Button size="lg" className={ACT} disabled={!saying.isFit || saying.isBusy} onClick={send}>
            {saying.isBusy ? "Posting…" : "Post"}
          </Button>
        </div>
      </div>
      <p className="mt-2.5 text-sm text-muted-foreground lg:mt-1.5 lg:text-xs">
        <Out href={composerFor(id, saying.text)} className="post-act say-out">
          <span>Write it on Bluesky instead</span>
          <ArrowUpRight strokeWidth={1.75} aria-hidden />
        </Out>
      </p>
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
  onDone: (reply: Post) => void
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
    if (reply) onDone(reply)
  }
  const leave = (event: KeyboardEvent) => {
    // The page would take this key for the way back to the list.
    event.preventDefault()
    if (saying.text.trim() === "") onLeave()
    else field.current?.blur()
  }
  return (
    <div ref={box} id="replying" className="replying animate-in fade-in slide-in-from-top-1 duration-150">
      <Field
        field={field}
        saying={saying}
        label={name}
        placeholder={name}
        describedBy={line}
        onSend={send}
        onEscape={leave}
      />
      <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-2">
        <p id={line} className={LINE}>
          It becomes a reply of yours on Bluesky.
        </p>
        <div className="ml-auto flex max-w-full flex-wrap items-center justify-end gap-x-2 gap-y-2">
          <Counter saying={saying} className="mr-1" />
          <Button variant="outline" size="lg" className={ACT} onClick={onLeave}>
            Cancel
          </Button>
          <Button size="lg" className={ACT} disabled={!saying.isFit || saying.isBusy} onClick={send}>
            {saying.isBusy ? "Posting…" : "Reply"}
          </Button>
        </div>
      </div>
    </div>
  )
}

/** The field itself, and what went wrong with what was written in it. */
function Field({
  field,
  saying,
  label,
  placeholder,
  describedBy,
  className,
  onSend,
  onEscape,
}: {
  field: RefObject<HTMLTextAreaElement | null>
  saying: Saying
  label: string
  placeholder: string
  describedBy: string
  className?: string
  onSend: () => void
  onEscape?: (event: KeyboardEvent) => void
}) {
  const id = useId()
  const { text, room, isBusy, problem } = saying
  useGrowing(field, text)
  const press = (event: KeyboardEvent) => {
    // A key that only picks one of the letters a keyboard offers is not meant for the page.
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      onSend()
    } else if (event.key === "Escape") onEscape?.(event)
  }
  return (
    <>
      <div className="composer say-box">
        <textarea
          ref={field}
          className={className}
          aria-label={label}
          placeholder={placeholder}
          rows={2}
          // Enter makes a new line, so a phone's keyboard should not promise anything else.
          enterKeyHint="enter"
          value={text}
          // Not disabled, because then the focus would be gone, and with it a phone's keyboard.
          readOnly={isBusy}
          onChange={(event) => saying.write(event.target.value)}
          onKeyDown={press}
          aria-describedby={`${describedBy} ${id}-count ${id}-problem`}
          aria-invalid={room < 0 || undefined}
        />
      </div>
      <p id={`${id}-problem`} role="alert" className="composer-problem">
        {problem}
      </p>
      {/* What the counter says, for whoever reads the field's description. The one that people see is by the button. */}
      <span id={`${id}-count`} hidden>
        {wordsOf(room)}
      </span>
    </>
  )
}

/** How much room is left, in whole words. */
function wordsOf(room: number): string {
  const count = countOf(room)
  return count ? `${count.count} ${count.count === 1 ? "character" : "characters"} ${count.says}` : ""
}

/** Says how much room is left once that is little, like the one for a question. Whoever listens hears it change. */
function Counter({ saying: { room }, className }: { saying: Saying; className?: string }) {
  const count = countOf(room)
  const words = wordsOf(room)
  const first = useRef(true)
  useEffect(() => {
    // Not what was there when the page came, only what their writing does to it.
    if (!first.current && words) say(words)
    first.current = false
  }, [words])
  if (!count) return null
  return (
    <p
      className={cn("animate-in fade-in text-2sm text-muted-foreground data-wrong:text-destructive", className)}
      data-wrong={room < 0 || undefined}
    >
      <span className="tabular-nums">{count.count}</span> <span className="sr-only">characters </span>
      <span>{count.says}</span>
    </p>
  )
}

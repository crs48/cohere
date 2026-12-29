import { ArrowUpRight } from "lucide-react"
import { type KeyboardEvent, type ReactNode, type RefObject, useEffect, useId, useRef } from "react"
import { Keys } from "@/components/kbd"
import { Out } from "@/components/out"
import { Button, buttonVariants } from "@/components/ui/button"
import { composerFor } from "@/lib/bluesky"
import { useGrowing } from "@/lib/growing"
import { countOf } from "@/lib/letters"
import { say } from "@/lib/notice"
import type { Saying } from "@/lib/saying"
import { cn } from "@/lib/utils"

/**
 * As high as the other buttons of the page, and with very large letters it can take more than one line. As long as
 * there is nothing to send, it does not ask for anything.
 */
export const ACT =
  "h-auto min-h-11 max-w-full px-4 py-1.5 text-md whitespace-normal lg:min-h-7 lg:rounded-md lg:px-2.5 lg:py-0.5 lg:text-2sm disabled:bg-lens disabled:text-muted-foreground disabled:opacity-100"
/** What becomes of what they write. It is right where they write it. */
export const LINE = "min-w-0 flex-[1_1_12rem] text-xs text-muted-foreground"
export const ACTS = "ml-auto flex max-w-full flex-wrap items-center justify-end gap-1 lg:gap-2"

/** On the button that sends it, for whoever has a keyboard in front of them. */
export const Sends = () => (
  <span aria-hidden className="say-keys max-lg:hidden pointer-coarse:hidden">
    <Keys of={["⌘", "Enter"]} className="gap-0.5" />
  </span>
)

export const FINISH_ELSEWHERE = "Direct posting is off. You can review your draft on Bluesky."

/** A new thread uses the same action on the question page and in the list. Only a deliberate click leaves Cohere. */
export function PostAction({ id, saying, onSend }: { id: string; saying: Saying; onSend: () => void }) {
  if (saying.off) {
    return (
      <Out
        href={composerFor(id, saying.text)}
        className={cn(buttonVariants({ variant: "outline", size: "lg" }), ACT, "wrap-anywhere")}
      >
        Continue on Bluesky <ArrowUpRight strokeWidth={1.75} aria-hidden />
      </Out>
    )
  }
  return (
    <Button size="lg" className={ACT} disabled={!saying.isFit || saying.isBusy} onClick={onSend}>
      {saying.isBusy ? "Posting…" : "Post"}
      {!saying.isBusy && <Sends />}
    </Button>
  )
}

/** Puts the cursor where somebody goes on writing: after what is there already. */
export function goOnIn(field: HTMLTextAreaElement | null): void {
  if (!field) return
  field.focus({ preventScroll: true })
  field.setSelectionRange(field.value.length, field.value.length)
}

/** The field itself, and what went wrong with what was written in it. */
export function Field({
  field,
  saying,
  label,
  placeholder,
  describedBy,
  rows = 2,
  className,
  onSend,
  onEscape,
  onDown,
  children,
}: {
  field: RefObject<HTMLTextAreaElement | null>
  saying: Saying
  label: string
  placeholder: string
  describedBy: string
  /** How many lines there are to begin with. */
  rows?: number
  className?: string
  onSend: () => void
  onEscape?: (event: KeyboardEvent) => void
  /** The arrow that leads out of a field with nothing in it. Returns whether there was somewhere to go. */
  onDown?: () => boolean
  /** What becomes of it, and what sends it. */
  children: ReactNode
}) {
  const id = useId()
  const { text, room, isBusy, problem } = saying
  useGrowing(field, text)
  const press = (event: KeyboardEvent) => {
    // A key that only picks one of the letters a keyboard offers is not meant for the page.
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
      event.preventDefault()
      if (!saying.off) onSend()
    } else if (event.key === "Escape") onEscape?.(event)
    else if (event.key === "ArrowDown" && text === "" && onDown?.()) event.preventDefault()
  }
  return (
    <div className="min-w-0 flex-1">
      <div className="composer say-box">
        <textarea
          ref={field}
          className={className}
          aria-label={label}
          placeholder={placeholder}
          rows={rows}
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
        <div className="say-foot">{children}</div>
      </div>
      <p id={`${id}-problem`} role="alert" className="composer-problem">
        {problem}
      </p>
      {/* What the counter says, for whoever reads the field's description. The one that people see is by the button. */}
      <span id={`${id}-count`} hidden>
        {wordsOf(room)}
      </span>
    </div>
  )
}

/** How much room is left, in whole words. */
function wordsOf(room: number): string {
  const count = countOf(room)
  return count ? `${count.count} ${count.count === 1 ? "character" : "characters"} ${count.says}` : ""
}

/** Says how much room is left once that is little, like the one for a question. Whoever listens hears it change. */
export function Counter({ saying: { room }, className }: { saying: Saying; className?: string }) {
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

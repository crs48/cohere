import { useId, useLayoutEffect, useRef, useSyncExternalStore } from "react"
import { ACT, ACTS, Counter, Field, goOnIn, LINE, Sends } from "@/components/say-field"
import { Button } from "@/components/ui/button"
import { come, isRemarking, leaveRemark, remarked, remarking, takeFocus } from "@/lib/remark"
import { useSaying } from "@/lib/saying"
import { cn } from "@/lib/utils"
import type { Choice } from "../../shared/protocol.ts"

const ASKS: Record<Choice, string> = { 1: "Why do you agree?", 0: "What do you think?", "-1": "Why do you disagree?" }

/** Where somebody says something about a question they have answered, without leaving the list. */
export function Remark({ id, choice }: { id: string; choice: Choice }) {
  const isOpen = useSyncExternalStore(remarking.watch, () => isRemarking(id))
  return isOpen ? <Writing id={id} choice={choice} /> : null
}

function Writing({ id, choice }: { id: string; choice: Choice }) {
  const saying = useSaying({ question: id, parent: null })
  const field = useRef<HTMLTextAreaElement>(null)
  const line = useId()
  useLayoutEffect(() => {
    if (takeFocus()) goOnIn(field.current)
    return come(id)
  }, [id])
  const send = async () => {
    // Safari leaves the focus where it was when a button is pressed, and it belongs here if something goes wrong.
    field.current?.focus({ preventScroll: true })
    if (await saying.send()) remarked(id)
  }
  return (
    <div className="remark" data-result>
      <Field
        field={field}
        saying={saying}
        label="Your comment"
        placeholder={ASKS[choice]}
        describedBy={line}
        rows={1}
        onSend={send}
        onEscape={(event) => {
          // The page would take this key for the way back.
          event.preventDefault()
          leaveRemark()
        }}
      >
        <p id={line} className={cn(LINE, "flex-[1_1_8rem] text-balance")}>
          It becomes a post of yours on Bluesky.
        </p>
        <div className={ACTS}>
          <Counter saying={saying} className="mr-1" />
          <Button variant="ghost" size="lg" className={cn(ACT, "text-muted-foreground")} onClick={leaveRemark}>
            Cancel
          </Button>
          <Button size="lg" className={ACT} disabled={!saying.isFit || saying.isBusy} onClick={send}>
            {saying.isBusy ? "Posting…" : "Post"}
            {!saying.isBusy && <Sends />}
          </Button>
        </div>
      </Field>
    </div>
  )
}

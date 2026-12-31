import { ChevronDown } from "lucide-react"
import { useState } from "react"
import { Button } from "@/components/ui/button"
import { notify } from "@/lib/notice"
import { mayReview, reviewAccess, setPriority } from "@/lib/review"
import { useSignal } from "@/lib/signal"
import { PRIORITIES, type Priority, type Question } from "../../shared/protocol.ts"
import type { PriorityChange } from "../../shared/review.ts"

const names = { high: "High", medium: "Medium", low: "Low" }

export function PrioritySelect({
  value,
  onChange,
  disabled,
}: {
  value: Priority
  onChange: (priority: Priority) => void
  disabled: boolean
}) {
  return (
    <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm font-medium">
      Feed priority
      <span className="topic-select">
        <select value={value} onChange={(event) => onChange(event.target.value as Priority)} disabled={disabled}>
          {PRIORITIES.map((priority) => (
            <option key={priority} value={priority}>
              {names[priority]}
            </option>
          ))}
        </select>
        <ChevronDown aria-hidden />
      </span>
    </label>
  )
}

export function PublishedPriority({ question }: { question: Question }) {
  const access = useSignal(reviewAccess)
  const [draft, setDraft] = useState<PriorityChange | null>(null)
  const [busy, setBusy] = useState(false)
  const [problem, setProblem] = useState<string | null>(null)
  if (!mayReview(access)) return null
  const current = question.priority ?? "medium"
  const changed = draft && draft.from !== current
  const save = async () => {
    if (!draft || busy || changed) return
    setBusy(true)
    setProblem(null)
    try {
      const saved = await setPriority(question.id, draft)
      if (saved) notify(`Feed priority set to ${names[draft.priority]}.`)
      else setProblem("This question has changed. Check its priority and try again.")
      setDraft(null)
    } catch (error) {
      setProblem((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="mt-6 border-t pt-4">
      <div className="flex flex-wrap items-center gap-3">
        <PrioritySelect
          value={changed ? current : (draft?.priority ?? current)}
          disabled={busy}
          onChange={(priority) => {
            setDraft(priority === current ? null : { from: current, priority })
            setProblem(null)
          }}
        />
        <Button variant="outline" size="lg" disabled={busy || !draft || !!changed} onClick={save}>
          {busy ? "Saving…" : "Save priority"}
        </Button>
      </div>
      <p className="mt-2 text-2sm text-muted-foreground">
        {question.refines
          ? "On Top, refinements follow the original. Priority sets their order."
          : "High appears first on Top. Low appears last."}
      </p>
      {!busy && (changed || problem) && (
        <p role="alert" className="mt-2 text-sm text-destructive">
          {changed ? "Another reviewer changed the priority. You’re seeing the latest choice." : problem}
        </p>
      )}
    </div>
  )
}

import { GitBranchPlus } from "lucide-react"
import { askPath } from "@/lib/asking"
import { Link } from "@/lib/router"
import { store } from "@/sync/client"

/** In the list this takes the same space as the other things you can do before taking a side. */
export function Refine({ id, compact = false }: { id: string; compact?: boolean }) {
  if (!store.questions.has(id)) return null
  const label = "Propose a refinement"
  return (
    <Link
      to={askPath({ refines: id })}
      aria-label={compact ? label : undefined}
      data-tip={compact ? label : undefined}
      data-tip-above
      data-sign="refine"
      className={
        compact
          ? "sign"
          : "-mx-2 inline-flex min-h-11 items-center gap-1.5 rounded-md px-2 text-sm font-medium outline-none hover:underline focus-visible:ring-2 focus-visible:ring-ring-soft lg:min-h-8 lg:text-2sm"
      }
    >
      <GitBranchPlus className={compact ? "size-(--sign)" : "size-4 shrink-0"} strokeWidth={1.75} aria-hidden />
      {!compact && label}
    </Link>
  )
}

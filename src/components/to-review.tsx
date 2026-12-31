import { ChevronRight } from "lucide-react"
import { useEffect } from "react"
import { formatCount } from "@/lib/numbers"
import { mayReview, queue, refresh, reviewAccess } from "@/lib/review"
import { Link } from "@/lib/router"
import { useSignal } from "@/lib/signal"

/** The way to the questions that wait and the posts that were reported, on the devices of those who decide about them. */
export function ToReview() {
  const access = useSignal(reviewAccess)
  const waiting = useSignal(queue)
  useEffect(() => {
    if (mayReview(access)) void refresh()
  }, [access])

  if (!mayReview(access)) return null
  const { total = 0, reported = [], openProposals } = waiting ?? {}
  const what = reported.length === 0 ? "Questions" : total === 0 ? "Posts" : "Questions and posts"
  return (
    <Link
      to="/review"
      data-rise
      className="mx-5 mt-4 mb-1 flex min-h-11 items-center gap-2 rounded-xl px-4 text-md font-medium shadow-(--raised-edge) outline-none hover:bg-raised-hover focus-visible:ring-2 focus-visible:ring-ring-soft lg:mt-0 lg:mb-6 lg:text-2sm"
    >
      <span className="grid min-w-0 flex-1 grid-cols-[1fr_auto] gap-x-2 py-2">
        <span>{`${what} to review`}</span>
        {waiting && (
          <span className="text-right text-muted-foreground tabular-nums">{formatCount(total + reported.length)}</span>
        )}
        {openProposals !== undefined && (
          <>
            <span>Public proposals</span>
            <span className="text-right text-muted-foreground tabular-nums">{formatCount(openProposals)}</span>
          </>
        )}
      </span>
      <ChevronRight className="size-4 shrink-0 text-muted-foreground" aria-hidden />
    </Link>
  )
}

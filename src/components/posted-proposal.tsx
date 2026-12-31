import { ArrowUpRight, CircleCheck, RotateCw } from "lucide-react"
import { useEffect, useState } from "react"
import { OriginalStatement } from "@/components/original-statement"
import { Out } from "@/components/out"
import { Button, buttonVariants } from "@/components/ui/button"
import { postOn } from "@/lib/bluesky"
import { useConnection } from "@/sync/client"

const delays = [1_000, 2_000, 4_000, 8_000, 15_000, 30_000]

/** Only check for the conversation. Bluesky has already confirmed the post. */
export function PostedProposal({
  uri,
  body,
  refines,
  busy,
  load,
}: {
  uri: string
  body: string
  refines?: string
  busy: boolean
  load: () => void
}) {
  const { online } = useConnection()
  const [attempt, setAttempt] = useState(0)
  const delay = delays[attempt]
  useEffect(() => {
    if (busy || !online || !delay) return
    const check = () => {
      if (document.hidden) return
      setAttempt((n) => n + 1)
      load()
    }
    const timer = setTimeout(check, delay)
    document.addEventListener("visibilitychange", check)
    return () => {
      clearTimeout(timer)
      document.removeEventListener("visibilitychange", check)
    }
  }, [busy, online, delay, load])

  return (
    <section className="mt-5 rounded-2xl border p-5 lg:p-6">
      <h2 className="flex items-center gap-2 text-lg font-semibold">
        <CircleCheck aria-hidden className="size-5 shrink-0 text-agree" />
        Posted on Bluesky
      </h2>
      <blockquote className="mt-3 text-base text-pretty wrap-anywhere">{body}</blockquote>
      {refines && <OriginalStatement id={refines} />}
      <p role="status" className="mt-3 max-w-lg text-sm text-pretty text-muted-foreground">
        {!online
          ? "We’ll check for the conversation when you’re back online."
          : delay
            ? "This page will update automatically when the conversation reaches Cohere."
            : "The conversation is taking longer to appear on Cohere. Try refreshing later."}{" "}
        No need to post again.
      </p>
      <div className="mt-5 flex flex-wrap items-center gap-2">
        <Out
          href={postOn(uri)}
          className={buttonVariants({ size: "main", className: "h-auto min-h-11 py-2 whitespace-normal lg:min-h-9" })}
        >
          View post on Bluesky <ArrowUpRight aria-hidden />
        </Out>
        <Button
          variant="ghost"
          className="text-muted-foreground max-lg:h-11"
          disabled={busy || !online}
          onClick={() => load()}
        >
          <RotateCw aria-hidden /> Refresh
        </Button>
      </div>
    </section>
  )
}

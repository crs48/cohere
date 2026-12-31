import { ChevronDown, RotateCw } from "lucide-react"
import { useCallback, useEffect, useRef, useState } from "react"
import { ProposalThread } from "@/components/proposal-thread"
import { Button } from "@/components/ui/button"
import { nameOf } from "@/lib/people"
import { getProposals, useWriter, type Writer } from "@/lib/proposals"
import { asking } from "@/lib/signin"
import { cn } from "@/lib/utils"
import { useConnection } from "@/sync/client"
import type { ProposalPage, ProposalQuery } from "../../shared/proposals.ts"

function useFeed({ sort, uri, question }: ProposalQuery) {
  const { online } = useConnection()
  const [page, setPage] = useState<ProposalPage | null>(null)
  const [status, setStatus] = useState<"loading" | "failed" | "ready">("loading")
  const request = useRef(0)

  const load = useCallback(
    async (before?: string) => {
      const mine = ++request.current
      setStatus("loading")
      try {
        const next = await getProposals({ sort, uri, question, before })
        if (request.current !== mine) return
        setPage((old) => {
          if (!before || !old) return next
          const seen = new Set(old.proposals.map((post) => post.uri))
          return {
            ...next,
            proposals: old.proposals.concat(next.proposals.filter((post) => !seen.has(post.uri))),
            incomplete: old.incomplete || next.incomplete,
            forMembers: old.forMembers || next.forMembers,
          }
        })
        setStatus("ready")
      } catch {
        if (request.current === mine) setStatus("failed")
      }
    },
    [sort, uri, question],
  )

  useEffect(() => {
    if (online) void load()
    else setStatus("failed")
    return () => {
      request.current++
    }
  }, [load, online])
  return { page, status, load }
}

type Feed = ReturnType<typeof useFeed>

export function ProposalList({ query, writer }: { query: ProposalQuery; writer: Writer }) {
  const feed = useFeed(query)
  const { page, load, status } = feed
  const empty = page?.proposals.length === 0 && !page.next && !page.incomplete
  const message = query.uri
    ? "This post isn’t here. If you just proposed it, check again in a moment."
    : query.sort === "yours"
      ? "Your public proposals will appear here."
      : query.sort === "integrated"
        ? "Proposals added to Cohere’s list of statements will appear here."
        : "No proposals yet. What statement would you like to see on Cohere?"
  return (
    <>
      {empty && !page.forMembers && <p className="pt-8 text-sm text-pretty text-muted-foreground">{message}</p>}
      <Threads feed={feed} writer={writer} expanded={!!query.uri} source={false} />
      {status === "ready" && !page?.next && !page?.incomplete && (
        <Button className="mt-4 text-muted-foreground" variant="ghost" onClick={() => load()}>
          <RotateCw aria-hidden /> Refresh
        </Button>
      )}
    </>
  )
}

/** A published question can owe its wording to several people, each with a discussion of their own. */
export function ProposalSources({ question }: { question: string }) {
  const { signedOut } = useConnection()
  return <Sources key={`${question}/${signedOut ? "visitor" : "session"}`} question={question} />
}

function Sources({ question }: { question: string }) {
  const feed = useFeed({ question })
  const [open, show] = useState(false)
  const posts = feed.page?.proposals.filter(({ reported }) => !reported)
  if (!posts?.length && !feed.page?.next) return null
  const names = [...new Set(posts?.map(({ by }) => nameOf(by)))]
  const namesShown = names.slice(0, 3).join(", ")
  return (
    <section className="mb-6" data-moves data-rise>
      <h2 className="section-title ruled">Proposed on Bluesky</h2>
      <div className="px-5 lg:max-w-2xl">
        <p className="text-sm wrap-anywhere text-muted-foreground lg:text-2sm">
          {namesShown && (names.length > 3 || feed.page?.next ? `${namesShown} and others` : namesShown)}
        </p>
        <Button variant="outline" className="mt-3" aria-expanded={open} onClick={() => show(!open)}>
          {open ? "Hide proposals" : "Show proposals"}
          <ChevronDown className={cn("transition-transform", open && "rotate-180")} aria-hidden />
        </Button>
        {open && <SourceThreads feed={feed} />}
      </div>
    </section>
  )
}

function SourceThreads({ feed }: { feed: Feed }) {
  const writer = useWriter()
  return <Threads feed={feed} writer={writer} expanded source />
}

function Threads({
  feed,
  writer,
  expanded,
  source,
}: {
  feed: Feed
  writer: Writer
  expanded: boolean
  source: boolean
}) {
  const { page, load, status } = feed
  const busy = status === "loading"
  const retry = status === "failed" || page?.incomplete
  return (
    <>
      <ol className="threads" aria-label="Proposals" aria-busy={busy}>
        {page?.proposals.map((post) => (
          <ProposalThread
            key={post.uri + post.cid}
            initial={post}
            writer={writer}
            expanded={expanded}
            source={source}
          />
        ))}
      </ol>
      {busy && (
        <p role="status" className="py-5 text-sm text-muted-foreground">
          Loading proposals…
        </p>
      )}
      {retry && !busy && (
        <p className="my-4 text-sm text-muted-foreground">
          {status === "failed" ? "Couldn’t load proposals." : "Some posts are missing."}{" "}
          <button type="button" className="underline" onClick={() => load()}>
            Try again
          </button>
        </p>
      )}
      {page?.forMembers && !writer.me && (
        <p className="my-4 text-sm text-muted-foreground">
          Some people only show their posts to members.{" "}
          <button type="button" className="underline" onClick={() => asking.set({})}>
            Sign in
          </button>
        </p>
      )}
      {page?.next && (
        <Button variant="outline" size="main" disabled={busy} onClick={() => load(page.next!)}>
          Show more proposals
        </Button>
      )}
    </>
  )
}

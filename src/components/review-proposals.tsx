import { ArrowUpRight, ChevronDown } from "lucide-react"
import { useEffect, useState } from "react"
import { Composer } from "@/components/composer"
import { Confirm } from "@/components/confirm"
import { OriginalStatement } from "@/components/original-statement"
import { Out } from "@/components/out"
import { PrioritySelect } from "@/components/priority"
import { leafTopic } from "@/components/topic-select"
import { Button } from "@/components/ui/button"
import { ago } from "@/lib/ago"
import { reviewMatches } from "@/lib/arrange"
import { explain } from "@/lib/asking"
import { postOn } from "@/lib/bluesky"
import { notify } from "@/lib/notice"
import { formatCount, plural } from "@/lib/numbers"
import { integrate, openProposals, refresh, settlePost } from "@/lib/review"
import { navigate } from "@/lib/router"
import { engine, store } from "@/sync/client"
import { checkBody, tidyBody } from "../../shared/ask.ts"
import { type Integration, MOST_SOURCES, type Proposal } from "../../shared/proposals.ts"
import type { Priority } from "../../shared/protocol.ts"

const problems = {
  changed: "A post changed or is no longer open. Refresh the list before continuing.",
  duplicate: "That statement already exists. Link the proposals to it below.",
  topic: "Pick a topic.",
  body: "Check the statement before publishing.",
  missing: "That question is no longer available.",
  conflict: "These proposals refine different statements. Publish refinements of one statement at a time.",
  disabled: "Proposals or Bluesky replies have been turned off. Refresh the list.",
}

export function ReviewProposals({ total }: { total: number }) {
  const [open, setOpen] = useState(false)
  return (
    <section className="mx-5 mb-4 border-y">
      <h2>
        <button
          type="button"
          aria-expanded={open}
          className="flex w-full items-center justify-between gap-2 py-3 text-sm font-medium"
          onClick={() => {
            if (open) void refresh()
            setOpen(!open)
          }}
        >
          Public proposals
          <span className="ml-auto text-muted-foreground tabular-nums">{!open && formatCount(total)}</span>
          <ChevronDown aria-hidden className={open ? "size-4 rotate-180" : "size-4"} />
        </button>
      </h2>
      {open && <Selection />}
    </section>
  )
}

function Selection() {
  const [posts, setPosts] = useState<Proposal[]>([])
  const [busy, setBusy] = useState(false)
  const [next, setNext] = useState<string | null>(null)
  const [partial, setPartial] = useState(false)
  const [canAnnounce, setCanAnnounce] = useState(false)
  const [announce, setAnnounce] = useState(false)
  const [selected, setSelected] = useState<Proposal[]>([])
  const [draft, setDraft] = useState<string | null>(null)
  const [topic, setTopic] = useState("")
  const [marked, setSpicy] = useState<boolean>()
  const [priority, setPriority] = useState<Priority>("medium")
  const [error, setError] = useState("")
  const [search, setSearch] = useState("")
  // Until the reviewer writes something, the wording follows the first post that is still selected.
  const text = draft ?? selected[0]?.body ?? ""
  const body = tidyBody(text)
  const invalid = checkBody(body)
  const { matches, duplicate } = reviewMatches(store.questions.values(), body, search)
  const count = plural(selected.length, "proposal")
  const originals = new Set(selected.flatMap((post) => post.refines ?? []))
  const [refines] = originals
  const original = refines && originals.size === 1 ? store.questions.get(refines) : undefined
  const problem = originals.size > 1 ? problems.conflict : refines && !original ? problems.missing : null
  const topicId = leafTopic(topic || original?.topicId || "")
  const spicy = marked ?? original?.spicy ?? false

  const load = async (before?: string) => {
    setBusy(true)
    setError("")
    try {
      const page = await openProposals(before)
      if (!before) setSelected([])
      setCanAnnounce(page.announce)
      setNext(page.next)
      setPartial(page.incomplete)
      setPosts((old) => [
        ...new Map([...(before ? old : []), ...page.proposals].map((post) => [post.uri, post])).values(),
      ])
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  // biome-ignore lint/correctness/useExhaustiveDependencies: only when the list opens
  useEffect(() => {
    void load()
  }, [])

  const remove = (used: Set<string>) => {
    setPosts((posts) => posts.filter((p) => !used.has(p.uri)))
    setSelected((selected) => selected.filter((p) => !used.has(p.uri)))
  }

  const decline = async ({ uri, cid }: Proposal) => {
    setBusy(true)
    setError("")
    try {
      const result = await settlePost({ action: "decline", uri, cid })
      if (result.done !== "removed") return setError(problems.changed)
      remove(new Set([uri]))
      notify("Proposal hidden on Cohere.")
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const send = async (
    what:
      | Pick<Extract<Integration, { action: "publish" }>, "action" | "body" | "topicId" | "spicy" | "priority">
      | { action: "attach"; into: string },
  ) => {
    setBusy(true)
    setError("")
    try {
      const sources = selected.map(({ uri, cid }) => ({ uri, cid }))
      const result = await integrate({ ...what, sources, announce: canAnnounce && announce })
      if ("problem" in result) return setError(problems[result.problem])
      remove(new Set(sources.map((s) => s.uri)))
      setDraft(null)
      setTopic("")
      setSearch("")
      setAnnounce(false)
      setSpicy(undefined)
      void engine.flush()
      notify(announce ? "Integrated. Replies queued for Bluesky." : "Integrated.", {
        label: "See it",
        run: () => navigate(`/q/${result.id}`),
      })
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setBusy(false)
    }
  }

  const check = (post: Proposal) => {
    if (selected.some((p) => p.uri === post.uri)) {
      setSelected(selected.filter((p) => p.uri !== post.uri))
    } else {
      if (!selected.length) {
        setDraft(null)
        setSearch("")
        setTopic("")
        setAnnounce(false)
        setSpicy(undefined)
        setPriority("medium")
      }
      setSelected([...selected, post])
    }
    setError("")
  }
  const notice = canAnnounce && announce ? " @cohere.fyi will reply publicly to each selected post with a link." : ""

  return (
    <div className="pb-4 text-sm" aria-busy={busy}>
      <div className="mb-2 flex items-start justify-between gap-4 text-muted-foreground">
        <p>Select up to {MOST_SOURCES} posts to credit on one statement. Likes stay on Bluesky.</p>
        <Button variant="outline" disabled={busy} onClick={() => void load()}>
          Refresh
        </Button>
      </div>
      {partial && <p>Some posts couldn’t be loaded. Try refreshing.</p>}
      {!busy && !posts.length && !error && !next && !partial && <p className="py-2">No open proposals.</p>}
      <ol className="max-h-[40dvh] overflow-y-auto overscroll-contain">
        {posts.map((post) => {
          const chosen = selected.some((p) => p.uri === post.uri)
          return (
            <li key={post.uri} className="border-b py-2.5">
              <label className="flex cursor-pointer items-start gap-3">
                <input
                  className="mt-1 size-4 shrink-0"
                  type="checkbox"
                  checked={chosen}
                  disabled={busy || (!chosen && selected.length >= MOST_SOURCES)}
                  onChange={() => check(post)}
                />
                <span className="min-w-0 text-md wrap-anywhere lg:text-sm">{post.body}</span>
              </label>
              {post.refines && (
                <div className="ml-7">
                  <OriginalStatement id={post.refines} review />
                </div>
              )}
              <div className="ml-7 mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <Out href={postOn(post.uri)} className="inline-flex items-center gap-1 wrap-anywhere hover:underline">
                  @{post.by.handle} <ArrowUpRight className="size-3" aria-hidden />
                </Out>
                <span>{ago(post.at, Date.now())}</span>
                <span>{plural(post.likes, "like")}</span>
                <Confirm
                  trigger={
                    <button type="button" disabled={busy} className="ml-auto min-h-7 underline">
                      Decline and hide
                    </button>
                  }
                  title="Decline and hide this proposal?"
                  action="Decline and hide"
                  isDestructive
                  onConfirm={() => void decline(post)}
                >
                  {`“${post.body}” and its replies will disappear from Cohere. They stay on Bluesky.`}
                </Confirm>
              </div>
            </li>
          )
        })}
      </ol>
      {next && (
        <Button className="mt-2" variant="outline" disabled={busy} onClick={() => void load(next)}>
          Load older proposals
        </Button>
      )}
      {busy && (
        <p role="status" className="mt-2">
          One moment…
        </p>
      )}
      {selected.length > 0 && (
        <>
          <h3 className="mt-4 mb-2 font-medium">Integrate {count}</h3>
          {original && (
            <p className="mb-3 wrap-anywhere text-muted-foreground">
              The new statement will appear as a refinement of “{original.body}”
            </p>
          )}
          {canAnnounce && (
            <label className="mb-3 flex items-center gap-2">
              <input type="checkbox" checked={announce} onChange={(event) => setAnnounce(event.target.checked)} />
              Reply to each post as @cohere.fyi with a link
            </label>
          )}
          <Composer
            label="Final statement"
            text={text}
            onText={setDraft}
            topicId={topicId}
            onTopic={setTopic}
            onEnter={(event) => event.preventDefault()}
            problem={problem ?? (invalid ? explain(invalid) : duplicate ? problems.duplicate : null)}
          >
            <Confirm
              trigger={
                <Button disabled={busy || !!problem || !!invalid || duplicate || !topicId}>Publish statement</Button>
              }
              title="Publish this statement?"
              action="Publish"
              onConfirm={() => void send({ action: "publish", body, topicId, spicy, priority })}
            >
              {`“${body}” will credit ${count}.${notice}`}
              {original && ` It will refine “${original.body}”`}
            </Confirm>
          </Composer>
          <PrioritySelect value={priority} onChange={setPriority} disabled={busy} />
          <label className="my-2 flex items-center gap-2">
            <input type="checkbox" checked={spicy} onChange={(event) => setSpicy(event.target.checked)} />
            Mark the new statement as spicy
          </label>
          <label className="mt-4 block font-medium">
            Or link to an existing statement
            <input
              type="search"
              className="mt-1 block min-h-10 w-full rounded-lg border bg-transparent px-3 font-normal"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find a statement"
            />
          </label>
          {search.trim() && !matches.length && <p className="mt-2">No matches.</p>}
          {matches.map((q) => (
            <div key={q.id} className="flex items-center justify-between gap-3 border-b py-2 last:border-none">
              <p className="min-w-0 wrap-anywhere">{q.body}</p>
              <Confirm
                trigger={
                  <Button variant="outline" disabled={busy}>
                    Link here
                  </Button>
                }
                title="Credit these posts?"
                action="Link proposals"
                onConfirm={() => void send({ action: "attach", into: q.id })}
              >
                {`“${q.body}” will credit ${count}. Its answers won’t change.${notice}`}
                {refines && " This won’t create a refinement."}
              </Confirm>
            </div>
          ))}
        </>
      )}
      {error && (
        <p role="alert" className="mt-2 text-destructive">
          {error}
        </p>
      )}
    </div>
  )
}

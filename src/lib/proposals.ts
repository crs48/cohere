import { useEffect, useRef, useState } from "react"
import { engine, useConnection, useMe } from "@/sync/client"
import { HttpError } from "@/sync/engine"
import type {
  ProposalAction,
  ProposalPage,
  ProposalQuery,
  ProposalResult,
  WriterState,
} from "../../shared/proposals.ts"
import { moveDraft } from "./asking"
import { notify } from "./notice"
import { navigate } from "./router"

export const proposalPath = (uri: string) => `/proposals?uri=${encodeURIComponent(uri)}`

export function readProposalsOnce(query: ProposalQuery): Promise<ProposalPage> {
  const params = new URLSearchParams()
  for (const [name, value] of Object.entries(query)) if (value) params.set(name, value)
  return engine.read<ProposalPage>(`/api/proposals?${params}`, { forVisitors: true })
}

/** Give shared links and new replies a moment. A confirmed proposal has its own, longer wait. */
export async function getProposals(query: ProposalQuery, reply?: string): Promise<ProposalPage> {
  let page = await readProposalsOnce(query)
  if (!query.uri) return page
  for (const delay of [400, 900, 1_800]) {
    const first = page.proposals[0]
    if (first && (!reply || first.replies.some((item) => item.uri === reply))) break
    await new Promise((done) => setTimeout(done, delay))
    page = await readProposalsOnce(query)
  }
  return page
}

const problems = {
  connect: "Connect your Bluesky account again to continue.",
  invalid: "Check what you wrote and try again.",
  gone: "This post is no longer available. Refresh the page to see what’s here.",
  unavailable: "Bluesky didn’t confirm that. Check the post on Bluesky before trying again.",
  disabled: "Posting from Cohere isn’t available right now.",
  limit: "That’s a lot in a short time. Try again later.",
}

/** Nothing goes through the offline queue. Public actions need a response from Bluesky. */
export async function act(action: ProposalAction): Promise<ProposalResult> {
  try {
    return await engine.send("/api/proposals", "POST", action)
  } catch (error) {
    if (error instanceof HttpError && error.status === 400) return { error: "invalid" }
    if (error instanceof HttpError && error.status === 429) return { error: "limit" }
    return { error: "unavailable" }
  }
}

export type Writer = ReturnType<typeof useWriter>

/** Only look up the extra permission on a page that uses it. */
export function useWriter() {
  const { online, signedOut } = useConnection()
  const account = useMe()
  const me = signedOut ? null : account
  const [attempt, retry] = useState(0)
  const [state, setState] = useState<WriterState | "failed" | null>(null)
  // biome-ignore lint/correctness/useExhaustiveDependencies: check again after a change of account or connectivity
  useEffect(() => {
    let left = false
    setState(null)
    engine.read<WriterState>("/api/writer", { forVisitors: true }).then(
      (next) => {
        if (!left) setState(next)
      },
      () => {
        if (!left) setState("failed")
      },
    )
    return () => {
      left = true
    }
  }, [me?.did, online, attempt])
  const refresh = () => retry((n) => n + 1)
  const problem = (result: Extract<ProposalResult, { error: string }>) => {
    if (result.error === "connect" || result.error === "disabled") refresh()
    return problems[result.error]
  }
  return { me, state, refresh, problem }
}

const PUBLIC_DRAFT = "cohere:public-draft"

export async function connect() {
  const back = location.pathname + location.search
  const { url } = await engine.send<{ url?: string }>("/api/writer", "POST", { back })
  if (!url) throw new Error("Could not start connecting to Bluesky")
  if (location.pathname === "/ask") {
    try {
      sessionStorage.setItem(PUBLIC_DRAFT, back)
    } catch {
      // Without storage, the browser cannot keep the draft through a redirect.
    }
  }
  location.assign(url)
}

/** Coming back from granting permission never sends the draft. Its writer gets to check it first. */
export function finishConnecting() {
  const query = new URLSearchParams(location.search)
  const result = query.get("writer")
  if (!result) return
  query.delete("writer")
  const back = location.pathname.replace(/^\/+/, "/") + (String(query) ? `?${query}` : "")
  const place = navigate(back, { replace: true })
  try {
    if (location.pathname === "/ask" && sessionStorage.getItem(PUBLIC_DRAFT) === back) moveDraft(place)
    sessionStorage.removeItem(PUBLIC_DRAFT)
  } catch {
    // No draft was kept.
  }
  if (result === "cancelled") notify("You cancelled the connection to Bluesky.")
  else if (result !== "ready") notify("Couldn’t connect to Bluesky. Try again.")
}

/** A second try with the same words identifies the same post, even if the first reply got lost. */
export function usePostKey() {
  const last = useRef<{ body: string; key: string }>(undefined)
  return (body: string) => {
    if (last.current?.body !== body) last.current = { body, key: crypto.randomUUID() }
    return last.current.key
  }
}

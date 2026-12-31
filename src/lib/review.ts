import type { Integrated, Integration, ReviewProposals } from "../../shared/proposals.ts"
import {
  type DeclineProposal,
  MIN_REVIEW_KEY,
  type PostSettled,
  type PostVerdict,
  type PriorityChange,
  type Queue,
  REVIEW_HEADER,
  type Settled,
  type Verdict,
} from "../../shared/review.ts"
import { engine, store } from "../sync/client.ts"
import { after, HttpError } from "../sync/engine.ts"
import { Signal } from "./signal.ts"
import { updateNow } from "./updates.ts"

const NAME = "cohere:review-key"

function saved(): string | null {
  try {
    return localStorage.getItem(NAME)
  } catch {
    return null
  }
}

type Access = "checking" | "account" | "restricted" | "key" | "locked"
export const reviewAccess = new Signal<Access>("checking")
export const mayReview = (access: Access) => access === "account" || access === "key"

let reviewKey: string | null = null
function keep(key: string | null) {
  reviewKey = key
  try {
    if (key) localStorage.setItem(NAME, key)
    else localStorage.removeItem(NAME)
  } catch {
    // Then it has to be typed again next time.
  }
}

/** The questions that wait, and the posts somebody has reported, once we have heard of them. */
export const queue = new Signal<Queue | null>(null)
/** Why we have not, in words for whoever is waiting. */
export const trouble = new Signal<string | null>(null)

let latest = 0

function changeAccess(access: Access) {
  if (reviewAccess.get() === access) return
  // A reply on its way must not put a private queue back after sign-out.
  latest++
  queue.set(null)
  trouble.set(null)
  reviewAccess.set(access)
}

function checkAccess() {
  const { canReview, connection } = store
  if (canReview === null) return
  if (canReview === undefined) {
    if (reviewAccess.get() === "key" || reviewAccess.get() === "locked") return
    reviewKey = saved()
    return changeAccess(reviewKey ? "key" : "locked")
  }
  // A site that switched to account review has no further use for the old key.
  if (reviewAccess.get() === "checking" || reviewKey) keep(null)
  changeAccess(canReview && !connection.signedOut ? "account" : "restricted")
}
store.watch("me", checkAccess)
store.watch("connection", checkAccess)

/** Ask what is waiting. A key that is new here is kept if it turns out to be the right one. */
export async function refresh(key = reviewKey): Promise<void> {
  if (!key && reviewAccess.get() !== "account") return
  const mine = ++latest
  try {
    const now = await request<Queue>(key)
    if (mine !== latest) return
    if (key && key !== reviewKey) {
      keep(key)
      changeAccess("key")
    }
    queue.set(now)
    trouble.set(null)
  } catch (error) {
    if (mine === latest) trouble.set((error as Error).message)
  }
}

export async function settle(id: string, verdict: Verdict): Promise<Settled> {
  const settled = await request<Settled>(reviewKey, `/${id}`, verdict)
  if ("problem" in settled) return settled
  const known = queue.get()
  if (known) {
    const waiting = known.waiting.filter((question) => question.id !== id)
    queue.set({ ...known, waiting, total: known.total - (known.waiting.length - waiting.length) })
  }
  // Any reply that is still on its way may be from before this. The next one is not.
  void refresh()
  return settled
}

type Action = PostVerdict["action"] | DeclineProposal["action"]
const authorOf = (uri: string): string | undefined => uri.split("/")[2]

/** Whoever is kept out goes with everything they have written. Otherwise, it is about this one post. */
export const goesFor =
  (uri: string, action: Action) =>
  (other: string): boolean =>
    other === uri || (action === "keep out" && authorOf(other) === authorOf(uri))

export async function settlePost(verdict: PostVerdict | DeclineProposal): Promise<PostSettled> {
  const settled = await request<PostSettled>(reviewKey, "/posts", verdict)
  if (verdict.action === "decline" && settled.done === "gone") return settled
  const known = queue.get()
  const isDone = goesFor(verdict.uri, verdict.action)
  if (known) queue.set({ ...known, reported: known.reported.filter((other) => !isDone(other.uri)) })
  void refresh()
  return settled
}

export function forgetKey(problem: string | null = null): void {
  keep(null)
  changeAccess("locked")
  trouble.set(problem)
}

export function openProposals(before?: string): Promise<ReviewProposals> {
  const query = before ? `?before=${encodeURIComponent(before)}` : ""
  return request(reviewKey, `/proposals${query}`)
}

export async function integrate(decision: Integration): Promise<Integrated> {
  const result = await request<Integrated>(reviewKey, "/proposals", decision)
  void refresh()
  return result
}

export async function setPriority(id: string, change: PriorityChange): Promise<boolean> {
  const result = await request<{ saved: boolean }>(reviewKey, `/${id}/priority`, change)
  // Get the current priority even when someone else was first.
  await engine.flush()
  return result.saved
}

async function request<T>(
  key: string | null,
  path = "",
  verdict?: Verdict | PostVerdict | DeclineProposal | Integration | PriorityChange,
): Promise<T> {
  const headers = {
    ...(key && { [REVIEW_HEADER]: encodeURIComponent(key) }),
    "content-type": "application/json",
  }
  const what = verdict ? { method: "POST", body: JSON.stringify(verdict) } : {}
  try {
    const response = await engine.request(`/api/review${path}`, { ...what, headers, signal: after(15_000) })
    return await response.json()
  } catch (error) {
    const status = error instanceof HttpError ? error.status : undefined
    if (status === 409) void updateNow()
    if (!key && (status === 401 || status === 403 || status === 410)) {
      changeAccess("restricted")
      engine.sync()
      throw new Error("Sign in with a reviewer account to continue.")
    }
    const problem = explain(status)
    if (status === 403 && key && key === reviewKey) forgetKey(problem)
    throw new Error(problem)
  }
}

function explain(status: number | undefined): string {
  switch (status) {
    case undefined:
      return "Can’t reach Cohere. Check your connection and try again."
    case 403:
      return "That isn’t the right key."
    case 404:
      return `This isn’t set up yet. Set REVIEWER_DIDS or a REVIEW_KEY of at least ${MIN_REVIEW_KEY} characters.`
    case 409:
      return "There is a new version of Cohere. One moment."
    case 429:
      return "That was wrong too often. Wait a few minutes before you try again."
    default:
      return "That didn’t work. Try again in a moment."
  }
}

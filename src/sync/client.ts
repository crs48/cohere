import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react"
import { askPath, explainProposal, hasDraft, unmarkSent, welcome } from "@/lib/asking"
import { drafts } from "@/lib/drafts"
import { createMove, leaveFor, wayOn } from "@/lib/moved"
import { notify } from "@/lib/notice"
import { navigate } from "@/lib/router"
import { spicy } from "@/lib/settings"
import { useSignal } from "@/lib/signal"
import { lastHandle } from "@/lib/signin"
import { loadAgain, undisturbed, updateNow } from "@/lib/updates"
import type { Group, Order } from "../../shared/people.ts"
import type { Me, Question } from "../../shared/protocol.ts"
import { edition } from "../lib/texts.ts"
import { Backgrounds, type Known } from "./backgrounds.ts"
import { createBefore } from "./before.ts"
import { type Around, CircleKeeper, type CircleSize } from "./circle.ts"
import { type Conversation, Conversations } from "./conversations.ts"
import { createCircleAnswers, createDirectory } from "./directory.ts"
import { Engine } from "./engine.ts"
import { keptHere } from "./kept.ts"
import { Local } from "./local.ts"
import { type Neighbors, People, type Portrait } from "./people.ts"
import { Posting, type Standing } from "./posting.ts"
import { type Asked, Store, type Subject, type View } from "./store.ts"
import { nameOfCopy, whoIn } from "./who.ts"

const who = whoIn(document.cookie)
const name = nameOfCopy(who)
const local = new Local(name, who)

/** This page's store, and the engine that keeps it in step with the server. */
export const store = new Store(who)
store.setSpicy(spicy.get())
spicy.watch(() => store.setSpicy(spicy.get()))

/** Whether something is written on this page that has not been sent. It would stay behind. */
const writing = (): boolean =>
  hasDraft() ||
  drafts.any() ||
  Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input:not([type]), input[type=text]"),
  ).some((field) => field.value.trim() !== "")

/**
 * Whether this is a moment to leave, as far as this page can tell by itself: the new address can be reached, that
 * disturbs nobody, which is right after the page has opened or when nobody is looking at it, and the page has
 * nothing in mind that would stay behind.
 */
const calm = (): boolean =>
  navigator.onLine &&
  store.connection.online &&
  !undisturbed.get() &&
  (document.hidden || performance.now() < 10_000) &&
  store.pending === 0 &&
  !store.rejected &&
  !writing()

/** Until when nobody needs to look again. What was found does not go away by itself, and looking opens databases. */
let keptUntil = 0

/**
 * If the site has moved, this page goes along (see lib/moved.ts). What a browser keeps stays with the address it was
 * kept under, so the page only leaves if none of it is still needed: no answer that the server does not have yet, no
 * question that was turned down and waits to be reworded, nothing half written, and nothing in what the browser has
 * stored (see kept.ts). That is looked at afresh each time, because another tab can have left something there.
 */
async function mayGo(): Promise<boolean> {
  if (!calm() || performance.now() < keptUntil) return false
  // Not having been able to look is not a no.
  const kept = await keptHere().catch(() => true)
  if (kept) keptUntil = performance.now() + 5_000
  // The look took a moment, in which somebody may have begun something.
  return !kept && calm()
}

const follow = createMove({
  here: () => location,
  mayGo,
  go: (address) => void leaveFor(wayOn(address, store.who !== null && !store.connection.signedOut)),
})

export const engine = new Engine({
  store,
  local,
  channel: "BroadcastChannel" in globalThis ? new BroadcastChannel(name) : undefined,
  fetch: async (path, init) => {
    const answer = await fetch(path, init)
    follow(answer)
    return answer
  },
  onRejected: (rejected) => {
    for (const { question } of rejected) unmarkSent(question.body)
    // Whoever is still looking at one gets their words back at once. The rest can wait (see Status).
    const open = rejected.find(({ question }) => location.pathname === `/q/${question.id}`)
    if (!open) return
    reword(open, { replace: true })
    const { problem, into } = open
    notify(explainProposal(problem), into && store.question(into) ? link("See it", `/q/${into}`) : undefined)
  },
  onAccepted: (accepted) => {
    // Whoever is looking at one that has been joined with another goes along to that one.
    const moved = accepted.find(({ mine, now }) => mine.id !== now.id && location.pathname === `/q/${mine.id}`)
    if (moved) navigate(`/q/${moved.now.id}`, { replace: true })
    const { now } = accepted[0]!
    const text = welcome(accepted, store.isAnswered(now.id))
    if (accepted.length > 1) notify(text, link("See them", "/?sort=new&show=all&from=visitors"))
    else notify(text, location.pathname === `/q/${now.id}` ? undefined : link("See it", `/q/${now.id}`))
  },
  onOutdated: () => void updateNow(),
  onForgotten: () => {
    // Nothing here is to say who that was, any more than on the device where they did it.
    lastHandle.set(null)
    location.reload()
  },
  onSomebodyElse: loadAgain,
  isCurrent,
})
export const circle = new CircleKeeper({ store, engine, local })
export const people = new People(engine)
export const backgrounds = new Backgrounds(engine, edition)
export const conversations = new Conversations(engine)
export const posting = new Posting(engine)
export const { before, adopt, discard } = createBefore(engine)

store.watch("me", () => {
  const { me } = store
  // Until the server has said more, the DID stands in for the handle.
  if (me && me.handle !== me.did) lastHandle.set(me.handle)
})

// Whether posts can be written from here is asked once, as early as can be, so that the page seldom has to change
// under anybody. It is asked again when it turns out that nobody is signed in any more, and when there was no answer
// and the connection is back.
void posting.look()
let lastConnection = store.connection
store.watch("connection", () => {
  const [was, now] = [lastConnection, store.connection]
  lastConnection = now
  if (was.signedOut !== now.signedOut || (now.online && !was.online && !posting.known.get())) void posting.look()
})

/** On another tab, somebody may have signed in or out. Then this page makes room for one that is theirs. */
function isCurrent(): boolean {
  const known = store.connection.signedOut ? null : store.who
  if (whoIn(document.cookie) === known) return true
  location.reload()
  return false
}
document.addEventListener("visibilitychange", () => document.hidden || isCurrent())
// Going back brings up a page the way it was left.
addEventListener("pageshow", ({ persisted }) => persisted && isCurrent())

const link = (label: string, to: string) => ({ label, run: () => void navigate(to) })

/** Go back to the form with the words of a question that was rejected. */
export function reword({ question }: Asked, options?: { replace: boolean }): void {
  engine.dismiss(question.id)
  navigate(askPath({ text: question.body, topic: question.topicId }), options)
}

function useWatched<T>(target: string, read: () => T): T {
  return useSyncExternalStore(
    useCallback((callback) => store.watch(target, callback), [target]),
    read,
  )
}

export const useQuestion = (id: string): Question | undefined => useWatched(id, () => store.question(id))
export const useView = (id: string): View => useWatched(id, () => store.view(id))
export const useConnection = () => useWatched("connection", () => store.connection)
/** You, or null if nobody is signed in. */
export const useMe = (): Me | null => useWatched("me", () => store.me)
/** What the people around you say about a question. */
export const useCircle = (id: string): Around => useSyncExternalStore(store.circle.watch, () => store.circle.around(id))
/** How many people around you are here. */
export const useCircleSize = (): CircleSize => useSyncExternalStore(store.circle.watch, () => store.circle.size)

const RETRY_MS = 2_000
const MAX_RETRY_MS = 60_000
/**
 * Whoever has no connection waits until it is back. But it can also be that a single request got lost, or that the
 * server has to hear from Bluesky first and does not. Then the page asks again a little later, and after twice as long
 * each time that follows.
 */
function useRetry(latest: { state: string }, ask: () => void): void {
  const { online } = useConnection()
  const tries = useRef(0)
  // biome-ignore lint/correctness/useExhaustiveDependencies: each time that it fails, this is another object
  useEffect(() => {
    if (!["offline", "partly"].includes(latest.state) || !online) {
      tries.current = 0
      return
    }
    const timer = setTimeout(ask, Math.min(MAX_RETRY_MS, RETRY_MS * 2 ** tries.current++))
    return () => clearTimeout(timer)
  }, [latest, online])
}

/** Who around you is here, and how much you agree with each of them. */
export function usePeople(freshMs = 0): Neighbors {
  const { online } = useConnection()
  const size = useCircleSize()
  const around = useSignal(people.around)
  // biome-ignore lint/correctness/useExhaustiveDependencies: both are a reason to ask again
  useEffect(() => {
    if (who) void people.refresh(freshMs)
  }, [online, size])
  useRetry(around, () => void people.refresh(freshMs))
  return around
}

/** Keep each order separate so that a slow reply never replaces a different list. */
const directories = new Map<string, ReturnType<typeof createDirectory>>()

export function useDirectory(group: Group, order: Order) {
  const key = `${group}/${order}`
  if (!directories.has(key)) directories.set(key, createDirectory(engine, group, order))
  const { list, load } = directories.get(key)!
  const { online } = useConnection()
  const size = useCircleSize()
  const latest = useSignal(list)
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new connection or a change in who is here can mean new rows
  useEffect(() => void load(), [load, online, size])
  useRetry(latest, () => void load())
  return { ...latest, ready: size.ready, more: () => void load(true) }
}

/** Names belong to the open question only. A late reply for another question cannot replace them. */
export function useCircleAnswers(id: string) {
  const { online } = useConnection()
  const { list, load, watch } = useMemo(() => createCircleAnswers(engine, id), [id])
  const latest = useSignal(list)
  useEffect(() => (online ? watch() : undefined), [watch, online])
  useRetry(latest, () => void load())
  return latest.state === "ready" ? { ...latest, more: () => void load(true) } : null
}

/** Somebody's name, and what they have answered. */
export function useProfile(did: string): Portrait {
  const { online } = useConnection()
  const portrait = useSignal(people.portrait(did))
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the connection is back, it is worth another try
  useEffect(() => void people.look(did), [did, online])
  useRetry(portrait, () => void people.look(did))
  return portrait
}

/** What there is to know about a question. */
export function useBackground(id: string): Known {
  const { online } = useConnection()
  const known = useSignal(backgrounds.of(id))
  const look = () => id && void backgrounds.look(id)
  // biome-ignore lint/correctness/useExhaustiveDependencies: once the connection is back, it is worth another try
  useEffect(() => void look(), [id, online])
  useRetry(known, look)
  return known
}

/** What people say about a question on Bluesky. When there is more of it or less, everybody hears of that. */
export function useConversation(id: string): Conversation {
  const { online } = useConnection()
  const { posts } = useView(id)
  const conversation = useSignal(conversations.of(id))
  // biome-ignore lint/correctness/useExhaustiveDependencies: both are a reason to ask again
  useEffect(() => void conversations.refresh(id), [id, online, posts])
  useEffect(() => conversations.counted(id, posts), [id, posts])
  // What was just written from here is only shown on the word of this page for a while.
  const { until } = conversation
  useEffect(() => {
    if (until === null) return
    const timer = setTimeout(() => conversations.tidy(id), Math.max(0, until - Date.now()) + 50)
    return () => clearTimeout(timer)
  }, [id, until])
  useRetry(conversation, () => void conversations.refresh(id))
  return conversation
}

/**
 * How many posts there are about a question. One that was written from here a moment ago counts at once, whether or
 * not the server has got round to it.
 */
export function usePosts(id: string): number {
  const { posts } = useView(id)
  return Math.max(posts, useSignal(conversations.of(id)).atLeast)
}

/** Whether posts can be written on Bluesky from here, and what it takes: see Posting. */
export const usePosting = (): Standing => useSignal(posting.now)

/** Only offer to finish elsewhere once the server has actually switched posting off. */
export function usePostingOff(): boolean {
  const state = usePosting()
  const known = useSignal(posting.known)
  return known && state === "off"
}

/** Draw this component again whenever something changes in the whole of a subject. */
export const useSubject = (subject: Subject): number => useWatched(subject, () => store.revision(subject))

const LATER_MS = 180
/** The same, a moment later: for what an answer should not have to wait for. */
export function useSubjectLater(subject: Subject): void {
  const [, redraw] = useState(0)
  useEffect(() => {
    let timer = 0
    const stop = store.watch(subject, () => {
      clearTimeout(timer)
      timer = window.setTimeout(() => redraw((n) => n + 1), LATER_MS)
    })
    return () => {
      stop()
      clearTimeout(timer)
    }
  }, [subject])
}

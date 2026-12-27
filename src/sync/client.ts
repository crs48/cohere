import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react"
import { askPath, explain, hasDraft, welcome } from "@/lib/asking"
import { createMove, leaveFor } from "@/lib/moved"
import { notify } from "@/lib/notice"
import { navigate } from "@/lib/router"
import { useSignal } from "@/lib/signal"
import { lastHandle } from "@/lib/signin"
import { loadAgain, undisturbed, updateNow } from "@/lib/updates"
import type { Me, Question } from "../../shared/protocol.ts"
import { edition } from "../lib/texts.ts"
import { Backgrounds, type Known } from "./backgrounds.ts"
import { createBefore } from "./before.ts"
import { type Around, CircleKeeper, type CircleSize } from "./circle.ts"
import { type Conversation, Conversations } from "./conversations.ts"
import { Engine } from "./engine.ts"
import { keptElsewhere } from "./kept.ts"
import { Local } from "./local.ts"
import { type Neighbors, People, type Portrait } from "./people.ts"
import { type Asked, Store, type Subject, type View } from "./store.ts"
import { nameOfCopy, whoIn } from "./who.ts"

const who = whoIn(document.cookie)
const name = nameOfCopy(who)
const local = new Local(name, who)

/** This page's store, and the engine that keeps it in step with the server. */
export const store = new Store(who)

/** Whether this browser keeps something else under this address that is still needed. Null until it has looked. */
let elsewhere: boolean | null = null
/** When it last looked. Looking means opening databases, and the question comes every second. */
let looked = Number.NEGATIVE_INFINITY

/** Whether a question with these words is on its way to the server, or waits there. Then they are no draft. */
const sent = (body: string): boolean => {
  for (const { question, status } of store.asked.values()) {
    if (status !== "rejected" && question.body === body) return true
  }
  return false
}

/** Whether something is written on this page that has not been sent. It would stay behind. */
const writing = (): boolean =>
  hasDraft(sent) ||
  Array.from(
    document.querySelectorAll<HTMLInputElement | HTMLTextAreaElement>("textarea, input:not([type]), input[type=text]"),
  ).some((field) => field.value.trim() !== "")

/**
 * What a browser keeps stays with the address it was kept under. So a page may only leave if none of it is still
 * needed: no answer that the server does not have yet, no question that was turned down and waits to be reworded,
 * nothing half written, and nothing in the copies that this page has not open (see kept.ts).
 */
function nothingStays(): boolean {
  if (store.pending > 0 || store.rejected || writing()) return false
  // Asked again every few seconds, because another tab can leave something behind as well.
  if (performance.now() - looked > 5_000) {
    looked = performance.now()
    keptElsewhere(name).then(
      (kept) => {
        elsewhere = kept
      },
      // Not having been able to look is not a no.
      () => {
        elsewhere = null
      },
    )
  }
  return elsewhere === false
}

/**
 * If the site has moved, this page goes along (see lib/moved.ts): only if nothing stays behind, only while the new
 * address can be reached, and at a moment when that disturbs nobody, which is right after the page has opened or
 * when nobody is looking at it.
 */
const follow = createMove({
  here: () => location,
  mayGo: () =>
    navigator.onLine &&
    store.connection.online &&
    !undisturbed.get() &&
    (document.hidden || performance.now() < 10_000) &&
    nothingStays(),
  go: (address) => void leaveFor(address),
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
    // Whoever is still looking at one gets their words back at once. The rest can wait (see Status).
    const open = rejected.find(({ question }) => location.pathname === `/q/${question.id}`)
    if (!open) return
    reword(open, { replace: true })
    const { problem, into } = open
    notify(explain(problem), into && store.question(into) ? link("See it", `/q/${into}`) : undefined)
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
export const { before, adopt, discard } = createBefore(engine)

store.watch("me", () => {
  const { me } = store
  // Until the server has said more, the DID stands in for the handle.
  if (me && me.handle !== me.did) lastHandle.set(me.handle)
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
  useRetry(conversation, () => void conversations.refresh(id))
  return conversation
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

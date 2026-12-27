import { backgrounds } from "@/sync/client"
import { askedByVisitor } from "../../shared/ask.ts"
import { cursor, isWide, lastInput } from "./cursor"
import { isUnderway } from "./glide"
import { overlay } from "./overlay"
import { Signal } from "./signal"
import { asking } from "./signin"
import { sitting } from "./sitting"
import { openQuestions } from "./texts"

/**
 * What there is to know about a question comes up beside it, so that nobody has to leave the list for it. For a mouse
 * and for the keys it is a card, which is only there to be read. It never gets in the way: the mouse goes right through
 * it, and as soon as that is on another question, the card is gone. For a finger it is a sheet, with all that the
 * question's own page has as well.
 */
export interface Peek {
  id: string
  /** A mouse that rests on the words, the sign beside them, the key I, or a finger. */
  by: "mouse" | "sign" | "keys" | "hand"
}
export const peek = new Signal<Peek | null>(null)

export const isSheet = ({ by }: Peek): boolean => by === "hand"
/** Whoever has only come to rest on the words has not asked for anything. */
export const isAsked = ({ by }: Peek): boolean => by !== "mouse"
/** Nobody has looked into the questions that visitors ask, nor into some of the others yet. */
export const hasBackground = (id: string): boolean => !askedByVisitor(id) && !openQuestions.has(id)

/** So long a mouse has to rest on the words, in milliseconds. Whoever only goes by, or reads and answers, sees nothing of it. */
const REST_MS = 450
/** No hand is quite still. In pixels. */
const STILL = 5
/** Nobody has seen yet that it is there. Whoever taps on its sign by then wants to see it, or has tapped twice. */
const UNSEEN_MS = 400

let mouse = { x: -1, y: -1 }
let resting: { id: string; x: number; y: number } | null = null
/** Its card has just been sent away, and the mouse is still on its words. That is no reason to bring it back. */
let spent: string | null = null
let rest = 0
let shownAt = Number.NEGATIVE_INFINITY

export function listenToRest(): void {
  const passive = { passive: true, capture: true }
  // This comes after `follow`, which knows whether the mouse has really been used.
  addEventListener("pointermove", moved, passive)
  addEventListener("pointerdown", pressed, passive)
  addEventListener("scroll", scrolled, passive)
  addEventListener("keydown", typed, true)
  addEventListener("resize", () => peek.get()?.by !== "hand" && close())
  document.documentElement.addEventListener("pointerleave", () => {
    if (["mouse", "sign"].includes(peek.get()?.by ?? "")) close()
  })
  peek.watch(goAlong)
}

/** For the key I, once to see it, and once more to be rid of it. */
export function toggle(id: string): void {
  if (peek.get()?.by === "keys") dismiss()
  else show(id, "keys")
}

/** For the sign beside a question. In a small window there is hardly any room for a card, so there it is a sheet too. */
export function tap(id: string): void {
  const input = lastInput()
  if (peek.get()?.id !== id) show(id, input === "touch" || !isWide() ? "hand" : input === "keys" ? "keys" : "sign")
  else if (performance.now() - shownAt > UNSEEN_MS) dismiss()
}

export const close = (): void => peek.set(null)

function show(id: string, by: Peek["by"]): void {
  forget()
  void backgrounds.look(id)
  shownAt = performance.now()
  peek.set({ id, by })
}

function dismiss(): void {
  spent = questionAt(document.elementFromPoint(mouse.x, mouse.y))
  close()
}

const questionAt = (target: Element | null): string | null =>
  target?.closest<HTMLElement>("[data-question]")?.dataset.question ?? null

/** The question on whose words the mouse is. On a wide screen their link covers the whole line, so that is not enough. */
function wordsAt(target: Element | null, { x, y }: { x: number; y: number }): string | null {
  const words = target?.closest<HTMLElement>(".question-row h3 a")
  if (!words) return null
  const isOn = [...words.getClientRects()].some(
    ({ left, right, top, bottom }) => x > left - STILL && x < right + STILL && y > top - STILL && y < bottom + STILL,
  )
  const id = questionAt(words)
  return isOn && id !== null && hasBackground(id) ? id : null
}

function moved({ pointerType, buttons, clientX: x, clientY: y, target }: PointerEvent): void {
  // Sometimes it is the page that has moved, and not the mouse.
  if (pointerType !== "mouse" || lastInput() !== "mouse" || (x === mouse.x && y === mouse.y)) return
  mouse = { x, y }
  const open = peek.get()
  if (open && isSheet(open)) return
  if (open && questionAt(target as Element) !== open.id) close()

  const id = buttons === 0 ? wordsAt(target as Element, mouse) : null
  if (id !== spent) spent = null
  if (id === null || id === spent || id === open?.id) forget()
  else if (resting?.id !== id || Math.hypot(x - resting.x, y - resting.y) >= STILL) restOn(id)
}

function restOn(id: string): void {
  forget()
  const here = { id, ...mouse }
  resting = here
  // It is there by the time it comes up.
  const known = backgrounds.look(id)
  rest = window.setTimeout(async () => {
    await known
    if (resting !== here || backgrounds.of(id).get().state !== "ready") return
    const isBusy = overlay.get() === "menu" || sitting.get() || asking.get() || isUnderway()
    if (!isBusy && wordsAt(document.elementFromPoint(mouse.x, mouse.y), mouse) === id) show(id, "mouse")
  }, REST_MS)
}

function forget(): void {
  clearTimeout(rest)
  resting = null
}

function pressed({ target }: PointerEvent): void {
  forget()
  spent = questionAt(target as Element)
  const open = peek.get()
  if (!open || isSheet(open)) return
  // The sign beside it sends it away by itself.
  if (spent === open.id && (target as Element).closest("[data-sign=background]")) return
  close()
}

function scrolled(): void {
  forget()
  const open = peek.get()
  if (!open || isSheet(open)) return
  // The keys take the list along, and the card as well.
  if (open.by === "keys" && lastInput() === "keys") peek.set({ ...open })
  else close()
}

const HELD = ["Shift", "Meta", "Control", "Alt"]

function typed(event: KeyboardEvent): void {
  forget()
  const open = peek.get()
  // Whoever holds one of these down may want to take a picture of it.
  if (!open || isSheet(open) || HELD.includes(event.key) || event.metaKey || event.ctrlKey) return
  if (event.key === "Escape") {
    // It sends away this card, and nothing else.
    event.preventDefault()
    event.stopPropagation()
    dismiss()
  } else if (open.by !== "keys") close()
}

/** Whoever goes on to another question with the keys gets to see what there is to know about that one as well. */
let unwatch = (): void => {}
function goAlong(): void {
  unwatch()
  const open = peek.get()
  unwatch = open === null ? () => {} : cursor.watch(open.id, () => queueMicrotask(catchUp))
}
function catchUp(): void {
  const open = peek.get()
  if (!open || cursor.id === open.id) return
  // By now the list has taken its new place.
  if (open.by === "keys" && lastInput() === "keys" && cursor.id !== null) show(cursor.id, "keys")
  else close()
}

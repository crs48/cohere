import { posting } from "@/sync/client"
import { focusOn, inSight } from "./answering"
import { composerFor } from "./bluesky"
import { cursor, lastInput } from "./cursor"
import { drafts } from "./drafts"
import { rearrange } from "./glide"
import { depthOf, listEnd, placeOf } from "./parts"
import { linger } from "./reveal"
import { Signal } from "./signal"
import { talkAbout } from "./talking"

/**
 * Somebody who has just answered may want to say why. A field for that opens right below the question in the list, and
 * only there where they ask for it. They are still on the next question all the while, so that they go on from there as
 * if nothing had been in between.
 */
export const remarking = new Signal<string | null>(null)
export const isRemarking = (id: string): boolean => remarking.get() === id

/** The questions about which they have said something from the list since this page was opened. */
const said = new Set<string>()
/** Whether they have said something, or have begun to. */
export const hasRemark = (id: string): boolean => said.has(id) || Boolean(drafts.of(id)?.text.trim())

/** A field takes the focus when it has just been asked for. */
let isWanted = false
export function takeFocus(): boolean {
  const was = isWanted
  isWanted = false
  return was
}

/** With a phone's keyboard there is only so much room, as a part of what there is without it. */
const ABOVE_KEYBOARD = 0.5
/** Where the question that they were on was when the field opened, to be put back there. */
let left: { id: string; top: number } | null = null
const topOf = (place: HTMLElement): number => depthOf(place) - scrollY

/** Opens the field below a question they have answered, or closes it again. */
export function remark(id: string): void {
  const here = placeOf(id)
  // On its own page the field is there already.
  if (!here?.matches(".question-row")) {
    talkAbout(id)
    return
  }
  if (isRemarking(id)) {
    leaveRemark()
    return
  }
  if (posting.now.get() === "off") {
    window.open(composerFor(id, drafts.of(id)?.text), "_blank", "noopener,noreferrer")
    return
  }
  const on = cursor.id === null ? null : placeOf(cursor.id)
  left = on && { id: cursor.id!, top: topOf(on) }
  const before = topOf(here)
  const other = fieldNow()
  if (other) linger(other)
  isWanted = true
  rearrange(() => remarking.set(id), {
    feel: "swift",
    scroll() {
      // The question stays where it is, unless it or its field would not be in view.
      const { top, bottom } = inSight()
      if (before < top) return topOf(here) - top
      const { height } = here.getBoundingClientRect()
      const end = lastInput() === "touch" ? top + (bottom - top) * ABOVE_KEYBOARD : bottom - 8
      return topOf(here) - before + Math.max(0, Math.min(before + height - end, before - top))
    },
  })
}

/** Closes the field. What is written in it is kept, and they are back where they were. */
export function leaveRemark(): void {
  const field = fieldNow()
  const wasInside = field?.contains(document.activeElement) ?? false
  if (field) linger(field)
  const on = left && left.id === cursor.id ? placeOf(left.id) : null
  const top = left?.top ?? 0
  rearrange(() => remarking.set(null), { feel: "swift", scroll: () => (on ? topOf(on) - top : 0) })
  left = null
  if (!wasInside) return
  const next = cursor.id === null ? null : placeOf(cursor.id)
  if (next) focusOn(next)
  else listEnd()?.querySelector("a")?.focus({ preventScroll: true })
}

/** How many fields are on the page. One that only fades out with its list does not count. */
let there = 0
/** Whoever comes back to the list finds it as it always is, with nothing open. Their words are kept. */
export function come(id: string): () => void {
  there++
  return () => {
    there--
    // While this is developed, React takes everything off the page once and puts it back at once.
    queueMicrotask(() => {
      if (isRemarking(id) && there === 0) remarking.set(null)
    })
  }
}

/** It is there on Bluesky, so the field is done. */
export function remarked(id: string): void {
  said.add(id)
  if (isRemarking(id)) leaveRemark()
}

const fieldNow = (): HTMLElement | null => document.querySelector<HTMLElement>(".remark:not([inert])")

import { Component, type ReactNode, type RefObject } from "react"

interface Held {
  field: HTMLElement
  /** How far down the screen it was, in pixels. */
  top: number
}

/**
 * Keeps the field that somebody is writing in where it is on the screen. A list can change above it at any time,
 * because other people post, and the page must not jump under whoever is in the middle of a sentence. Browsers would
 * see to that by themselves, but here they are told not to (see overflow-anchor in index.css), because of everything
 * else that moves. And if the field itself goes, the focus is not lost with it.
 */
export class Steady extends Component<{ within: RefObject<HTMLElement | null>; children: ReactNode }> {
  /** Called when everything is still where it was, right before what is new gets on the page. */
  override getSnapshotBeforeUpdate(): Held | null {
    const field = document.activeElement
    const isIn = field instanceof HTMLTextAreaElement && this.props.within.current?.contains(field)
    return isIn ? { field, top: field.getBoundingClientRect().top } : null
  }

  override componentDidUpdate(_: unknown, __: unknown, held: Held | null) {
    if (!held) return
    if (!held.field.isConnected) {
      // The field has gone from under whoever was in it, with the post that it was below or because nobody can write
      // here any more. The focus stays as near as it can, with what all of this is part of.
      if (document.activeElement?.matches("body, main"))
        this.props.within.current?.closest<HTMLElement>("[tabindex]")?.focus({ preventScroll: true })
      return
    }
    const moved = held.field.getBoundingClientRect().top - held.top
    if (Math.abs(moved) >= 0.5) scrollBy(0, moved)
  }

  override render() {
    return this.props.children
  }
}

import { type RefObject, useCallback, useLayoutEffect, useRef } from "react"
import { isCalm, type Playing, play } from "./motion"

/** Each row says who it is with `data-key`, or it is a question. */
const nameOf = ({ dataset }: HTMLElement): string => (dataset.key ?? dataset.question)!

/** How far down in its list a row is. While the list is on its way itself, a browser counts from there, and otherwise from further out. */
const topIn = (list: HTMLElement, row: HTMLElement): number =>
  row.offsetTop - (row.offsetParent === list ? 0 : list.offsetTop)

/** Rows on their way, and how far they still have to go, in pixels. */
const underway = new WeakMap<Element, Playing>()

interface Row {
  row: HTMLElement
  name: string
  top: number
  height: number
  /** Where it was the last time, unless it is new. */
  was: number | undefined
}

/** The rows of a list, and of every list `within` those: each is measured from the top of what it is a row of. */
function rowsOf(list: HTMLElement, within: string | undefined, before?: Map<string, number>): Row[][] {
  const lists = [list, ...(within ? list.querySelectorAll<HTMLElement>(within) : [])]
  return lists.map((each) =>
    ([...each.children] as HTMLElement[])
      .filter(({ dataset }) => dataset.key ?? dataset.question)
      .map((row) => {
        const name = nameOf(row)
        return { row, name, top: topIn(each, row), height: row.offsetHeight, was: before?.get(name) }
      }),
  )
}
const topsOf = (lists: Row[][]) => new Map(lists.flat().map(({ name, top }) => [name, top]))

interface Options {
  /** While it is, nothing moves: somebody is busy in one of the rows, and the page keeps that one where it is instead. */
  isHeld?: () => boolean
  /** Which parts of a row have rows of their own. */
  within?: string
}

/**
 * Lets the rows of a short list make room for each other while some of them come and others go. Returns what to call
 * when a row has changed its height by itself, so that nobody takes that for a move later on.
 */
export function useMakingRoom(list: RefObject<HTMLElement | null>, { isHeld, within }: Options = {}): () => void {
  const last = useRef<Map<string, number>>(undefined)
  useLayoutEffect(() => {
    const before = last.current
    const lists = list.current ? rowsOf(list.current, within, before) : []
    last.current = topsOf(lists)
    if (!before || isHeld?.()) return
    const isNew = lists.flat().filter(({ was }) => was === undefined)
    lists.forEach((rows, depth) => {
      const [first] = rows
      // What is part of something new comes along with it.
      if (!first || isNew.some(({ row }) => row !== first.row && row.contains(first.row))) return
      // And whoever asked for less motion has enough with the list itself.
      if (depth === 0 || !isCalm()) makeRoom(rows)
    })
  })
  return useCallback(() => {
    if (list.current && last.current) last.current = topsOf(rowsOf(list.current, within))
  }, [list, within])
}

function makeRoom(rows: Row[]): void {
  // First it is clear for each of them how far it has to go, from where you see it now.
  const ways = rows.map(({ row, top, was }) => {
    if (was === undefined) return null
    const { left, speed } = underway.get(row)?.now() ?? { left: 0, speed: 0 }
    return { from: was - top + left, speed }
  })
  rows.forEach(({ row, top, height }, i) => {
    const way = ways[i]
    if (way) {
      if (Math.abs(way.from) > 0.4)
        underway.set(row, play(row, { transform: (left) => `translateY(${left}px)` }, "glide", way))
      return
    }
    const come = { opacity: (left: number) => 1 - left, transform: (left: number) => `translateY(${left * 6}px)` }
    play(row, come, "swift")
    // What is below it makes room, and uncovers it on its way. So nobody reads one text through another.
    const next = ways.findIndex((each, n) => n > i && each !== null)
    const { from = 0, speed = 0 } = ways[next] ?? {}
    if (from >= 0) return
    const covered = (left: number) => top + height - (rows[next]!.top + left)
    play(row, { clipPath: (left) => `inset(-1rem -3rem ${Math.max(-16, covered(left))}px)` }, "glide", {
      from,
      speed,
    })
  })
}

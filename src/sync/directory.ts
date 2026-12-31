import type { CircleAnswers, Group, Order, PeopleResponse } from "../../shared/people.ts"
import type { Person } from "../../shared/protocol.ts"
import { Signal } from "../lib/signal.ts"
import type { Around } from "./circle.ts"
import type { Engine } from "./engine.ts"

interface List<T> {
  state: "loading" | "ready" | "offline"
  people: T[]
  next: number | null
  adding: boolean
}

export function createDirectory(engine: Engine, who: Group, order: Order) {
  const path = `/api/people?who=${who}&order=${order}`
  return createList((offset) => engine.read<PeopleResponse>(`${path}&offset=${offset}`, { dependsOnYou: true }))
}

export function createCircleAnswers(engine: Engine, id: string) {
  const path = `/api/circle/${encodeURIComponent(id)}`
  const answers = createList((offset) => engine.read<CircleAnswers>(`${path}?offset=${offset}`, { dependsOnYou: true }))
  const { circle, stats } = engine.store

  // Two people can swap sides or one can replace another in your network without changing either count.
  function watch() {
    let around: Around | undefined
    let revision: number | undefined
    const refresh = (reset: boolean) => {
      const next = circle.around(id)
      const latest = stats.get(id)?.[5]
      if (!reset && next === around && latest === revision) return
      around = next
      revision = latest
      if (around.following || around.followers) void answers.load()
    }
    refresh(true)
    return circle.watch(refresh)
  }

  return { ...answers, watch }
}

/** A refresh should bring back as many pages as we have already shown. */
function createList<T extends Person>(read: (offset: number) => Promise<{ people: T[]; next: number | null }>) {
  const list = new Signal<List<T>>({ state: "loading", people: [], next: null, adding: false })
  let latest = 0
  let shown = 0
  let wanted = 1

  async function load(more = false): Promise<void> {
    const before = list.get()
    if (more && (before.adding || before.next === null)) return
    const mine = ++latest
    if (more) {
      // If we lose the connection, the next refresh should still bring the extra page.
      wanted = shown + 1
      list.set({ ...before, adding: true })
    }
    try {
      let offset = more ? before.next : 0
      let count = more ? shown : 0
      const found = new Map((more ? before.people : []).map((person) => [person.did, person]))
      while (offset !== null && count < wanted) {
        const page = await read(offset)
        if (mine !== latest) return
        // Someone may have moved up the list since the last page, or a whole page may be hidden by blocks.
        const previous = found.size
        for (const person of page.people) found.set(person.did, person)
        if (found.size > previous) count++
        offset = page.next ?? null
      }
      shown = count
      wanted = Math.max(1, shown)
      list.set({ state: "ready", people: [...found.values()], next: offset, adding: false })
    } catch {
      if (mine === latest) list.set({ ...before, state: "offline", adding: false })
    }
  }

  return { list, load }
}

import type { Group, Neighbor, Order, PeopleResponse } from "../../shared/people.ts"
import { Signal } from "../lib/signal.ts"
import type { Engine } from "./engine.ts"

interface List {
  state: "loading" | "ready" | "offline"
  people: Neighbor[]
  next: number | null
  adding: boolean
}

/** Keep the list in memory so Back can restore the row somebody opened, even on a later page. */
export function createDirectory(engine: Engine, who: Group, order: Order) {
  const list = new Signal<List>({ state: "loading", people: [], next: null, adding: false })
  const path = `/api/people?who=${who}&order=${order}`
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
        const url = offset ? `${path}&offset=${offset}` : path
        const page = await engine.read<PeopleResponse>(url, { dependsOnYou: true })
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

import { openDB } from "idb"
import type { Asked, Vote } from "./store.ts"

/** The names of the databases that hold what somebody said: one from before accounts, and one for each account. */
export interface Copies {
  before: string
  accounts: string
}
const COPIES: Copies = { before: "cohere", accounts: "cohere:did:" }

/**
 * Whether this browser keeps something under this address that is still needed: answers from before there were
 * accounts, which only this browser can hand over or delete (see before.ts), or what an account said that the server
 * never got. A page cannot tell that by what it has in mind. It only knows the copy of whoever is signed in, so it
 * would take a browser that somebody was signed out of for one with nothing in it. And of its own copy it does not
 * know what another tab has put there, like a question that was asked in a tab that is closed by now.
 *
 * It throws if it could not look. Nobody may take that for a no.
 */
export async function keptHere({ before, accounts }: Copies = COPIES): Promise<boolean> {
  // A browser that cannot say which databases it has shows nothing of them anywhere else in the app either.
  if (typeof indexedDB.databases !== "function") return false
  for (const { name } of await indexedDB.databases()) {
    if (!name || (name !== before && !name.startsWith(accounts))) continue
    // Opening a database that has gone in the meantime would make an empty one, which nothing could use.
    let gone = false
    const database = await openDB(name, undefined, {
      upgrade(_database, from, _to, making) {
        gone = from === 0
        if (gone) making.abort()
      },
    }).catch((error: unknown) => {
      if (gone) return null
      throw error
    })
    if (!database) continue
    try {
      const stores = database.objectStoreNames
      const votes: Vote[] = stores.contains("votes") ? await database.getAll("votes") : []
      if (name === before ? votes.length > 0 : votes.some((vote) => vote.dirty)) return true
      const asked: Asked[] = name !== before && stores.contains("asked") ? await database.getAll("asked") : []
      if (asked.some(({ status }) => status !== "review")) return true
    } finally {
      // As long as it is open, nobody can delete it.
      database.close()
    }
  }
  return false
}

import { setTimeout as sleep } from "node:timers/promises"
import postgres from "postgres"

/** Apart from the locks that the migrations and the refresher take, which have one number each. */
const SPACE = 7_264_017
/**
 * Whoever holds a lock asks Bluesky for something, and that can take half a minute. The next one waits for it, and
 * does not give up before the first one has.
 */
const PATIENCE_MS = 45_000
/** Whoever finds a name taken by another server asks again after so long, and then less and less often. */
const [ASK_AGAIN_MS, ASK_AGAIN_AT_MOST_MS] = [20, 250]

export interface LockOptions {
  /** How long somebody waits for a name that another server holds. */
  patienceMs?: number
}

export type Locks = ReturnType<typeof createLocks>

/**
 * One thing at a time under each name, on every server that shares the database. Two of them run side by side during
 * each deployment, and a token to come back to Bluesky with works once: if both used it, the permission would be gone.
 *
 * The locks are the database's own, and it lets go of them by itself when a server dies. A server holds all of its
 * locks on one connection that nothing else uses, and nobody waits inside the database: whoever finds a name taken
 * asks again a moment later. So waiting for a name can never take a connection from somebody who only wants to read,
 * and a name that is held for long keeps nobody waiting but those who want that very name. Anybody can run the server
 * of their own account, and make it as slow as they like.
 *
 * Whoever holds a name must not ask for the same one again: they would wait for themselves.
 */
export function createLocks(databaseUrl: string, { patienceMs = PATIENCE_MS }: LockOptions = {}) {
  const sql = postgres(databaseUrl, {
    // The database counts a lock for the connection that took it, so it has to be the same one every time.
    max: 1,
    // And one that is never swapped for a new one because of its age: when a connection ends, whatever is held on it
    // is free, whether its work is done or not.
    max_lifetime: null,
    idle_timeout: null,
    connect_timeout: 10,
    // If the database cannot be reached, whoever asks hears that, and does not wait for good.
    queue_timeout: 20,
    connection: { application_name: "cohere-locks", statement_timeout: 10_000 },
    onnotice: false,
  })

  /** Who is last in line under each name on this server. */
  const lines = new Map<string, Promise<void>>()

  async function across<T>(name: string, work: () => T | PromiseLike<T>): Promise<T> {
    const until = Date.now() + patienceMs
    for (let pause = ASK_AGAIN_MS; ; pause = Math.min(pause * 2, ASK_AGAIN_AT_MOST_MS)) {
      const [taken] = await sql<{ mine: boolean }[]>`select pg_try_advisory_lock(${SPACE}, hashtext(${name})) as mine`
      if (taken?.mine) break
      if (Date.now() + pause > until) throw new Error("Another server has held the lock for too long")
      await sleep(pause)
    }
    try {
      return await work()
    } finally {
      // If this fails, the connection is gone, and the database has let go of the lock with it.
      await sql`select pg_advisory_unlock(${SPACE}, hashtext(${name}))`.catch(() => {})
    }
  }

  return {
    /** Does this while nobody else does anything under the same name. */
    hold<T>(name: string, work: () => T | PromiseLike<T>): Promise<T> {
      // One at a time on this server too. To the database all of them are the same connection, and it would let every
      // one of them in at once. And so only one of them asks it, however many are waiting.
      const mine = (lines.get(name) ?? Promise.resolve()).then(() => across(name, work))
      const over = mine.then(
        () => {},
        () => {},
      )
      lines.set(name, over)
      void over.then(() => lines.get(name) === over && lines.delete(name))
      return mine
    },
    close: (): Promise<void> => sql.end({ timeout: 5 }),
  }
}

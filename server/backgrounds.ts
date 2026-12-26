import type { Background, BackgroundsResponse } from "../shared/background.ts"
import type { Sql } from "./db.ts"
import { type Encoding, encode } from "./encode.ts"
import { position } from "./sync.ts"

/**
 * All of it together is a few megabytes, the same for everybody, and only an update of the site changes it. So it is
 * made once and kept this long. A browser that gets one from before catches up with it the next time.
 */
const KEEP_MS = 10 * 60_000
/** Half a second of work, for something that everybody gets once. */
const EFFORT = 9

/** What a browser has already. */
interface Known {
  epoch: string | null
  since: number
}

export function createBackgrounds(sql: Sql, now: () => number = Date.now) {
  const kept = new Map<Encoding, { at: number; body: Promise<Uint8Array<ArrayBuffer>> }>()

  function everything(encoding: Encoding): Promise<Uint8Array<ArrayBuffer>> {
    const known = kept.get(encoding)
    if (known && now() - known.at < KEEP_MS) return known.body
    const body = readChanged(sql, { epoch: null, since: 0 }).then((all) =>
      encode(JSON.stringify(all), encoding, EFFORT),
    )
    const entry = { at: now(), body }
    kept.set(encoding, entry)
    body.catch(() => {
      if (kept.get(encoding) === entry) kept.delete(encoding)
    })
    return body
  }

  return {
    everything,
    /** What is new since then, or null if they need everything. */
    async since(known: Known): Promise<BackgroundsResponse | null> {
      if (known.since === 0) return null
      const changed = await readChanged(sql, known)
      return changed.reset ? null : changed
    },
    async one(id: string): Promise<Background | null> {
      const [row] = await sql<{ body: Background | null }[]>`
        select b.body from backgrounds b join questions q on q.id = b.question_id and q.status = 'live'
        where b.question_id = ${id}`
      return row?.body ?? null
    },
  }
}

/** Without the rows if they need all of them, unless that is what was asked for. */
function readChanged(sql: Sql, known: Known): Promise<BackgroundsResponse> {
  return sql.begin("isolation level repeatable read read only", async (tx) => {
    const { epoch, horizon } = await position(tx)
    const reset = known.epoch !== epoch || known.since > horizon
    const wanted = known.since === 0 || !reset
    // One that belongs to a question that has only now become visible is new as well, however old it is.
    const rows = wanted
      ? await tx<{ id: string; body: Background | null }[]>`
          select b.question_id as id, b.body from backgrounds b join questions q on q.id = b.question_id
          where q.status = 'live' and (b.changed_xid >= ${String(known.since)}::xid8
                                       or q.changed_xid >= ${String(known.since)}::xid8)
          order by b.question_id`
      : []
    return { epoch, cursor: horizon, reset, rows: rows.map(({ id, body }) => [id, body]) }
  })
}

import type { Profile } from "../shared/people.ts"
import type { Me, Person } from "../shared/protocol.ts"
import type { Bluesky } from "./bluesky.ts"
import type { Sql } from "./db.ts"

/** Whoever blocks somebody expects it to work soon, but not that we ask Bluesky with every page. */
const REMEMBER_MS = 10 * 60_000

/** For more pairs than this it is cheaper to ask again. */
const MOST_PAIRS = 100_000

export type Blocks = ReturnType<typeof createBlocks>

/** Who blocks whom, whichever of the two it is. */
export function createBlocks(bluesky: Pick<Bluesky, "blocks">, now: () => number = Date.now) {
  // The oldest come first, because every one is put in at the end.
  const known = new Map<string, { blocked: boolean; until: number }>()
  const pair = (one: string, other: string) => [one, other].sort().join(" ")
  const recall = (one: string, other: string): boolean | undefined => {
    const remembered = known.get(pair(one, other))
    return remembered && remembered.until > now() ? remembered.blocked : undefined
  }
  const ask = async (one: string, others: string[]): Promise<Set<string>> => {
    const blocked = new Set(await bluesky.blocks(one, others, { tries: 1, signal: AbortSignal.timeout(5_000) }))
    for (const other of others) {
      known.delete(pair(one, other))
      known.set(pair(one, other), { blocked: blocked.has(other), until: now() + REMEMBER_MS })
    }
    for (const [key, { until }] of known) {
      if (until > now() && known.size <= MOST_PAIRS) break
      known.delete(key)
    }
    return blocked
  }
  return {
    /** Whether one of two people blocks the other. It is an error if Bluesky does not say. */
    async between(one: string, other: string): Promise<boolean> {
      return recall(one, other) ?? (await ask(one, [other])).has(other)
    },
    /** Those of the others with whom somebody has nothing to do, and those of whom Bluesky does not say. */
    async among(one: string, others: string[]): Promise<{ blocked: Set<string>; unknown: Set<string> }> {
      const blocked = new Set(others.filter((other) => recall(one, other)))
      const open = others.filter((other) => recall(one, other) === undefined)
      if (open.length === 0) return { blocked, unknown: new Set() }
      try {
        return { blocked: new Set([...blocked, ...(await ask(one, open))]), unknown: new Set() }
      } catch {
        return { blocked, unknown: new Set(open) }
      }
    },
  }
}

/** Whether somebody could have this DID. Neither Bluesky nor the database has to hear of anything else. */
export const isDid = (text: string): boolean => /^did:[a-z]+:[\w.:%-]{1,2000}$/.test(text)

/** Somebody who is here, and what they said. Null if they are not, or if they are gone from Bluesky. */
export async function readProfile(sql: Sql, me: Me, did: string): Promise<Profile | null> {
  const [row] = await sql<(Person & { id: string; following: boolean; follower: boolean })[]>`
    select id::text, did, coalesce(handle, did) as handle, name, avatar,
           exists (select from follows where follower = ${me.id}::bigint and subject = did) as following,
           exists (select from follows where follower = users.id and subject = ${me.did}) as follower
    from users where did = ${did} and (gone_at is null or id = ${me.id}::bigint)`
  if (!row) return null
  const { id, following, follower, ...person } = row
  // In the order of the questions, because any other would say what they answered first. That somebody
  // passed stays between them and the totals: it is how they can take an answer back.
  const answers = await sql<{ questionId: string; choice: 1 | -1 }[]>`
    select v.question_id as "questionId", v.choice
    from votes v join questions q on q.id = v.question_id and q.status = 'live'
    where v.user_id = ${id}::bigint and v.choice <> 0 order by v.question_id`
  return { person, following, follower, answers: answers.map(({ questionId, choice }) => [questionId, choice]) }
}

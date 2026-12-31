import type { Sql } from "../server/db.ts"
import { find, mergedInto } from "../server/push.ts"
import { checkBody, tidyBody } from "../shared/ask.ts"
import type { AskResult, Question } from "../shared/protocol.ts"

// Reproduce the old server for sync and review tests that start with private submissions.
const ASKS_PER_DAY = 20

interface AskOptions {
  /** Hold the question back until somebody approves it. */
  review: boolean
  /** Asked once for each question that would be added. */
  allow: () => boolean
}

export async function addQuestions(
  sql: Sql,
  userId: string,
  questions: Question[],
  options: AskOptions,
): Promise<AskResult[]> {
  const results: AskResult[] = []
  for (const question of questions) results.push(await addQuestion(sql, userId, question, options))
  return results
}

async function addQuestion(
  sql: Sql,
  userId: string,
  { id, topicId, body: typed }: Question,
  { review, allow }: AskOptions,
): Promise<AskResult> {
  const body = tidyBody(typed)
  const problem = checkBody(body)
  if (problem) return { id, status: "rejected", problem }

  // They may have sent it before, without ever getting the reply.
  const before = await find(sql, userId, id)
  if (before) return before
  // Another tab can send this very question at any moment. Then there is nothing wrong with it.
  const refuse = async (why: Pick<AskResult, "problem" | "into">): Promise<AskResult> =>
    (await find(sql, userId, id)) ?? { id, status: "rejected", ...why }

  const [check] = await sql<{ topic: boolean; into: string | null; removed: boolean; asked: number }[]>`
    select exists (select from topics where id = ${topicId} and not hidden) as topic,
           ${sameWords(sql, userId, body)} as "into",
           exists (select from questions where status = 'hidden' and fingerprint = fingerprint(${body})) as removed,
           -- What has been approved since then is not held against them.
           (select count(*)::int from questions
            where author_id = ${userId}::bigint and created_at > now() - interval '1 day'
              and (status <> 'live' or not ${review}::boolean)) as asked`
  if (!check!.topic) return refuse({ problem: "topic" })
  if (check!.into) return refuse({ problem: "duplicate", into: check!.into })
  // What the owner has taken down does not come back because somebody asks it again.
  if (check!.removed) return refuse({})
  if (check!.asked >= ASKS_PER_DAY || !allow()) return refuse({ problem: "limit" })

  const status = review ? "review" : "live"
  const added = await sql`
    insert into questions (id, topic_id, body, author_id, status)
    values (${id}, ${topicId}, ${body}, ${userId}::bigint, ${status})
    on conflict do nothing
    returning id`
  if (added.length > 0) return { id, status }
  // Two people can ask the same thing in the same instant.
  const [same] = await sql<{ into: string | null }[]>`select ${sameWords(sql, userId, body)} as "into"`
  return refuse({ problem: "duplicate", ...(same!.into && { into: same!.into }) })
}

/**
 * The question that has these words already, or had them until it was joined with another one, which it
 * is then. If the only one is still waiting and belongs to somebody else, they had better not hear of it.
 */
const sameWords = (sql: Sql, userId: string, body: string) => sql`(
  select coalesce(target.id, q.id) from questions q ${mergedInto(sql)}
  where q.fingerprint = fingerprint(${body})
    and (q.status = 'live' or target.id is not null or q.status = 'review' and q.author_id = ${userId}::bigint)
  order by q.status = 'live' desc, target.id limit 1)`

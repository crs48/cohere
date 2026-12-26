import type { Sql } from "./db.ts"

/** Delete people, every answer they gave and every comment, for good. Questions they asked stay, with no author. */
export async function forget(sql: Sql, userIds: string[]): Promise<void> {
  await sql.begin(async (tx) => {
    // Take the locks in the order everybody else does, so that nobody waits in a circle.
    await tx`lock table votes in row exclusive mode`
    // Whatever another tab is just sending comes either before this or after it.
    await tx`select from users where id = any(${userIds}::bigint[]) order by id for update`
    await tx`
      select from question_stats
      where question_id in (
        select question_id from votes where user_id = any(${userIds}::bigint[])
        union select question_id from comments where author_id = any(${userIds}::bigint[])
        union select question_id from comments
          where id in (select comment_id from reports where user_id = any(${userIds}::bigint[])))
      order by question_id for update`
    // The database makes a note of it, so that a page that has yet to hear of it does the same.
    await tx`delete from users where id = any(${userIds}::bigint[])`
  })
}

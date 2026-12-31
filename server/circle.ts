import {
  type CircleAnswer,
  type CircleAnswers,
  type CircleResponse,
  type CircleRow,
  ENOUGH,
  type Group,
  type Neighbor,
  type Order,
  type PeopleResponse,
} from "../shared/people.ts"
import type { Me } from "../shared/protocol.ts"
import type { Sql, Transaction } from "./db.ts"
import { rateLimit } from "./ratelimit.ts"
import { position } from "./sync.ts"

const MOST_PEOPLE = 1_000
/** Two requests to Bluesky can check a whole page for blocks. */
const PAGE_SIZE = 60
/** One check with Bluesky covers the pictures on a question. */
const ANSWERS_AT_ONCE = 24

type Somebody = Pick<Me, "did" | "id">

/** Everybody here whom somebody follows on Bluesky, or who follows them. */
const circleOf = (sql: Sql | Transaction, me: Somebody) => sql`
  circle as materialized (
    select id, bool_or(following) as following, bool_or(follower) as follower
    from (
      select u.id, true as following, false as follower
      from follows f join users u on u.did = f.subject where f.follower = ${me.id}::bigint
      union all
      select f.follower, false, true from follows f where f.subject = ${me.did}
    ) as either join users u using (id)
    where u.gone_at is null and u.id <> ${me.id}::bigint
    group by id
  )`

/** What the people around somebody say: everything, or what is new since the last time. */
export async function readCircle(sql: Sql, me: Somebody, request: { epoch: string | null; since: number }) {
  return sql.begin("isolation level repeatable read read only", async (tx): Promise<CircleResponse> => {
    // After a few times, Postgres would use one plan for every "since". For large circles that takes six times as long.
    await tx`set local plan_cache_mode = force_custom_plan`
    const [{ epoch: database, horizon }, [circle]] = await Promise.all([
      position(tx),
      tx<(Pick<CircleResponse, "ready" | "following" | "followers"> & { who: string })[]>`
        with ${circleOf(tx, me)}
        select (select follows_at is not null from users where id = ${me.id}::bigint) as ready,
               count(*) filter (where following)::int as following, count(*) filter (where follower)::int as followers,
               md5(coalesce(string_agg(concat(id, following, follower), ' ' order by id), '')) as who
        from circle`,
    ])
    const { who, ...size } = circle!
    // What is new says nothing about somebody who has come or gone since, and may have answered long ago.
    const epoch = `${database} ${who}`
    const reset = request.epoch !== epoch || request.since <= 0 || request.since > horizon
    const from = String(request.since)
    // A question that waited until now has answers from before, those of whoever asked it.
    const news = tx`
      and v.question_id in (
        select question_id from votes join circle on circle.id = user_id
        where changed_xid >= ${from}::xid8 and choice <> 0
        union all
        select id from questions where changed_xid >= ${from}::xid8)`
    const rows = await tx`
      with ${circleOf(tx, me)}
      select v.question_id,
             count(*) filter (where c.following and v.choice = 1)::int,
             count(*) filter (where c.following and v.choice = -1)::int,
             count(*) filter (where c.follower and v.choice = 1)::int,
             count(*) filter (where c.follower and v.choice = -1)::int
      from circle c
      join votes v on v.user_id = c.id and v.choice <> 0
      join questions q on q.id = v.question_id and q.status = 'live'
      where true ${reset ? tx`` : news}
      group by v.question_id`.values()
    return { epoch, cursor: horizon, reset, ...size, rows: rows as unknown as CircleRow[] }
  })
}

/** Give each side of each group room on the first page, even when most people took the same side. */
export async function readCircleAnswers(sql: Sql, me: Somebody, id: string, offset: number): Promise<CircleAnswers> {
  const rows = await sql<CircleAnswer[]>`
    with ${circleOf(sql, me)}
    select u.did, coalesce(u.handle, u.did) as handle, u.name, u.avatar, c.following, c.follower, v.choice
    from circle c
    join users u on u.id = c.id and u.did is not null
    join votes v on v.user_id = c.id and v.choice <> 0
    join questions q on q.id = v.question_id and q.status = 'live'
    join votes mine on mine.question_id = q.id and mine.user_id = ${me.id}::bigint and mine.choice is not null
    where q.id = ${id}
    order by row_number() over (partition by c.following, c.follower, v.choice order by u.did), u.did
    limit ${ANSWERS_AT_ONCE + 1} offset ${offset}`
  return {
    people: rows.slice(0, ANSWERS_AT_ONCE),
    next: rows.length > ANSWERS_AT_ONCE ? offset + ANSWERS_AT_ONCE : null,
  }
}

/** Enough for everybody who looks at the people around them within an hour or two. */
const MOST_READERS = 500

interface Page {
  who: Group
  order: Order
  offset: number
}

/**
 * Somebody could change one answer and look again to find out who agrees with it, then go on to the next question.
 * Limit how often their side of the comparison changes, across pages, orders and groups. Keeping just their side
 * lets the list grow without keeping a copy of every pair, and lets other people take back an answer at any time.
 */
export function createPeople(sql: Sql, now?: () => number) {
  const looks = rateLimit({ burst: 20, perSecond: 4 / 3600 }, now)
  const known = new Map<string, string>()

  async function comparisons(me: Somebody, offset: number): Promise<string> {
    const before = known.get(me.id)
    if (offset > 0 && before) return before
    const [row] = await sql<{ choices: string }[]>`
      select coalesce(json_object_agg(question_id, choice order by question_id), '{}')::text as choices
      from votes where user_id = ${me.id}::bigint and choice <> 0`
    const choices = row!.choices
    // Changing the order of the list costs nothing as long as the answers are the same.
    if (before === choices || (!looks.take(me.id) && before)) return before
    known.delete(me.id)
    known.set(me.id, choices)
    if (known.size > MOST_READERS) known.delete(known.keys().next().value!)
    return choices
  }

  return async (me: Somebody, page?: Page): Promise<PeopleResponse> => {
    // The command menu asks for the network in one go. Only the directory looks beyond it.
    const { who = "network", order, offset = 0 } = page ?? {}
    const limit = page ? PAGE_SIZE : MOST_PEOPLE
    const mine = await comparisons(me, offset)
    const group = {
      everyone: sql`true`,
      network: sql`c.id is not null`,
      mutuals: sql`c.following and c.follower`,
      following: sql`c.following`,
      followers: sql`c.follower`,
    }
    // The same rounded percentage as in src/lib/match.ts. Insufficient overlap must not break a tie either.
    const score = sql`round(100.0 * (same + 2) / ("both" + 4))`
    const sort = {
      alike: sql`${score} desc nulls last, "both" desc nulls last`,
      different: sql`${score} asc nulls last, "both" desc nulls last`,
      answers: sql`answers desc`,
      newest: sql`created_at desc`,
    }
    const by = order ? sort[order] : sql`"both" desc nulls last`
    const [[row], rows] = await Promise.all([
      sql<{ ready: boolean }[]>`select follows_at is not null as ready from users where id = ${me.id}::bigint`,
      sql<Neighbor[]>`
        with ${circleOf(sql, me)}, people as (
          select u.id, u.did, coalesce(u.handle, u.did) as handle, u.name, u.avatar, u.created_at,
                 coalesce(c.following, false) as following, coalesce(c.follower, false) as follower
          from users u left join circle c using (id)
          where u.did is not null and u.gone_at is null and u.id <> ${me.id}::bigint and ${group[who]}
        ), mine as (
          select key as question_id, value::smallint as choice from json_each_text(${mine}::text::json)
        ), totals as materialized (
          select v.user_id as id, count(*)::int as answers,
                 case when count(m.choice) >= ${ENOUGH} then count(m.choice)::int end as "both",
                 case when count(m.choice) >= ${ENOUGH} then count(*) filter (where m.choice = v.choice)::int end as same
          from votes v join people p on p.id = v.user_id
          join questions q on q.id = v.question_id and q.status = 'live'
          left join mine m on m.question_id = v.question_id
          where v.choice <> 0 group by v.user_id
        )
        select did, handle, name, avatar, following, follower, coalesce(answers, 0) as answers,
               coalesce("both", 0) as "both", coalesce(same, 0) as same
        from people left join totals using (id)
        order by ${by}, lower(coalesce(nullif(trim(name), ''), handle)), handle, did
        limit ${limit + 1} offset ${offset}`,
    ])
    const next = page && rows.length > limit ? offset + limit : null
    return { ready: row?.ready ?? false, people: rows.slice(0, limit), next }
  }
}

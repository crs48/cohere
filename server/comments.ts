import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import {
  type Comment,
  type CommentReply,
  type CommentRequest,
  type CommentsResponse,
  checkComment,
  ENOUGH_REPORTS,
  tidyComment,
} from "../shared/comments.ts"
import type { Me } from "../shared/protocol.ts"
import type { CommentSettled, CommentVerdict, Reported } from "../shared/review.ts"
import type { Sql, Transaction } from "./db.ts"
import type { Blocks } from "./profiles.ts"
import { rateLimit } from "./ratelimit.ts"

const AT_ONCE = 50

const isQuestion = (id: string) => /^[A-Za-z0-9_-]{4,64}$/.test(id)
export const isComment = (id: string) => /^[A-Za-z0-9]{12,32}$/.test(id)
const request = z.object({ id: z.string().refine(isComment), body: z.string().max(5_000) })

export interface CommentOptions {
  sql: Sql
  blocks: Blocks
  /** Answers only whoever is signed in. */
  forMe: (reply: (c: Context, me: Me) => Promise<Response>) => (c: Context) => Promise<Response>
  slowDown: (c: Context, seconds?: number) => Response
}

export function createComments({ sql, blocks, forMe, slowDown }: CommentOptions): Hono {
  const api = new Hono()
  // For each person. It is enough for a lively evening, and not for filling the site.
  const writing = rateLimit({ burst: 10, perSecond: 30 / 3600 })
  const reporting = rateLimit({ burst: 20, perSecond: 20 / 3600 })
  const invalid = (c: Context) => c.json({ error: "invalid" }, 400)

  api.get(
    "/:question",
    forMe(async (c, me) => {
      const question = c.req.param("question") ?? ""
      const before = c.req.query("before")
      if (!isQuestion(question) || (before !== undefined && !/^\d{1,12}(\.\d{1,6})?$/.test(before))) return invalid(c)
      const { rows, next } = await read(sql, me, question, before ?? null)
      const others = [...new Set(rows.map(({ by }) => by.did))].filter((did) => did !== me.did)
      const { blocked, unknown } = await blocks.among(me.did, others)
      return c.json({
        comments: rows.filter(({ by }) => !blocked.has(by.did) && !unknown.has(by.did)),
        next,
        incomplete: unknown.size > 0,
      } satisfies CommentsResponse)
    }),
  )

  api.post(
    "/:question",
    bodyLimit({ maxSize: 32 * 1024 }),
    forMe(async (c, me) => {
      if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
      const question = c.req.param("question") ?? ""
      const parsed = request.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success || !isQuestion(question)) return invalid(c)
      const allow = () => writing.take(me.did)
      return c.json((await add(sql, me, question, parsed.data, allow)) satisfies CommentReply)
    }),
  )

  api.delete(
    "/:id",
    forMe(async (c, me) => {
      const id = c.req.param("id") ?? ""
      if (!isComment(id)) return invalid(c)
      // Whether there is one or not, it is gone afterwards.
      await sql.begin(async (tx) => {
        const comment = await hold(tx, id, me)
        if (comment?.authorId === me.id) await tx`delete from comments where id = ${id}`
      })
      return c.json({ ok: true })
    }),
  )

  api.post(
    "/:id/report",
    forMe(async (c, me) => {
      const id = c.req.param("id") ?? ""
      if (!isComment(id)) return invalid(c)
      if (!reporting.take(me.did)) return slowDown(c, 180)
      await sql.begin(async (tx) => {
        const comment = await hold(tx, id, me)
        if (!comment || comment.status === "hidden" || comment.authorId === me.id) return
        await tx`insert into reports (comment_id, user_id) values (${id}, ${me.id}::bigint) on conflict do nothing`
        await tx`
          update comments set status = 'held' where id = ${id} and status = 'live' and not kept
            and (select count(*) from reports where comment_id = ${id}) >= ${ENOUGH_REPORTS}`
      })
      return c.json({ ok: true })
    }),
  )

  return api
}

interface CommentRecord {
  authorId: string
  status: "live" | "held" | "hidden"
  kept: boolean
}

/**
 * Keeps everybody else from changing a comment for a moment. Whoever does that takes the same locks in the same order,
 * so that nobody waits in a circle: first themselves, like somebody who deletes everything (see forget.ts), then the
 * tallies of its question, because it is counted there, and only then the comment.
 */
async function hold(tx: Transaction, id: string, me: Me | null): Promise<CommentRecord | null> {
  if (me && (await tx`select from users where id = ${me.id}::bigint for key share`).length === 0) return null
  await tx`
    select from question_stats where question_id = (select question_id from comments where id = ${id}) for update`
  const [comment] = await tx<CommentRecord[]>`
    select author_id::text as "authorId", status, kept from comments where id = ${id} for update`
  return comment ?? null
}

interface CommentRow extends Omit<Comment, "reported" | "held"> {
  reported: boolean
  held: boolean
  time: string
}
const asComment = ({ reported, held, time: _, ...comment }: CommentRow): Comment => ({
  ...comment,
  ...(reported && { reported }),
  ...(held && { held }),
})

/** What a comment `c` by `u` looks like to somebody. */
const columns = (sql: Sql, me: Me) => sql`
  c.id, c.body, floor(extract(epoch from c.created_at) * 1000)::float8 as at,
  json_build_object('did', u.did, 'handle', coalesce(u.handle, u.did), 'name', u.name, 'avatar', u.avatar) as by,
  exists (select from reports r where r.comment_id = c.id and r.user_id = ${me.id}::bigint) as reported,
  c.status = 'held' as held, extract(epoch from c.created_at)::text as time`

async function read(
  sql: Sql,
  me: Me,
  question: string,
  before: string | null,
): Promise<{ rows: Comment[]; next: string | null }> {
  const rows = await sql<CommentRow[]>`
    select ${columns(sql, me)}
    from comments c
      join users u on u.id = c.author_id
      join questions q on q.id = c.question_id and q.status = 'live'
    where c.question_id = ${question}
      and (c.status = 'live' and u.gone_at is null or c.status <> 'hidden' and c.author_id = ${me.id}::bigint)
      -- Two can have been written in the same instant. So it begins with the last one of before, and not after it.
      and (${before}::numeric is null or extract(epoch from c.created_at) <= ${before}::numeric)
    order by c.created_at desc, c.id limit ${AT_ONCE + 1}`
  const next = rows.length > AT_ONCE ? rows[AT_ONCE]!.time : null
  return { rows: rows.slice(0, AT_ONCE).map(asComment), next }
}

async function add(
  sql: Sql,
  me: Me,
  question: string,
  { id, body: typed }: CommentRequest,
  allow: () => boolean,
): Promise<CommentReply> {
  const body = tidyComment(typed)
  const problem = checkComment(body)
  if (problem) return { problem }

  // They may have sent it before, without ever getting the reply.
  const before = await find(sql, me, id)
  if (before) return { comment: before }
  if (!allow()) return { problem: "limit" }
  await sql`
    -- Whoever is deleting everything in another tab either waits for this, or there is nobody here any more.
    with me as materialized (select id from users where id = ${me.id}::bigint for key share)
    insert into comments (id, question_id, author_id, body)
    select ${id}, q.id, me.id, ${body} from me cross join questions q
    where q.id = ${question} and q.status = 'live'
    on conflict do nothing`
  const comment = await find(sql, me, id)
  // The question has been taken down in the meantime.
  return comment ? { comment } : { problem: "gone" }
}

async function find(sql: Sql, me: Me, id: string): Promise<Comment | null> {
  const [row] = await sql<CommentRow[]>`
    select ${columns(sql, me)} from comments c join users u on u.id = c.author_id
    where c.id = ${id} and c.author_id = ${me.id}::bigint and c.status <> 'hidden'`
  return row ? asComment(row) : null
}

/** What somebody has reported, and no owner has looked at yet. What nobody sees until then comes first. */
export async function readReported(sql: Sql, atOnce: number): Promise<Reported[]> {
  return sql<Reported[]>`
    select c.id, c.question_id as "questionId", c.body,
           floor(extract(epoch from c.created_at) * 1000)::float8 as at,
           json_build_object('did', u.did, 'handle', coalesce(u.handle, u.did), 'name', u.name, 'avatar', u.avatar) as by,
           r.reports, c.status = 'held' as held
    from comments c join users u on u.id = c.author_id and u.gone_at is null
      join (select comment_id, count(*)::int as reports from reports group by comment_id) r on r.comment_id = c.id
    where c.status <> 'hidden' and not c.kept
    order by c.status = 'held' desc, r.reports desc, c.created_at, c.id limit ${atOnce}`
}

/** Do what an owner has decided. Safe to repeat. */
export async function settleComment(sql: Sql, id: string, { action }: CommentVerdict): Promise<CommentSettled> {
  return sql.begin(async (tx) => {
    const comment = await hold(tx, id, null)
    if (!comment) return { done: "gone", already: true }
    if (action === "keep") {
      const already = comment.kept && comment.status === "live"
      if (!already) await tx`update comments set status = 'live', kept = true where id = ${id}`
      return { done: "kept", already }
    }
    const already = comment.status === "hidden"
    if (!already) await tx`update comments set status = 'hidden', kept = false where id = ${id}`
    return { done: "removed", already }
  })
}

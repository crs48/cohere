import { createHash, timingSafeEqual } from "node:crypto"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { checkBody, tidyBody } from "../shared/ask.ts"
import { type Me, type Person, PRIORITIES, type Question } from "../shared/protocol.ts"
import { type PostSettled, type Queue, REVIEW_HEADER, type Settled, type Verdict } from "../shared/review.ts"
import { postAddress, readReported, settlePost } from "./conversation.ts"
import type { Sql, Transaction } from "./db.ts"
import { reviewProposals } from "./integrate.ts"
import type { Blocks } from "./profiles.ts"
import { countOpenProposals, readTarget } from "./proposals.ts"
import { type AskedRecord, mergedInto } from "./push.ts"
import { rateLimit } from "./ratelimit.ts"
import { hostsOf } from "./record.ts"
import { askedBy } from "./sync.ts"
import type { Talk } from "./talk.ts"

/** Plenty for one sitting. The rest moves up as these are dealt with. */
const AT_ONCE = 200
const POSTS_AT_ONCE = 50

const id = z.string().regex(/^[A-Za-z0-9_-]{4,64}$/)
const priority = z.enum(PRIORITIES)
const priorityChange = z.object({ from: priority, priority })
const verdict = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("publish"),
    body: z.string().max(1000),
    topicId: z.string().regex(/^[\w-]{1,40}$/),
    priority: priority.optional(),
  }),
  z.object({ action: z.literal("merge"), into: id }),
  z.object({ action: z.literal("decline") }),
])
const postVerdict = z.discriminatedUnion("action", [
  z.object({ uri: postAddress, action: z.enum(["keep", "remove", "keep out"]) }),
  z.object({ uri: postAddress, action: z.literal("decline"), cid: z.string().min(1).max(256) }),
])

export interface ReviewOptions {
  proposalDid?: string
  announce?: boolean
  blocks: Blocks
  sql: Sql
  check: (c: Context) => Promise<Me | null | Response>
  canReview?: (me: Me | null) => boolean
  /** Only for sites without named reviewers. */
  key: string | null
  caller: (c: Context) => string
  talk: Pick<Talk, "look" | "settle">
  origin: () => string
  /** Other names that lead to the site. */
  others?: readonly string[]
}

/** What the owners' page asks for. See shared/review.ts. */
export function createReview(options: ReviewOptions): Hono {
  const { sql, key, caller, talk, origin, others } = options
  const api = new Hono()
  const tries = rateLimit({ burst: 10, perSecond: 10 / 3600 })

  api.use(async (c, next) => {
    // A key saved on a shared device must never let another account in.
    if (options.canReview) {
      const me = await options.check(c)
      if (me instanceof Response) return me
      if (!options.canReview(me)) return c.json({ error: "reviewers only" }, 403)
      return next()
    }
    if (key === null) return c.json({ error: "not set up" }, 404)
    // Paid for before anybody hears whether the key was right. Whoever has the right one gets it back.
    if (!tries.take(caller(c))) {
      c.header("Retry-After", "360")
      return c.json({ error: "too many tries" }, 429)
    }
    if (!isSame(decode(c.req.header(REVIEW_HEADER)), key)) return c.json({ error: "wrong key" }, 403)
    tries.charge(caller(c), -1)
    return next()
  })

  api.get("/", async (c) => {
    const reading = { sql, talk, host: hostsOf(origin(), others) }
    const [queue, reported, openProposals] = await Promise.all([
      readQueue(sql),
      readReported(reading, POSTS_AT_ONCE),
      options.proposalDid ? countOpenProposals(sql) : null,
    ])
    return c.json({ ...queue, reported, ...(openProposals !== null && { openProposals }) } satisfies Queue)
  })

  if (options.proposalDid) api.route("/proposals", reviewProposals(options))

  // This one first, because the other would take "posts" for the name of a question.
  api.post("/posts", bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
    const what = postVerdict.safeParse(await c.req.json().catch(() => null))
    if (!what.success) return c.json({ error: "invalid" }, 400)
    if (what.data.action === "decline") {
      const { uri, cid } = what.data
      const current = await readTarget({ ...options, review: true }, null, uri)
      if (current?.root.uri !== uri || current.cid !== cid)
        return c.json({ done: "gone", already: true } satisfies PostSettled)
    }
    return c.json((await settlePost(sql, what.data)) satisfies PostSettled)
  })

  api.post("/:id", bodyLimit({ maxSize: 4 * 1024 }), async (c) => {
    if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
    const which = id.safeParse(c.req.param("id"))
    const what = verdict.safeParse(await c.req.json().catch(() => null))
    if (!which.success || !what.success) return c.json({ error: "invalid" }, 400)
    return c.json(await settle(sql, which.data, what.data))
  })

  api.post("/:id/priority", bodyLimit({ maxSize: 1024 }), async (c) => {
    if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
    const which = id.safeParse(c.req.param("id"))
    const change = priorityChange.safeParse(await c.req.json().catch(() => null))
    if (!which.success || !change.success) return c.json({ error: "invalid" }, 400)

    // An older tab must not overwrite another reviewer's choice.
    const { from, priority } = change.data
    const [saved] = await sql`
      update questions set priority = ${priority}
      where id = ${which.data} and status = 'live' and priority = ${from}
      returning id`
    return c.json({ saved: !!saved })
  })

  return api
}

/** Hashes are all of the same length, and how long it takes to compare them says nothing about the key. */
const isSame = (a: string, b: string): boolean => timingSafeEqual(hash(a), hash(b))
const hash = (text: string) => createHash("sha256").update(text).digest()

function decode(header = ""): string {
  try {
    return decodeURIComponent(header)
  } catch {
    return header
  }
}

async function readQueue(sql: Sql): Promise<Omit<Queue, "reported">> {
  const rows = await sql<(Omit<Question, "by"> & { by: Person | null; total: number })[]>`
    select id, topic_id as "topicId", body, spicy, floor(extract(epoch from created_at) * 1000)::float8 as "createdAt",
           ${askedBy(sql)} as by, count(*) over ()::int as total
    from questions q where status = 'review' order by created_at, id limit ${AT_ONCE}`
  return {
    waiting: rows.map(({ total: _, by, spicy, ...question }) => ({
      ...question,
      ...(by && { by }),
      ...(spicy && { spicy }),
    })),
    total: rows[0]?.total ?? 0,
  }
}

/**
 * Do what an owner has decided. Safe to repeat, and if two of them decide at once, the first one
 * has the say: whatever has been settled stays the way it is.
 */
async function settle(sql: Sql, id: string, verdict: Verdict): Promise<Settled> {
  return sql.begin(async (tx) => {
    // For a moment, nobody else changes a question or adds one with the same words, and its author
    // cannot answer it while it is being published. Reading goes on. Everybody takes these two in this
    // order, so that nobody waits in a circle.
    if (verdict.action === "publish") await tx`lock table votes in share row exclusive mode`
    await tx`lock table questions in share row exclusive mode`

    const [question] = await tx<Omit<AskedRecord, "id">[]>`
      select q.status, target.id as "into" from questions q ${mergedInto(tx)} where q.id = ${id}`
    if (!question) return { done: "gone", already: true }
    const { status, into } = question
    if (status !== "review") return { done: status === "live" ? status : into ? "merged" : "declined", already: true }

    if (verdict.action === "publish") return publish(tx, id, verdict)
    if (verdict.action === "merge") return merge(tx, id, verdict.into)
    await tx`update questions set status = 'hidden' where id = ${id}`
    return { done: "declined", already: false }
  })
}

async function publish(tx: Transaction, id: string, edited: Extract<Verdict, { action: "publish" }>): Promise<Settled> {
  const body = tidyBody(edited.body)
  const problem = checkBody(body)
  if (problem) return { problem }

  const [check] = await tx<{ topic: boolean; same: string | null }[]>`
    select exists (select from topics where id = ${edited.topicId} and not hidden) as topic,
           (select id from questions where status = 'live' and fingerprint = fingerprint(${body})) as same`
  if (!check!.topic) return { problem: "topic" }
  if (check!.same) return { problem: "duplicate", into: check!.same }

  // To everybody else it is new only now, so it goes to the top of the new ones. If the words are others now, the
  // database takes back what has been said about them (see ask_again in the migrations).
  await tx`
    update questions set status = 'live', body = ${body}, topic_id = ${edited.topicId},
      priority = ${edited.priority ?? "medium"}, created_at = now()
    where id = ${id}`
  return { done: "live", already: false }
}

async function merge(tx: Transaction, id: string, into: string): Promise<Settled> {
  const [target] = await tx`select from questions where id = ${into} and status = 'live'`
  if (!target) return { problem: "into" }

  // What its author has said about it stays with it, where nobody gets to see it. They have not said that
  // about the other one. It may have been public before, with others joined to it, and those go along.
  await tx`update questions set merged_into = ${into} where merged_into = ${id}`
  await tx`update questions set status = 'hidden', merged_into = ${into} where id = ${id}`
  return { done: "merged", already: false }
}

import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import type { Me } from "../shared/protocol.ts"
import type { PostSettled, PostVerdict, Reported } from "../shared/review.ts"
import { ENOUGH_REPORTS, type Post, type TalkResponse, type Thread } from "../shared/talk.ts"
import type { Posted } from "./bluesky.ts"
import type { Sql } from "./db.ts"
import type { Blocks } from "./profiles.ts"
import { rateLimit } from "./ratelimit.ts"
import { isPost, questionAt, wordsOn } from "./record.ts"
import type { Talk } from "./talk.ts"

/** Threads at a time. */
const AT_ONCE = 15
/** So many answers show what a thread is about. The rest is one step away, on Bluesky. */
const ANSWERS = 4
/** Some of them may not be for whoever asks. */
const SPARE = 4

const isQuestion = (id: string) => /^[A-Za-z0-9_-]{4,64}$/.test(id)
export const postAddress = z.string().refine(isPost)
const request = z.object({ uri: postAddress })

export interface ConversationOptions {
  sql: Sql
  talk: Pick<Talk, "look" | "settle">
  blocks: Blocks
  origin: () => string
  /** Who is asking, or null for a visitor. If they are no longer signed in, it is the reply to that. */
  check: (c: Context) => Promise<Me | null | Response>
  /** Answers only whoever is signed in. */
  forMe: (reply: (c: Context, me: Me) => Promise<Response>) => (c: Context) => Promise<Response>
  slowDown: (c: Context, seconds?: number) => Response
}

/** What people say about a question on Bluesky, for its page here. */
export function createConversations({ sql, origin, check, forMe, slowDown, ...asking }: ConversationOptions): Hono {
  const api = new Hono()
  const reporting = rateLimit({ burst: 20, perSecond: 20 / 3600 })
  const invalid = (c: Context) => c.json({ error: "invalid" }, 400)

  api.get("/:question", async (c) => {
    const me = await check(c)
    if (me instanceof Response) return me
    const question = c.req.param("question")
    const before = c.req.query("before") ?? null
    if (!isQuestion(question) || (before !== null && !/^\d{1,12}(\.\d{1,6})?$/.test(before))) return invalid(c)
    const reply = await read({ sql, host: new URL(origin()).host, ...asking }, question, before, me)
    return c.json(reply satisfies TalkResponse)
  })

  api.post(
    "/:question/report",
    bodyLimit({ maxSize: 4 * 1024 }),
    forMe(async (c, me) => {
      if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
      const question = c.req.param("question") ?? ""
      const parsed = request.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success || !isQuestion(question)) return invalid(c)
      if (!reporting.take(me.did)) return slowDown(c, 180)
      await report(sql, me, question, parsed.data.uri)
      return c.json({ ok: true })
    }),
  )

  return api
}

interface Reading extends Pick<ConversationOptions, "sql" | "talk" | "blocks"> {
  host: string
}
interface PostRow {
  uri: string
  author: string
  /** They are here as well. */
  here: boolean
  reported: boolean
}

async function read(
  { sql, talk, blocks, host }: Reading,
  question: string,
  before: string | null,
  me: Me | null,
): Promise<TalkResponse> {
  /** What there is to know here about a post `p`. Who else is here is nothing that visitors get to know. */
  const columns = sql`
    p.uri, p.author,
    ${me !== null}::boolean and exists (select from users u where u.did = p.author and u.gone_at is null) as here,
    exists (select from reports r where r.question_id = p.question_id and r.uri = p.uri
      and r.user_id = ${me?.id ?? null}::bigint) as reported`
  const isThere = sql`p.question_id = ${question} and p.status = 'live' and p.away_since is null`
  const tops = await sql<(PostRow & { time: string })[]>`
    select ${columns}, extract(epoch from p.posted_at)::text as time
    from posts p join questions q on q.id = p.question_id and q.status = 'live'
    where ${isThere} and p.root is null
      -- Two can have been written in the same instant. So it begins with the last one of before, and not after it.
      and (${before}::numeric is null or extract(epoch from p.posted_at) <= ${before}::numeric)
    order by p.posted_at desc, p.uri limit ${AT_ONCE + 1}`
  const next = tops.length > AT_ONCE ? tops.pop()!.time : null
  const answers = await sql<(PostRow & { root: string; total: number })[]>`
    select * from (
      select ${columns}, p.root, count(*) over (partition by p.root)::int as total,
             row_number() over (partition by p.root order by p.posted_at, p.uri)::int as place
      from posts p where ${isThere} and p.root = any(${tops.map(({ uri }) => uri)}::text[])
    ) each where place <= ${ANSWERS + SPARE} order by root, place`

  const all = [...tops, ...answers]
  const uris = all.map(({ uri }) => uri)
  const seen = await talk.look(uris)
  // What Bluesky does not show any more is no longer counted either.
  const away = uris.filter((uri) => !seen.posts.has(uri))
  if (away.length > 0) void talk.settle(away, seen).catch(() => {})

  // Nobody gets to see anything by somebody whom they block, or who blocks them. And if one of them has written below
  // a post of the other, that is not to be seen there by anybody, just as on Bluesky.
  const among = async (did: string, others: PostRow[]) =>
    blocks.among(
      did,
      [...new Set(others.map(({ author }) => author))].filter((other) => other !== did),
    )
  const [mine, ...theirs] = await Promise.all([
    me && among(me.did, all),
    ...tops.map(async ({ uri, author }) => {
      const below = answers.filter(({ root }) => root === uri)
      return [uri, below.length > 0 ? await among(author, below) : null] as const
    }),
  ])
  const below = new Map(theirs)
  let [incomplete, forMembers] = [seen.unknown.size > 0, false]
  const isFor = ({ uri, author }: PostRow, around: Awaited<ReturnType<Blocks["among"]>> | null | undefined) => {
    if (around?.unknown.has(author)) incomplete = true
    if (around?.unknown.has(author) || around?.blocked.has(author)) return false
    const post = seen.posts.get(uri)
    if (post && !me && post.by.private) forMembers = true
    return post !== undefined && (me !== null || !post.by.private)
  }
  const toPost = (row: PostRow) => asPost(row, seen.posts.get(row.uri)!, question, host)
  const threads = tops
    .filter((top) => isFor(top, mine))
    .map((top): Thread => {
      const { hides } = seen.posts.get(top.uri)!
      const all = answers.filter(({ root }) => root === top.uri)
      const replies = all
        .filter((row) => isFor(row, mine) && isFor(row, below.get(top.uri)) && !hides.includes(row.uri))
        .slice(0, ANSWERS)
      return { ...toPost(top), replies: replies.map(toPost), more: (all[0]?.total ?? 0) - replies.length }
    })
  return { threads, next, incomplete, forMembers }
}

function asPost({ here, reported }: Partial<PostRow>, post: Posted, question: string, host: string): Post {
  const { uri, by, at, words, lang, link, media, quotes, likes } = post
  const { did, handle, name, avatar } = by
  return {
    uri,
    by: { did, handle: handle ?? did, name, avatar },
    ...(here && { here }),
    at,
    words: wordsOn(question, words, host),
    ...(lang && { lang }),
    // Whoever is on that page already does not need the card that leads there.
    ...(link && questionAt(link.url, host) !== question && { link }),
    ...(media && { media }),
    ...(quotes && { quotes }),
    likes,
    ...(reported && { reported }),
  }
}

async function report(sql: Sql, me: Me, question: string, uri: string): Promise<void> {
  await sql.begin(async (tx) => {
    const [post] = await tx<{ status: string; author: string }[]>`
      select status, author from posts where question_id = ${question} and uri = ${uri} for update`
    if (!post || post.status === "hidden" || post.author === me.did) return
    // Whoever is deleting everything in another tab either waits for this, or there is nobody here any more.
    await tx`
      insert into reports (question_id, uri, user_id)
      select ${question}, ${uri}, id from users where id = ${me.id}::bigint for key share on conflict do nothing`
    await tx`
      update posts set status = 'held'
      where question_id = ${question} and uri = ${uri} and status = 'live' and not kept
        and (select count(*) from reports where question_id = ${question} and uri = ${uri}) >= ${ENOUGH_REPORTS}`
  })
}

// ---------------------------------------------------------------- what the owners do about it

/** What somebody has reported, and no owner has looked at yet. What nobody sees until then comes first. */
export async function readReported({ sql, talk, host }: Omit<Reading, "blocks">, atOnce: number): Promise<Reported[]> {
  // One that is about several questions is there once, since the verdict goes for all of them.
  const rows = await sql<Omit<Reported, "post">[]>`
    select p.uri, bool_or(p.status = 'held') as held, count(distinct r.user_id)::int as reports,
           (array_agg(p.question_id order by p.status = 'held' desc, p.question_id))[1] as "questionId"
    from posts p join reports r using (question_id, uri)
    where p.status <> 'hidden' and not p.kept and p.away_since is null
    group by p.uri order by held desc, reports desc, min(p.heard_at), p.uri limit ${atOnce}`
  const seen = await talk.look(rows.map(({ uri }) => uri))
  return rows
    .filter(({ uri }) => seen.posts.has(uri) || seen.unknown.has(uri))
    .map((row) => {
      const post = seen.posts.get(row.uri)
      return { ...row, post: post ? asPost({}, post, row.questionId, host) : null }
    })
}

/** Do what an owner has decided. It goes for the post, whichever question it is about. Safe to repeat. */
export async function settlePost(sql: Sql, { uri, action }: PostVerdict): Promise<PostSettled> {
  return sql.begin(async (tx) => {
    const [post] = await tx<{ author: string }[]>`select author from posts where uri = ${uri} limit 1`
    if (!post) return { done: "gone", already: true }
    const isOut = action === "keep out"
    // This one first. So whatever of theirs comes in right now is either there by now, or does not get in any more.
    const out = isOut && (await tx`insert into kept_out (did) values (${post.author}) on conflict do nothing`)
    const which = tx`(uri = ${uri} or ${isOut} and author = ${post.author})`
    const posts = await tx<{ status: string; kept: boolean }[]>`
      select status, kept from posts where ${which} order by question_id, uri for update`
    if (posts.length === 0 && !out) return { done: "gone", already: true }
    if (action === "keep") {
      const already = posts.every(({ status, kept }) => status === "live" && kept)
      if (!already) await tx`update posts set status = 'live', kept = true where ${which}`
      return { done: "kept", already }
    }
    await tx`update posts set status = 'hidden', kept = false where ${which} and status <> 'hidden'`
    if (out) return { done: "kept out", already: out.count === 0 }
    return { done: "removed", already: posts.every(({ status }) => status === "hidden") }
  })
}

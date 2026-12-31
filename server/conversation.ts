import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import type { Me } from "../shared/protocol.ts"
import type { DeclineProposal, PostSettled, PostVerdict, Reported } from "../shared/review.ts"
import {
  ENOUGH_REPORTS,
  MOST_ANSWERS,
  type Post,
  type TalkResponse,
  type Thread,
  type ThreadResponse,
  type WriteReply,
} from "../shared/talk.ts"
import type { Posted } from "./bluesky.ts"
import type { Sql } from "./db.ts"
import type { Blocks } from "./profiles.ts"
import { rateLimit } from "./ratelimit.ts"
import { type Hosts, hostsOf, isPost, questionAt, wordsOn } from "./record.ts"
import type { Talk } from "./talk.ts"
import type { Writer } from "./write.ts"

/** Threads at a time. */
const AT_ONCE = 15
/** So many answers show what a thread is about. The rest comes with the whole thread: see `readThread`. */
const ANSWERS = 4
/** Some of them may not be for whoever asks. */
const SPARE = 4
/** The same for a whole thread, where there are fifty times as many. */
const SPARE_IN_ALL = 20
/**
 * If more answers of a whole thread than that are not for whoever asks, the next ones are read as well: so many times
 * in all. Each time asks Bluesky about every one of them, so there is an end to it. Whoever cannot see hundreds of the
 * oldest answers gets fewer than there would be room for.
 */
const MOST_PAGES = 5

const isQuestion = (id: string) => /^[A-Za-z0-9_-]{4,64}$/.test(id)

/** Where the older ones begin: when that one was written, and which one it is. Many can be from the same instant. */
interface Place {
  time: string
  uri: string
}
const write = ({ time, uri }: Place): string => `${time},${uri}`
function toPlace(written: string): Place | null {
  const [, time, uri] = written.match(/^(\d{1,12}(?:\.\d{1,6})?),(.+)$/) ?? []
  return time !== undefined && uri !== undefined && isPost(uri) ? { time, uri } : null
}

export const postAddress = z.string().refine(isPost)
const request = z.object({ uri: postAddress })
/** Longer than any text that fits, so that whoever writes too much hears that, and not that nothing was understood. */
const draft = z.object({
  key: z.string().regex(/^[A-Za-z0-9_-]{16,64}$/),
  text: z.string().max(10_000),
  parent: postAddress.optional(),
  lang: z.string().max(40).optional(),
})

export interface ConversationOptions {
  sql: Sql
  talk: Pick<Talk, "look" | "settle">
  blocks: Blocks
  origin: () => string
  /** Other names that lead to the site. */
  others?: readonly string[]
  /** Who is asking, or null for a visitor. If they are no longer signed in, it is the reply to that. */
  check: (c: Context) => Promise<Me | null | Response>
  /** Answers only whoever is signed in. */
  forMe: (reply: (c: Context, me: Me) => Promise<Response>) => (c: Context) => Promise<Response>
  slowDown: (c: Context, seconds?: number) => Response
  /** Writes posts on Bluesky for whoever asks like this. Nothing where nobody can: see posting.ts. */
  writer?: (c: Context) => Pick<Writer, "write"> | null
}

/** What people say about a question on Bluesky, for its page here, and what they write there from here. */
export function createConversations(options: ConversationOptions): Hono {
  const { sql, origin, others, check, forMe, slowDown, writer, ...asking } = options
  const api = new Hono()
  const reporting = rateLimit({ burst: 20, perSecond: 20 / 3600 })
  // Each try can mean a few questions to Bluesky, also one that comes to nothing. Posts have limits of their own.
  const writing = rateLimit({ burst: 20, perSecond: 20 / 60 })
  const invalid = (c: Context) => c.json({ error: "invalid" }, 400)

  api.get("/:question", async (c) => {
    const me = await check(c)
    if (me instanceof Response) return me
    const question = c.req.param("question")
    const written = c.req.query("before")
    const before = written === undefined ? null : toPlace(written)
    if (!isQuestion(question) || (written !== undefined && !before)) return invalid(c)
    const reply = await read({ sql, host: hostsOf(origin(), others), ...asking }, question, before, me)
    return c.json(reply satisfies TalkResponse)
  })

  api.get("/:question/thread", async (c) => {
    const me = await check(c)
    if (me instanceof Response) return me
    const question = c.req.param("question")
    const post = postAddress.safeParse(c.req.query("post"))
    if (!isQuestion(question) || !post.success) return invalid(c)
    const reply = await readThread({ sql, host: hostsOf(origin(), others), ...asking }, question, post.data, me)
    return c.json(reply satisfies ThreadResponse)
  })

  api.post(
    "/:question/post",
    bodyLimit({ maxSize: 16 * 1024 }),
    forMe(async (c, me) => {
      if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
      const question = c.req.param("question") ?? ""
      const parsed = draft.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success || !isQuestion(question)) return invalid(c)
      const answer = (reply: WriteReply) => c.json(reply)
      const forThem = writer?.(c)
      if (!forThem) return answer({ problem: "off" })
      if (!writing.take(me.did)) return answer({ problem: "slow-down", wait: 10 })
      const written = await forThem.write(me, question, parsed.data)
      if ("problem" in written) return answer(written)
      const { post, root } = written
      return answer({ post: asPost({ here: true, root }, post, question, hostsOf(origin(), others)), root })
    }),
  )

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
  host: Hosts
}
interface PostRow {
  uri: string
  author: string
  /** They are here as well. */
  here: boolean
  reported: boolean
  /** The first post of the thread that it is an answer in. */
  root?: string | null
}
/** An answer, and how many of them its thread has here in all. */
type Answer = PostRow & { root: string; total: number }

/** What to ask the database about the posts `p` of a question, for whoever reads. */
function asked(sql: Sql, question: string, me: Me | null) {
  return {
    /** What there is to know here about a post. Who else is here is nothing that visitors get to know. */
    columns: sql`
      p.uri, p.author,
      ${me !== null}::boolean and exists (select from users u where u.did = p.author and u.gone_at is null) as here,
      ${reportedBy(sql, me)} as reported`,
    isThere: sql`p.question_id = ${question} and p.status = 'live' and p.away_since is null`,
  }
}

async function read(reading: Reading, question: string, before: Place | null, me: Me | null): Promise<TalkResponse> {
  const { sql } = reading
  const { columns, isThere } = asked(sql, question, me)
  const time = sql`extract(epoch from p.posted_at)`
  const isNext = before
    ? sql`and (${time} < ${before.time}::numeric or ${time} = ${before.time}::numeric and p.uri >= ${before.uri})`
    : sql``
  const tops = await sql<(PostRow & Place)[]>`
    select ${columns}, ${time}::text as time
    from posts p join questions q on q.id = p.question_id and q.status = 'live'
    where ${isThere} and p.root is null ${isNext}
    order by p.posted_at desc, p.uri limit ${AT_ONCE + 1}`
  const next = tops.length > AT_ONCE ? write(tops.pop()!) : null
  const answers = await sql<Answer[]>`
    select * from (
      select ${columns}, p.root, count(*) over (partition by p.root)::int as total,
             row_number() over (partition by p.root order by p.posted_at, p.uri)::int as place
      from posts p where ${isThere} and p.root = any(${tops.map(({ uri }) => uri)}::text[])
    ) each where place <= ${ANSWERS + SPARE} order by root, place`
  return { ...(await show(reading, question, me, tops, answers, ANSWERS)), next }
}

/**
 * One whole thread: the one that this post is in, whichever of its posts it is. Each answer says which post it
 * answers, so a page can put them below each other the way they were written.
 */
async function readThread(reading: Reading, question: string, uri: string, me: Me | null): Promise<ThreadResponse> {
  const { sql } = reading
  const { columns, isThere } = asked(sql, question, me)
  const tops = await sql<PostRow[]>`
    select ${columns}
    from posts p join questions q on q.id = p.question_id and q.status = 'live'
    where ${isThere} and p.root is null
      and p.uri = (select coalesce(root, uri) from posts where question_id = ${question} and uri = ${uri})`
  const [top] = tops
  /** Answers of the thread, the oldest first: from its beginning, or those that come after this one. */
  const some = async (root: string, most: number, after?: string): Promise<Answer[]> => {
    const isLater = after
      ? sql`and (p.posted_at, p.uri) > (
          select earlier.posted_at, earlier.uri from posts earlier
          where earlier.question_id = ${question} and earlier.uri = ${after})`
      : sql``
    const rows = await sql<Answer[]>`
      select ${columns}, p.root, count(*) over ()::int as total
      from posts p where ${isThere} and p.root = ${root} ${isLater}
      order by p.posted_at, p.uri limit ${most + SPARE_IN_ALL}`
    return [...rows]
  }
  let answers = top ? await some(top.uri, MOST_ANSWERS) : []
  const first = await show(reading, question, me, tops, answers, MOST_ANSWERS)
  let [thread = null] = first.threads
  let { incomplete, forMembers } = first
  // If many of the oldest are not for whoever asks, there is room for later ones, for as long as there are any.
  for (let pages = 1; top && thread && pages < MOST_PAGES; pages++) {
    const [room, last] = [MOST_ANSWERS - thread.replies.length, answers.at(-1)]
    if (room <= 0 || !last || answers.length >= last.total) break
    answers = await some(top.uri, room, last.uri)
    const next = await show(reading, question, me, tops, answers, room)
    incomplete ||= next.incomplete
    forMembers ||= next.forMembers
    const [later] = next.threads
    if (!later) break
    thread = { ...thread, replies: [...thread.replies, ...later.replies], more: thread.more - later.replies.length }
  }
  return { thread, incomplete, forMembers }
}

/**
 * What whoever asks gets to see of these threads: `tops` are their first posts, and `answers` what is below them, the
 * oldest first. Of each thread, up to `most` answers are shown. The same rules go for a list of threads and for one.
 */
async function show(
  { talk, blocks, host }: Reading,
  question: string,
  me: Me | null,
  tops: PostRow[],
  answers: Answer[],
  most: number,
): Promise<Pick<TalkResponse, "threads" | "incomplete" | "forMembers">> {
  const all = [...tops, ...answers]
  const seen = await talk.look(all.map(({ uri }) => uri))
  // What Bluesky does not show any more is no longer counted either.
  const gone = [...all.filter(({ uri }) => !seen.posts.has(uri)), ...tops.filter(({ uri }) => seen.torn.has(uri))]
  const away = gone.map(({ uri }) => uri)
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
    .filter((top) => !seen.torn.has(top.uri) && isFor(top, mine))
    .map((top): Thread => {
      const { hides } = seen.posts.get(top.uri)!
      const all = answers.filter(({ root }) => root === top.uri)
      const replies = all
        .filter((row) => isFor(row, mine) && isFor(row, below.get(top.uri)) && !hides.includes(row.uri))
        .slice(0, most)
      return { ...toPost(top), replies: replies.map(toPost), more: (all[0]?.total ?? 0) - replies.length }
    })
  return { threads, incomplete, forMembers }
}

export function asPost(
  { here, reported, root }: Partial<PostRow>,
  post: Posted,
  question: string | null,
  host: Hosts,
): Post {
  const { uri, by, at, parent, words, lang, link, media, quotes, likes } = post
  const { did, handle, name, avatar } = by
  return {
    uri,
    by: { did, handle: handle ?? did, name, avatar },
    ...(here && { here }),
    at,
    // Only an answer has one here. The first post of a thread may well answer something on Bluesky that is not here.
    ...(root && parent && { parent }),
    words: question ? wordsOn(question, words, host) : words,
    ...(lang && { lang }),
    // Whoever is on that page already does not need the card that leads there.
    ...(link && (!question || questionAt(link.url, host) !== question) && { link }),
    ...(media && { media }),
    ...(quotes && { quotes }),
    likes,
    ...(reported && { reported }),
  }
}

/** The same post can appear both under a statement and in a proposal thread. */
export const reportedBy = (sql: Sql, me: Me | null) => sql`
  exists (select from reports r where r.uri = p.uri and r.user_id = ${me?.id ?? null}::bigint
          union all select from proposal_reports r where r.uri = p.uri and r.user_id = ${me?.id ?? null}::bigint)`

/** Each person counts once, wherever they found the post. A null question means they saw it under Proposals. */
export async function report(sql: Sql, me: Me, question: string | null, uri: string): Promise<void> {
  await sql.begin(async (tx) => {
    const posts = await tx<{ question: string; status: string; author: string }[]>`
      select question_id as question, status, author from posts where uri = ${uri} order by question_id for update`
    const [proposal] = await tx<{ status: string; author: string }[]>`
      select status, author from proposals where uri = ${uri} for update`
    const post = question === null ? proposal : posts.find((each) => each.question === question)
    if (!post || post.status === "hidden" || post.author === me.did) return
    // Whoever is deleting everything in another tab either waits for this, or there is nobody here any more.
    const user = tx`from users where id = ${me.id}::bigint for key share on conflict do nothing`
    if (question === null) await tx`insert into proposal_reports (uri, user_id) select ${uri}, id ${user}`
    else await tx`insert into reports (question_id, uri, user_id) select ${question}, ${uri}, id ${user}`
    const held = tx`where uri = ${uri} and status = 'live' and not kept and (
        select count(*) from (select user_id from reports where uri = ${uri}
          union select user_id from proposal_reports where uri = ${uri}) people
      ) >= ${ENOUGH_REPORTS}`
    if (posts.length) await tx`update posts set status = 'held' ${held}`
    if (proposal) await tx`update proposals set status = 'held' ${held}`
  })
}

// ---------------------------------------------------------------- what the owners do about it

/**
 * What somebody has reported, and no owner has looked at yet. What nobody sees until then comes first, and stays here
 * even if whoever has reported it deletes their account, and their reports go with it.
 */
export async function readReported({ sql, talk, host }: Omit<Reading, "blocks">, atOnce: number): Promise<Reported[]> {
  // One that is about several questions is there once, since the verdict goes for all of them.
  const rows = await sql<Omit<Reported, "post">[]>`
    with all_posts as (
      select uri, question_id, status, kept, away_since, heard_at from posts
      union all select uri, 'proposals', status, kept, away_since, heard_at from proposals
    ), all_reports as (
      select uri, question_id, user_id from reports
      union all select uri, 'proposals', user_id from proposal_reports
    )
    select p.uri, bool_or(p.status = 'held') as held, count(distinct r.user_id)::int as reports,
           (array_agg(p.question_id order by p.status = 'held' desc, r.question_id = p.question_id desc nulls last,
             p.question_id))[1] as "questionId"
    from all_posts p left join all_reports r using (uri)
    where p.status <> 'hidden' and not p.kept and p.away_since is null
      and (p.status = 'held' or r.user_id is not null)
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
export async function settlePost(sql: Sql, verdict: PostVerdict | DeclineProposal): Promise<PostSettled> {
  const { uri, action } = verdict
  return sql.begin(async (tx) => {
    const [post] = await tx<{ author: string }[]>`
      select author from posts where uri = ${uri} union all select author from proposals where uri = ${uri} limit 1`
    if (!post) return { done: "gone", already: true }
    const isOut = action === "keep out"
    // This one first. So whatever of theirs comes in right now is either there by now, or does not get in any more.
    const out = isOut && (await tx`insert into kept_out (did) values (${post.author}) on conflict do nothing`)
    const which = tx`(uri = ${uri} or ${isOut} and author = ${post.author})`
    const posts = await tx<{ status: string; kept: boolean }[]>`
      select status, kept from posts where ${which} order by question_id, uri for update`
    const proposals = await tx<{ status: string; kept: boolean; open: string | null }[]>`
      select status, kept, case when root is null and question_id is null and status = 'live' and away_since is null
        then cid end as open
      from proposals where ${which} order by uri for update`
    // Publishing and linking lock this same row. A late decline must leave the credited thread intact.
    if (verdict.action === "decline" && proposals[0]?.open !== verdict.cid) return { done: "gone", already: true }
    const all = [...posts, ...proposals]
    if (all.length === 0 && !out) return { done: "gone", already: true }
    if (action === "keep") {
      const already = all.every(({ status, kept }) => status === "live" && kept)
      if (!already) {
        if (posts.length) await tx`update posts set status = 'live', kept = true where ${which}`
        if (proposals.length) await tx`update proposals set status = 'live', kept = true where ${which}`
      }
      return { done: "kept", already }
    }
    if (posts.length) await tx`update posts set status = 'hidden', kept = false where ${which} and status <> 'hidden'`
    if (proposals.length)
      await tx`update proposals set status = 'hidden', kept = false where ${which} and status <> 'hidden'`
    if (out) return { done: "kept out", already: out.count === 0 }
    return { done: "removed", already: all.every(({ status }) => status === "hidden") }
  })
}

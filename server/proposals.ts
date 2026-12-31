import type { Proposal, ProposalPage, ProposalPost, ProposalQuery } from "../shared/proposals.ts"
import type { Me } from "../shared/protocol.ts"
import type { Posted } from "./bluesky.ts"
import { asPost, type ConversationOptions, report, reportedBy } from "./conversation.ts"
import type { Sql } from "./db.ts"
import { hostsOf } from "./record.ts"

export interface ProposalOptions extends Pick<ConversationOptions, "sql" | "talk" | "blocks" | "origin" | "others"> {
  proposalDid?: string
  /** Only the page behind the review key may show a private profile without a signed-in account. */
  review?: boolean
}

const PAGE = 12
const PREVIEW = 4
const THREAD = 50
const SPARE = 4
interface Row {
  uri: string
  author: string
  cid: string
  root: string | null
  thread: string | null
  parent: string | null
  here: boolean
  reported: boolean
}

interface Top extends Row {
  question: string | null
  score: number
  time: string
  position: string
}

interface Reply extends Row {
  total: number
}

interface Reference {
  uri: string
  cid: string
}

/** A cursor must not give away the author of a post hidden from this reader. */
export const isProposalCursor = (before: string) => /^\d{1,10},\d{1,15},\d{1,18}$/.test(before)

const current = (sql: Sql) => sql`p.status = 'live' and p.away_since is null and p.cid is not null`

/** Count the open threads in the local index without fetching their contents from Bluesky. */
export async function countOpenProposals(sql: Sql): Promise<number> {
  const [row] = await sql<{ total: number }[]>`
    select count(*)::int as total from proposals p where ${current(sql)} and p.root is null and p.question_id is null`
  return row!.total
}

export async function readProposals(
  options: ProposalOptions,
  me: Me | null,
  { sort = "popular", before, uri, question }: ProposalQuery,
): Promise<ProposalPage> {
  const { sql, proposalDid, origin, others } = options
  const empty = { proposals: [], next: null, incomplete: false, forMembers: false }
  if (!proposalDid || (sort === "yours" && !me) || (before && !isProposalCursor(before))) return empty
  const columns = sql`
    p.uri, p.author, p.cid, p.root, p.thread, p.parent, ${reportedBy(sql, me)} as reported,
    ${!!me} and exists (select from users u where u.did = p.author and u.gone_at is null) as here`
  const rank = sort === "popular" ? sql`p.likes` : sort === "discussed" ? sql`p.replies` : sql`0::int`
  const [score, at, position] = before?.split(",") ?? []
  const after = before
    ? sql`and (${rank}, p.posted_at, p.position)
    < (${score!}::bigint, to_timestamp(${at!}::float8 / 1000), ${position!}::bigint)`
    : sql``
  const tops = await sql<Top[]>`
    select ${columns}, q.id as question, ${rank} as score, p.position,
           (extract(epoch from p.posted_at) * 1000)::bigint::text as time
    from proposals p left join questions q on q.id = p.question_id and q.status = 'live'
    where ${current(sql)} and p.root is null ${after}
      ${uri ? sql`and p.uri = ${uri}` : sql``}
      ${question ? sql`and q.id = ${question}` : sql``}
      ${sort === "yours" ? sql`and p.author = ${me!.did}` : sql``}
      ${sort === "integrated" ? sql`and q.id is not null` : sql``}
      ${sort === "open" ? sql`and p.question_id is null` : sql``}
    order by score desc, p.posted_at desc, p.position desc limit ${PAGE + 1}`
  if (!tops.length) return empty
  const last = tops.length > PAGE ? tops[PAGE - 1] : undefined
  const next = last ? `${last.score},${last.time},${last.position}` : null
  if (last) tops.pop()
  const limit = uri ? THREAD : PREVIEW
  const below = await sql<Reply[]>`
    select * from (
      select ${columns}, count(*) over (partition by p.root)::int as total,
             row_number() over (partition by p.root order by p.posted_at desc, p.uri) as place
      from proposals p where ${current(sql)} and p.root = any(${tops.map((t) => t.uri)}::text[])
    ) r where place <= ${limit + SPARE} order by root, place`
  const { shown, incomplete, forMembers } = await visible(options, me, tops, below, false)
  const host = hostsOf(origin(), others)
  function present(row: Row): ProposalPost {
    return { ...asPost(row, shown.get(row.uri)!, null, host), cid: row.cid }
  }
  const proposals: Proposal[] = []
  for (const top of tops) {
    const post = shown.get(top.uri)
    if (!post?.proposal) continue
    const answers = below.filter((row) => row.root === top.uri)
    const replies = answers
      .filter((row) => shown.has(row.uri))
      .slice(0, limit)
      .reverse()
      .map(present)
    proposals.push({
      ...present(top),
      body: post.proposal.body,
      ...(post.proposal.topicId && { topicId: post.proposal.topicId }),
      ...(post.proposal.refines && { refines: post.proposal.refines }),
      replies,
      more: Math.max(post.replies, answers[0]?.total ?? 0) - replies.length,
      ...(top.question && { question: top.question }),
    })
  }
  return { proposals, next, incomplete, forMembers }
}

/** Never let a browser turn an arbitrary URI into permission to act on a post outside the proposals feed. */
export async function readTarget(
  options: ProposalOptions,
  me: Me | null,
  uri: string,
): Promise<(Reference & { root: Reference; refines?: string }) | null> {
  const { sql, proposalDid } = options
  if (!proposalDid) return null
  const rows = await sql<Row[]>`
    select uri, author, root, thread, parent, cid from proposals
    where uri in (${uri}, (select root from proposals where uri = ${uri}))
      and status = 'live' and away_since is null and cid is not null`
  const top = rows.find((row) => !row.root)
  const row = rows.find((row) => row.uri === uri)
  if (!top || !row) return null
  const { shown } = await visible(options, me, [top], row.root ? [row] : [], true)
  const target = shown.get(uri)
  if (!target) return null
  // A quote post begins a new thread on Bluesky, even when we show it under the original proposal.
  const root = shown.get(row.thread ?? uri)
  if (!root?.cid) return null
  return { uri, cid: row.cid, root: { uri: root.uri, cid: root.cid }, refines: target.proposal?.refines }
}

/** The same rules for the lists, attribution, new likes and replies, and editorial decisions. */
async function visible(
  { sql, talk, blocks, proposalDid, review }: ProposalOptions,
  me: Me | null,
  tops: Row[],
  below: Row[],
  fresh: boolean,
) {
  // A reply to a quote belongs to two conversations. Respect both authors' blocks and hidden replies.
  const quoted = [...new Set(below.flatMap((row) => (row.thread && row.thread !== row.root ? [row.thread] : [])))]
  const missing = quoted.filter((uri) => !below.some((row) => row.uri === uri))
  const outside = !missing.length
    ? []
    : await sql<Row[]>`
    select uri, author, root, thread, parent, cid from proposals
    where uri = any(${missing}::text[]) and status = 'live' and away_since is null and cid is not null`
  const roots = [...tops, ...below.filter((row) => quoted.includes(row.uri)), ...outside]
  const all = [...roots, ...below.filter((row) => !quoted.includes(row.uri))]
  const among = (did: string, rows: Row[]) =>
    blocks.among(
      did,
      [...new Set(rows.map((row) => row.author))].filter((other) => other !== did),
    )
  const [seen, mine, ...authors] = await Promise.all([
    talk.look(
      all.map((row) => row.uri),
      { fresh },
    ),
    me && among(me.did, all),
    ...roots.map(
      async (top) =>
        [
          top.uri,
          await among(
            top.author,
            all.filter((row) => row.root === top.uri || row.thread === top.uri),
          ),
        ] as const,
    ),
  ])
  const theirs = new Map(authors)
  const stale: string[] = []
  const shown = new Map<string, Posted>()
  let incomplete = seen.unknown.size > 0
  let forMembers = false
  for (const row of all) {
    const { uri, author, root, thread, parent, cid } = row
    const post = seen.posts.get(uri)
    const belongs = root
      ? thread
        ? parent === post?.parent
        : parent === post?.quote && !post?.torn
      : post?.proposal?.did === proposalDid
    if (!post || post.cid !== cid || post.by.did !== author || !belongs) {
      stale.push(uri)
      continue
    }
    const above = [root, thread].filter((uri) => uri !== null)
    if (mine?.unknown.has(author) || above.some((uri) => theirs.get(uri)?.unknown.has(author))) {
      incomplete = true
      continue
    }
    if (mine?.blocked.has(author) || above.some((uri) => theirs.get(uri)?.blocked.has(author))) continue
    if (above.some((top) => !shown.has(top) || shown.get(top)!.hides.includes(uri))) continue
    if (!me && !review && post.by.private) {
      forMembers = true
      continue
    }
    shown.set(uri, post)
  }
  if (stale.length) await talk.settle(stale, seen)
  return { shown, incomplete, forMembers }
}

export const reportProposal = (sql: Sql, me: Me, uri: string) => report(sql, me, null, uri)

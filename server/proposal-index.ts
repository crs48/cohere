import type { Fragment } from "postgres"
import type { Sql, Transaction } from "./db.ts"
import { answeredBy, proposalIn, quotedBy, writtenAt } from "./record.ts"
import type { Heard } from "./stream.ts"
import type { Seen } from "./talk.ts"

/** Called in stream order, with the same locks and limits as a post about an existing question. */
export async function takeProposal(
  tx: Transaction,
  post: Heard,
  did: string,
  status: string,
  welcome: Fragment,
): Promise<void> {
  const { uri, record, what, at } = post
  if (!record) return
  const top = proposalIn(record)?.did === did
  const answer = answeredBy(record)
  const quote = quotedBy(record)
  if (what === "update") {
    // The new text must be checked against Bluesky before it can be shown or selected for publication.
    await tx`update proposals set kept = false, look_at = now(), away_since = now() where uri = ${uri}`
  }
  if (!top && !answer && !quote) return
  const parent =
    !top &&
    (
      await tx<{ uri: string; root: string; thread: string }[]>`
    select uri, coalesce(root, uri) as root, coalesce(thread, uri) as thread from proposals
    where uri in (${answer}, ${quote}) and status <> 'hidden'
    order by (uri = ${answer}) desc limit 1`
    )[0]
  if (!top && !parent) return
  const thread = parent && parent.uri === answer ? parent.thread : null
  const [added] = await tx`
    insert into proposals (uri, author, root, thread, parent, status, posted_at, heard_at)
    select ${uri}, ${post.did}, ${parent ? parent.root : null}, ${thread}, ${parent ? parent.uri : null}, ${status},
           ${new Date(writtenAt(record, at))}, ${new Date(at)}
    where ${welcome} on conflict do nothing returning uri`
  // Only a new reply changes the ranking. A repeated delivery already holds the reply lock, so waiting
  // for the root could deadlock with a refresh of the whole thread.
  if (parent && added) {
    await tx`update proposals set look_at = now()
      where uri = (select uri from proposals where uri = ${parent.root} for update skip locked)`
  }
}

/**
 * Both ranking and attribution come from the public view, never from what somebody says in the stream.
 * A different version at the same address cannot inherit credit for the one the editor saw.
 */
export async function settleProposals(sql: Sql, uris: string[], { posts }: Seen, did: string): Promise<void> {
  const found = uris.map((uri) => posts.get(uri))
  const countOf = (count = 0) => (Number.isSafeInteger(count) && count > 0 ? Math.min(2_147_483_647, count) : 0)
  await sql`
    with each as (
      select * from unnest(
        ${uris}::text[],
        ${found.map((p) => p?.cid ?? "")}::text[],
        ${found.map((p) => p?.by.did ?? "")}::text[],
        ${found.map((p) => p?.proposal?.did === did)}::boolean[],
        ${found.map((p) => p?.parent ?? "")}::text[],
        ${found.map((p) => (p?.torn ? "" : (p?.quote ?? "")))}::text[],
        ${found.map((p) => countOf(p?.likes))}::int[],
        ${found.map((p) => countOf(p?.replies))}::int[]
      ) as each(uri, cid, author, top, parent, quote, likes, replies)
    ), seen as (
      select e.uri, e.cid, e.likes, e.replies,
        e.cid <> '' and p.author = e.author and
          (case when p.root is null then e.top
                when p.thread is null then p.parent = e.quote
                else p.parent = e.parent end) as visible
      from each e join proposals p using (uri) order by p.uri for update of p
    ), updated as (
      update proposals p set
        question_id = case when s.cid = '' or p.cid = s.cid then p.question_id end,
        cid = coalesce(nullif(s.cid, ''), p.cid), likes = s.likes, replies = s.replies,
        away_since = case when not visible then coalesce(p.away_since, now()) end,
        look_at = now() + case
          when visible and p.root is null then interval '5 minutes'
          when visible then interval '1 day'
          else least(interval '1 day', greatest(interval '1 second', now() - coalesce(p.away_since, now()))) end
      from seen s where p.uri = s.uri
      returning p.uri, p.question_id, p.cid
    )
    delete from proposal_notices n using updated u
    where n.uri = u.uri and (u.question_id is distinct from n.question_id or u.cid is distinct from n.cid)`
  await sql`delete from proposals where uri = any(${uris}::text[]) and away_since < now() - interval '30 days'`
}

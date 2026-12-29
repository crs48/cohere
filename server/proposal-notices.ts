import { setTimeout as sleep } from "node:timers/promises"
import { z } from "zod"
import { PROPOSAL_HANDLE } from "../shared/proposals.ts"
import type { Sql } from "./db.ts"
import { POST } from "./record.ts"
import type { Talk } from "./talk.ts"

interface Source {
  uri: string
  cid: string
}

interface Notice extends Source {
  id: string
  body: string
  spicy: boolean
  at: Date
  rkey: string
}

export function announcement({ uri, cid, id, body, spicy, at }: Notice, origin: string) {
  const url = new URL(`/q/${id}`, origin).href
  const intro = "Your proposal helped shape a question on Cohere."
  const link = "See where everyone stands"
  const detail = !spicy ? `\n\n${body}` : ""
  const text = `${intro}${detail}\n\n${link}`
  const end = Buffer.byteLength(text)
  const index = { byteStart: end - Buffer.byteLength(link), byteEnd: end }
  return {
    $type: POST,
    text,
    createdAt: at.toISOString(),
    reply: { parent: { uri, cid }, root: { uri, cid } },
    facets: [{ index, features: [{ $type: "app.bsky.richtext.facet#link", uri: url }] }],
  }
}

/** Only for the dedicated site account. Visitors never supply a password. */
export function announcer(did: string, password: string, send = fetch) {
  const service = "https://bsky.social/xrpc/"
  let access: string | undefined
  async function call(method: string, body: object) {
    return send(service + method, {
      method: "POST",
      headers: { "Content-Type": "application/json", ...(access && { Authorization: `Bearer ${access}` }) },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(8_000),
      redirect: "error",
    })
  }
  return async (notice: Notice, origin: string): Promise<boolean> => {
    if (!access) {
      const response = await call("com.atproto.server.createSession", { identifier: PROPOSAL_HANDLE, password })
      if (!response.ok) return false
      const info = z.object({ did: z.literal(did), handle: z.literal(PROPOSAL_HANDLE), accessJwt: z.string().min(1) })
      access = info.parse(await response.json()).accessJwt
    }
    // A retry may repeat a successful request. A fixed record key makes it impossible to post twice.
    const response = await call("com.atproto.repo.createRecord", {
      repo: did,
      collection: POST,
      rkey: notice.rkey,
      record: announcement(notice, origin),
    })
    if (response.status === 401) access = undefined
    if (response.ok) return true
    if (response.status !== 400 && response.status !== 409) return false
    const result = z.object({ error: z.string() }).safeParse(await response.json())
    return result.success && result.data.error === "RecordAlreadyExists"
  }
}

/** Only a deliberate decision in Review queues a reply. Claim it briefly so another server can take over. */
export async function deliverNotice(
  sql: Sql,
  talk: Pick<Talk, "look">,
  did: string,
  origin: string,
  publish: ReturnType<typeof announcer>,
): Promise<boolean> {
  const eligible = sql`
    from proposal_notices n join proposals p on p.uri = n.uri and p.cid = n.cid and p.question_id = n.question_id
    join questions q on q.id = n.question_id and q.status = 'live'
    where p.status = 'live' and p.away_since is null and p.author <> ${did}
      and not exists (select from kept_out where did = p.author)`
  const [claim] = await sql<(Source & { rkey: string })[]>`
    with pending as (
      select n.uri ${eligible}
      and n.due <= now() and n.attempts < 6 and n.created_at > now() - interval '1 day'
      order by n.due limit 1 for update of n skip locked
    )
    update proposal_notices n set attempts = attempts + 1, due = now() + interval '1 minute' * (2 ^ attempts)
    from pending where pending.uri = n.uri
    returning n.uri, n.cid, n.rkey`
  if (!claim) return false
  const { posts } = await talk.look([claim.uri], { fresh: true, tries: 1 })
  const post = posts.get(claim.uri)
  if (!post || post.cid !== claim.cid || post.proposal?.did !== did) return false
  // The question or its sources may have changed while we were waiting for Bluesky.
  const [notice] = await sql<Notice[]>`
    select n.uri, n.cid, n.rkey, n.created_at as at, q.id, q.spicy, q.body ${eligible}
    and n.rkey = ${claim.rkey} and n.due is not null`
  if (!notice) return false
  if (!(await publish(notice, origin))) return false
  await sql`update proposal_notices set due = null where uri = ${notice.uri} and rkey = ${notice.rkey}`
  return true
}

export function startNotices(sql: Sql, talk: Pick<Talk, "look">, did: string, origin: string, password: string) {
  const stop = new AbortController()
  const publish = announcer(did, password)
  const work = async () => {
    while (!stop.signal.aborted) {
      const more = await deliverNotice(sql, talk, did, origin, publish).catch(() => {
        console.error("A proposal reply could not be delivered.")
        return false
      })
      await sleep(more ? 2_000 : 30_000, undefined, { signal: stop.signal }).catch(() => {})
    }
  }
  const done = work()
  return () => {
    stop.abort()
    return done
  }
}

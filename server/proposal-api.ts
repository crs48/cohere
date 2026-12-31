import { TID } from "@atproto/common-web"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { checkBody, tidyBody } from "../shared/ask.ts"
import {
  PROPOSAL_HANDLE,
  PROPOSAL_TAG,
  type ProposalAction,
  type ProposalPage,
  type ProposalResult,
  proposalLink,
  proposalSorts,
  proposalText,
  type WriterState,
} from "../shared/proposals.ts"
import type { Me } from "../shared/protocol.ts"
import { type ConversationOptions, postAddress } from "./conversation.ts"
import { isProposalCursor, readProposals, readTarget, reportProposal } from "./proposals.ts"
import { oneByOne, rateLimit } from "./ratelimit.ts"
import { POST } from "./record.ts"
import type { Talk } from "./talk.ts"
import type { createWriter } from "./writer.ts"

interface Options extends Omit<ConversationOptions, "writer"> {
  proposalDid?: string
  writer: ReturnType<typeof createWriter>
  caller: (c: Context) => string
  signIns: ReturnType<typeof rateLimit>
  talk: ConversationOptions["talk"] & Partial<Pick<Talk, "remember" | "refresh">>
}

const question = z.string().regex(/^[\w-]{4,64}$/)
const query = z.object({
  sort: z.enum(proposalSorts).optional(),
  question: question.optional(),
  uri: postAddress.optional(),
  before: z.string().max(600).refine(isProposalCursor).optional(),
})
const key = z.string().uuid()
const target = { uri: postAddress, cid: z.string().min(1).max(256) }
const request = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("propose"),
    refines: question.optional(),
    topicId: z
      .string()
      .regex(/^[\w-]{1,40}$/)
      .optional(),
    key,
    body: z
      .string()
      .max(1000)
      .transform(tidyBody)
      .refine((body) => !checkBody(body)),
  }),
  z.object({ action: z.literal("reply"), ...target, key, body: z.string().trim().min(1).refine(validReply) }),
  z.object({ action: z.enum(["like", "unlike"]), ...target }),
  z.object({ action: z.literal("report"), uri: postAddress }),
])

function validReply(body: string): boolean {
  return (
    body.isWellFormed() &&
    !body.includes("\0") &&
    Buffer.byteLength(body) <= 3000 &&
    [...new Intl.Segmenter().segment(body)].length <= 300
  )
}

/** These are real annotations. A mention that only looks like one will never reach the account. */
export function proposalRecord(body: string, did: string, topicId?: string, refines?: string) {
  const handle = Buffer.byteLength(`@${PROPOSAL_HANDLE}`)
  const start = handle + 1
  const text = proposalText(body, topicId, refines)
  const uri = proposalLink(topicId, refines)
  const byteEnd = Buffer.byteLength(text)
  return {
    text,
    facets: [
      { index: { byteStart: 0, byteEnd: handle }, features: [{ $type: "app.bsky.richtext.facet#mention", did }] },
      {
        index: { byteStart: start, byteEnd: start + Buffer.byteLength(`#${PROPOSAL_TAG}`) },
        features: [{ $type: "app.bsky.richtext.facet#tag", tag: PROPOSAL_TAG }],
      },
      ...(uri
        ? [
            {
              index: { byteStart: byteEnd - Buffer.byteLength(uri), byteEnd },
              features: [{ $type: "app.bsky.richtext.facet#link", uri }],
            },
          ]
        : []),
    ],
  }
}

export function createProposalApi(options: Options): Hono {
  const { writer, check, forMe, slowDown, caller, signIns, proposalDid, sql, talk } = options
  const api = new Hono()
  const enabled = Boolean(proposalDid)
  const writes = rateLimit({ burst: 60, perSecond: 1 / 5 })
  const submissions = rateLimit({ burst: 10, perSecond: 10 / 3600 })
  const reporting = rateLimit({ burst: 20, perSecond: 20 / 3600 })
  const reads = rateLimit({ burst: 150, perSecond: 5 })
  const serialize = oneByOne(5)
  const small = bodyLimit({ maxSize: 8 * 1024 })

  api.get("/writer", async (c) => {
    const me = await check(c)
    if (me instanceof Response) return me
    const connected = Boolean(enabled && me && writer.forSession(c, me))
    return c.json({ enabled, connected } satisfies WriterState)
  })
  api.post(
    "/writer",
    small,
    forMe(async (c, me) => {
      if (!enabled) return c.json({ error: "disabled" }, 404)
      if (!signIns.take(caller(c))) return slowDown(c)
      return writer.start(c, me)
    }),
  )
  api.delete(
    "/writer",
    forMe(async (c) => {
      writer.disconnect(c)
      return c.json({ ok: true })
    }),
  )

  api.get("/proposals", async (c) => {
    const me = await check(c)
    if (me instanceof Response) return me
    const parsed = query.safeParse(c.req.query())
    if (!parsed.success) return c.json({ error: "invalid" }, 400)
    if (!proposalDid || (!me && parsed.data.sort === "yours")) {
      return c.json({ proposals: [], next: null, forMembers: false, incomplete: false } satisfies ProposalPage)
    }
    if (!reads.take(caller(c))) return slowDown(c)
    const page = await readProposals(options, me, parsed.data)
    const active = me && writer.forSession(c, me)
    if (active && page.proposals.length) {
      const posts = page.proposals.flatMap((post) => [post, ...post.replies])
      const liked = await active.liked(posts.map((post) => post.uri)).catch(() => null)
      if (liked) for (const post of posts) post.liked = liked.has(post.uri)
    }
    return c.json(page)
  })

  async function send(c: Context, me: Me, message: ProposalAction): Promise<ProposalResult> {
    if (!proposalDid) return { error: "disabled" }
    if (message.action === "report") {
      if (!reporting.take(me.did)) return { error: "limit" }
      await reportProposal(sql, me, message.uri)
      return { ok: true }
    }
    const active = writer.forSession(c, me)
    if (!active) return { error: "connect" }
    if (!writes.take(me.did)) return { error: "limit" }
    if (message.action === "propose" && !submissions.take(me.did)) return { error: "limit" }
    if (message.action === "propose" && message.refines) {
      const parent = await sql`select from questions where id = ${message.refines} and status = 'live'`
      if (!parent.length) return { error: "gone" }
    } else if (message.action === "propose" && message.topicId) {
      const topic = await sql`select from topics where id = ${message.topicId} and parent_id is not null and not hidden`
      if (!topic.length) return { error: "invalid" }
    }
    const target = message.action === "propose" ? null : await readTarget(options, me, message.uri)
    if (message.action !== "propose" && (!target || target.cid !== message.cid)) return { error: "gone" }
    if (message.action !== "reply" && message.action !== "propose") {
      await active[message.action]({ uri: message.uri, cid: message.cid })
      await talk.refresh?.(message.uri).catch(() => {})
      return { ok: true }
    }

    await sql`delete from proposal_requests where created_at < now() - interval '1 day'`
    const [intent] = await sql<{ rkey: string; at: Date }[]>`
      insert into proposal_requests (user_id, request_id, rkey)
      values (${me.id}::bigint, ${message.key}, ${TID.nextStr()})
      on conflict (user_id, request_id) do update set request_id = excluded.request_id
      returning rkey, created_at as at`
    const content =
      message.action === "propose"
        ? proposalRecord(message.body, proposalDid, message.topicId, message.refines)
        : {
            text: message.body,
            reply: { root: target!.root, parent: { uri: message.uri, cid: message.cid } },
          }
    const record = { $type: POST, createdAt: intent!.at.toISOString(), ...content }
    const { uri } = await active.post(record, intent!.rkey)
    // The public stream is the fallback if this server stops just as the author gets their reply.
    await talk.remember?.({ uri, did: me.did, what: "create", record, at: Date.now() }).catch(() => {})
    await talk.refresh?.(uri).catch(() => {})
    return { ok: true, uri }
  }

  api.post(
    "/proposals",
    small,
    forMe(async (c, me) => {
      if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
      const parsed = request.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: "invalid" }, 400)
      const response = await serialize(me.did, () => send(c, me, parsed.data)).catch(() => ({
        error: writer.forSession(c, me) ? "unavailable" : "connect",
      }))
      return c.json(response ?? { error: "limit" })
    }),
  )
  return api
}

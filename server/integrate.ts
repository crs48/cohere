import { randomUUID } from "node:crypto"
import { TID } from "@atproto/common-web"
import { Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { z } from "zod"
import { ASKED, checkBody, tidyBody } from "../shared/ask.ts"
import { type Integrated, type Integration, MOST_SOURCES, type ReviewProposals } from "../shared/proposals.ts"
import { PRIORITIES } from "../shared/protocol.ts"
import { postAddress } from "./conversation.ts"
import type { Sql } from "./db.ts"
import { isProposalCursor, readProposals, readTarget } from "./proposals.ts"
import type { ReviewOptions } from "./review.ts"

const decision = z
  .discriminatedUnion("action", [
    z.object({
      action: z.literal("publish"),
      body: z.string().max(1000).transform(tidyBody),
      topicId: z.string().regex(/^[\w-]{2,40}$/),
      spicy: z.boolean(),
      priority: z.enum(PRIORITIES).optional(),
    }),
    z.object({ action: z.literal("attach"), into: z.string().regex(/^[\w-]{4,64}$/) }),
  ])
  .and(
    z.object({
      sources: z
        .array(z.object({ uri: postAddress, cid: z.string().min(1).max(256) }))
        .min(1)
        .max(MOST_SOURCES),
      announce: z.boolean(),
    }),
  )

/** Only the reviewers of private questions can get here as well. */
export function reviewProposals(options: ReviewOptions): Hono {
  const api = new Hono()
  const { sql, proposalDid, announce = false } = options
  const reading = { ...options, review: true }
  api.get("/", async (c) => {
    const before = c.req.query("before")
    if (before !== undefined && !isProposalCursor(before)) return c.json({ error: "invalid" }, 400)
    const page = await readProposals(reading, null, { sort: "open", before })
    return c.json({ ...page, announce } satisfies ReviewProposals)
  })

  api.post("/", bodyLimit({ maxSize: 12 * 1024 }), async (c) => {
    if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
    const parsed = decision.safeParse(await c.req.json().catch(() => null))
    if (!parsed.success) return c.json({ error: "invalid" }, 400)
    const verdict = parsed.data
    if (!proposalDid || (verdict.announce && !announce)) return c.json({ problem: "disabled" })
    const { sources } = verdict
    if (new Set(sources.map((s) => s.uri)).size !== sources.length) return c.json({ error: "invalid" }, 400)
    if (verdict.action === "publish" && checkBody(verdict.body)) return c.json({ problem: "body" })

    // Check the exact revision the owner saw, even if it was open in another tab for a long time.
    const found = await Promise.all(sources.map((source) => readTarget(reading, null, source.uri)))
    if (sources.some(({ uri, cid }, i) => found[i]?.root.uri !== uri || found[i]?.cid !== cid)) {
      return c.json({ problem: "changed" })
    }
    // The link comes from the verified post. A reviewer can combine several posts about the same original.
    const parents = new Set(found.flatMap((post) => post?.refines ?? []))
    if (verdict.action === "publish" && parents.size > 1) return c.json({ problem: "conflict" })
    const [refines] = parents
    return c.json(await integrate(sql, verdict, refines))
  })
  return api
}

/** All sources travel together. No reactions or answers to older wording become votes on the new statement. */
export function integrate(sql: Sql, verdict: Integration, refines: string | null = null): Promise<Integrated> {
  return sql.begin<Integrated>(async (tx) => {
    const { sources } = verdict
    const uris = sources.map((s) => s.uri)
    const rows = await tx<{ uri: string; cid: string; question: string | null }[]>`
      select uri, cid, question_id as question from proposals
      where uri = any(${uris}::text[]) and root is null and status = 'live' and away_since is null
        and not exists (select from kept_out where did = proposals.author)
      order by uri for update`
    if (
      rows.length !== sources.length ||
      rows.some((row) => !sources.some((s) => s.uri === row.uri && s.cid === row.cid))
    ) {
      return { problem: "changed" }
    }

    const done = rows.find((row) => row.question)?.question
    if (done) {
      if (!rows.every((row) => row.question === done)) return { problem: "changed" }
      const [same] = await tx`select from questions where id = ${done} and status = 'live' and
        ${
          verdict.action === "attach"
            ? tx`id = ${verdict.into}`
            : tx`body = ${verdict.body} and topic_id = ${verdict.topicId} and spicy = ${verdict.spicy}
                 and priority = ${verdict.priority ?? "medium"} and refines is not distinct from ${refines}`
        }`
      if (!same) return { problem: "changed" }
      const queued = await tx`select uri from proposal_notices
        where question_id = ${done} and uri = any(${uris}::text[])`
      if (queued.length !== (verdict.announce ? sources.length : 0)) return { problem: "changed" }
      return { id: done }
    }

    const id = verdict.action === "attach" ? verdict.into : ASKED + randomUUID().replaceAll("-", "")
    if (verdict.action === "attach") {
      const [target] = await tx`select from questions where id = ${id} and status = 'live' for share`
      if (!target) return { problem: "missing" }
    } else {
      const [topic] =
        await tx`select from topics where id = ${verdict.topicId} and parent_id is not null and not hidden`
      if (!topic) return { problem: "topic" }
      if (refines) {
        const [parent] = await tx`select from questions where id = ${refines} and status = 'live' for share`
        if (!parent) return { problem: "missing" }
      }
      const [added] = await tx`
        insert into questions (id, topic_id, body, spicy, priority, refines)
        values (${id}, ${verdict.topicId}, ${verdict.body}, ${verdict.spicy}, ${verdict.priority ?? "medium"}, ${refines})
        on conflict do nothing returning id`
      if (!added) return { problem: "duplicate" }
    }
    await tx`update proposals set question_id = ${id} where uri = any(${uris}::text[])`
    if (verdict.announce) {
      for (const { uri, cid } of sources) {
        await tx`insert into proposal_notices (uri, cid, question_id, rkey)
          values (${uri}, ${cid}, ${id}, ${TID.nextStr()})
          on conflict (uri) do nothing`
      }
    }
    return { id }
  })
}

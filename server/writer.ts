import { isDeepStrictEqual } from "node:util"
import { type NodeOAuthClient, OAuthCallbackError, type OAuthSession } from "@atproto/oauth-client-node"
import type { Context } from "hono"
import { z } from "zod"
import { type Me, whoIs } from "../shared/protocol.ts"
import { type Bluesky, POSTS_AT_ONCE } from "./bluesky.ts"
import type { Sql } from "./db.ts"
import { POST } from "./record.ts"
import { type Sessions, signedOut } from "./sessions.ts"
import { createClient, oauthFetch } from "./signin.ts"

export const WRITER_METADATA = "/oauth-writer-metadata.json"
export const WRITER_CALLBACK = "/api/writer/callback"
const LIKE = "app.bsky.feed.like"
const VIEW = "did:web:api.bsky.app#bsky_appview"
const permissions = [
  "atproto",
  `repo:${POST}?action=create`,
  `repo:${LIKE}?action=create&action=delete`,
  `rpc:app.bsky.feed.getPosts?aud=${VIEW.replace("#", "%23")}`,
]
const request = z.object({ back: z.string().max(2_000) })
const ref = z.object({ uri: z.string(), cid: z.string().min(1) })
type Ref = z.infer<typeof ref>

interface Options {
  sql: Sql
  bluesky: Bluesky
  sessions: Pick<Sessions, "binding" | "find">
  here: (c: Context) => string
}

interface Grant {
  who: string
  back: string
  client: NodeOAuthClient
  timer: NodeJS.Timeout
  session?: OAuthSession
}

/**
 * A visitor can write only after a second trip to Bluesky. Its library keeps credentials by DID, so
 * each browser gets its own client. Two devices of the same person must never share this permission.
 * Neither credentials nor pending requests survive a restart.
 */
export function createWriter({ sql, bluesky, sessions, here }: Options) {
  const options = {
    metadata: WRITER_METADATA,
    callback: WRITER_CALLBACK,
    scope: permissions.join(" "),
    safeFetch: oauthFetch(bluesky.standIn),
  }
  const grants = new Map<string, Grant>()
  function forget(key: string, grant = grants.get(key)) {
    if (!grant || grants.get(key) !== grant) return
    grants.delete(key)
    clearTimeout(grant.timer)
    void (async () => {
      await grant.session?.signOut().catch(() => {})
      await grant.client[Symbol.asyncDispose]()
    })().catch(() => {})
  }

  return {
    async describe(c: Context): Promise<Response> {
      const at = here(c)
      if (!at.startsWith("https:")) return c.notFound()
      const client = await createClient(sql, at, bluesky.standIn, options)
      c.header("Cache-Control", "public, max-age=300")
      await client[Symbol.asyncDispose]()
      return c.json(client.clientMetadata)
    },

    async start(c: Context, me: Me): Promise<Response> {
      const key = sessions.binding(c)
      if (!key) return signedOut(c)
      const at = here(c)
      const parsed = request.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: "invalid" }, 400)
      const back = URL.canParse(parsed.data.back, at) ? new URL(parsed.data.back, at) : null
      if (back?.origin !== at) return c.json({ error: "invalid" }, 400)
      const client = await createClient(sql, at, bluesky.standIn, options)
      forget(key)
      const timer = setTimeout(() => forget(key), 10 * 60_000).unref()
      const grant: Grant = { client, back: back.href, who: whoIs(me), timer }
      grants.set(key, grant)
      try {
        const url = await client.authorize(me.did, { signal: AbortSignal.timeout(10_000) })
        return c.json({ url: url.href })
      } catch {
        forget(key, grant)
        return c.json({ error: "unreachable" }, 503)
      }
    },

    async finish(c: Context): Promise<Response> {
      c.header("Cache-Control", "no-store")
      const key = sessions.binding(c)
      const grant = key ? grants.get(key) : undefined
      if (!key || !grant || grant.session) return c.redirect(`${here(c)}/?writer=failed`, 303)
      const back = new URL(grant.back)
      const go = (result: string) => {
        back.searchParams.set("writer", result)
        return c.redirect(back.href, 303)
      }
      try {
        const me = await sessions.find(c)
        if (!me || grant.who !== whoIs(me)) {
          forget(key, grant)
          return go("failed")
        }
        const { session } = await grant.client.callback(new URL(c.req.url).searchParams)
        const { scope, expiresAt } = await session.getTokenInfo(false)
        const left = Math.min(60 * 60_000, (expiresAt?.getTime() ?? Infinity) - Date.now() - 45_000)
        if (
          session.did !== me.did ||
          grants.get(key) !== grant ||
          !permissions.every((part) => scope.split(" ").includes(part)) ||
          left <= 0
        ) {
          void session.signOut().catch(() => {})
          forget(key, grant)
          return go("failed")
        }
        grant.session = session
        clearTimeout(grant.timer)
        grant.timer = setTimeout(() => forget(key, grant), left).unref()
        return go("ready")
      } catch (error) {
        const denied = error instanceof OAuthCallbackError && error.params.get("error") === "access_denied"
        return go(denied ? "cancelled" : "failed")
      }
    },

    disconnect(c: Context) {
      const key = sessions.binding(c)
      if (key) forget(key)
    },

    /** Call only after checking the Cohere session for this request. */
    forSession(c: Context, me: Me) {
      const key = sessions.binding(c)
      const grant = key ? grants.get(key) : undefined
      if (!key || !grant?.session || grant.who !== whoIs(me)) return null
      const session = grant.session
      return actions(session.did, async (path, init) => {
        if (grants.get(key) !== grant) throw new Error("Reconnect to Bluesky")
        const response = await session.fetchHandler(path, {
          ...init,
          redirect: "error",
          signal: AbortSignal.timeout(10_000),
        })
        if (response.status === 401) forget(key, grant)
        return response
      })
    },
  }
}

const views = z.object({
  posts: z.array(ref.extend({ viewer: z.object({ like: z.string().optional() }).optional() })),
})

function actions(did: string, send: (path: `/${string}`, init?: RequestInit) => Promise<Response>) {
  const write = (method: "createRecord" | "deleteRecord", body: object) =>
    send(`/xrpc/com.atproto.repo.${method}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ repo: did, ...body }),
    })

  async function look(uris: string[]) {
    const query = new URLSearchParams(uris.map((uri) => ["uris", uri]))
    const response = await send(`/xrpc/app.bsky.feed.getPosts?${query}`, { headers: { "atproto-proxy": VIEW } })
    if (!response.ok) throw new Error("Could not check likes")
    return views.parse(await response.json()).posts
  }

  /** The post is chosen here, but only Bluesky can tell us which like belongs to it and to this person. */
  async function setLike(subject: Ref, yes: boolean) {
    const post = (await look([subject.uri])).find((p) => p.uri === subject.uri && p.cid === subject.cid)
    if (!post) throw new Error("The post changed or is missing")
    const like = post.viewer?.like
    if (yes === Boolean(like)) return
    if (like) {
      const rkey = like.split("/").at(-1)
      if (!rkey || like !== `at://${did}/${LIKE}/${rkey}`) throw new Error("This like belongs to someone else")
      const response = await write("deleteRecord", { collection: LIKE, rkey })
      await response.body?.cancel()
      if (!response.ok) throw new Error("Could not remove like")
    } else {
      const record = { $type: LIKE, subject, createdAt: new Date().toISOString() }
      const response = await write("createRecord", { collection: LIKE, record })
      await response.body?.cancel()
      if (!response.ok) throw new Error("Could not like")
    }
  }

  return {
    async post(input: { text: string; createdAt: string; [key: string]: unknown }, rkey: string): Promise<Ref> {
      const record = { ...input, $type: POST }
      const response = await write("createRecord", { collection: POST, rkey, record })
      const expected = `at://${did}/${POST}/${rkey}`
      if (response.ok) {
        const made = ref.parse(await response.json())
        if (made.uri !== expected) throw new Error("Unexpected post")
        return made
      }
      // The first reply may have been lost. A retry must never replace an existing post or claim different words.
      await response.body?.cancel()
      // By its source, a server of Bluesky answers a key that is taken with a 500, like a failure of its own.
      if ([400, 409, 500].includes(response.status)) {
        const query = new URLSearchParams({ repo: did, collection: POST, rkey })
        const previous = await send(`/xrpc/com.atproto.repo.getRecord?${query}`)
        if (previous.ok) {
          const { uri, cid, value } = ref
            .extend({ value: z.looseObject({ createdAt: z.string() }) })
            .parse(await previous.json())
          if (uri === expected && isDeepStrictEqual(value, record)) return { uri, cid }
        }
      }
      throw new Error("Could not publish the post")
    },
    async liked(uris: string[]) {
      const liked = new Set<string>()
      for (let start = 0; start < uris.length; start += POSTS_AT_ONCE) {
        const part = uris.slice(start, start + POSTS_AT_ONCE)
        for (const post of await look(part)) if (post.viewer?.like && part.includes(post.uri)) liked.add(post.uri)
      }
      return liked
    },
    like: (subject: Ref) => setLike(subject, true),
    unlike: (subject: Ref) => setLike(subject, false),
  }
}

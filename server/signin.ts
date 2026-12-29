import { createHash, randomBytes } from "node:crypto"
import {
  buildAtprotoLoopbackClientMetadata,
  JoseKey,
  NodeOAuthClient,
  type NodeOAuthClientOptions,
  type NodeSavedSession,
  type NodeSavedState,
  OAuthCallbackError,
  OAuthResolverError,
  requestLocalLock,
} from "@atproto/oauth-client-node"
import { createSafeFetch } from "@atproto-labs/fetch-node"
import type { Context } from "hono"
import { getCookie, setCookie } from "hono/cookie"
import { z } from "zod"
import type { Me, SignInProblem, SignInReply } from "../shared/protocol.ts"
import type { Bluesky } from "./bluesky.ts"
import type { Sql } from "./db.ts"
import { reasonOf } from "./reason.ts"
import { type Refresher, saveAccount } from "./refresh.ts"
import type { Sessions } from "./sessions.ts"

/** Bluesky fetches this to see who is asking. */
export const ABOUT_US = "/oauth-client-metadata.json"
/** Bluesky sends people back here. The service worker keeps out of everything below /api/. */
export const WAY_BACK = "/api/signin/callback"
/** Where nearly everybody has their account. */
const ENTRANCE = "https://bsky.social"

const secret = () => randomBytes(32).toString("base64url")
/** One that nobody can guess, as large as Postgres allows (see <did>#<id> in the migrations). */
const newId = () => String(randomBytes(8).readBigUInt64BE() >> 1n)
const hash = (text: string) => createHash("sha256").update(text).digest("base64url")

const request = z.object({
  handle: z.string().max(500).optional(),
  create: z.boolean().optional(),
  back: z.string().max(2_000),
  agreed: z.string().min(1).max(40),
})

/** What we have to remember while somebody is at Bluesky. */
interface Started {
  /** A hash of what is in the cookie of the browser that they left with. */
  browser: string
  back: string
  agreed: string
}

export interface SignInOptions {
  sql: Sql
  bluesky: Bluesky
  refresher: Refresher
  sessions: Sessions
  /** Where people find the site: "https://example.com". */
  origin: () => string
  /**
   * The address that a request found the site at, where that is another of its names. Whoever signs in there
   * comes back there: what a browser keeps for one address, it does not show to another.
   */
  here?: (c: Context) => string
  isSecure: (c: Context) => boolean
  /** Whether one more new person may come from where this request does. */
  allowNew: (c: Context) => boolean
}

/**
 * Signing in with Bluesky, by OAuth. All that this asks is who somebody is, and it lets us do nothing in their name.
 * Writing posts for them takes a yes of its own, which is asked for elsewhere: see posting.ts.
 * They press "Authorize" over there, come back with a code, and the library checks that everything fits.
 */
export function createSignIn(options: SignInOptions) {
  const { sql, bluesky, refresher, sessions, origin, isSecure, allowNew } = options
  const { here = origin } = options
  const entrance = bluesky.standIn ?? ENTRANCE

  /**
   * One for each name of the site. Each tells Bluesky its own address as who it is and as the way back, so to
   * Bluesky they are sites of their own, and an answer meant for one is of no use to another. Making one takes
   * the database, so it has to wait for the first who wants to sign in there. If it fails, the next one tries.
   */
  const made = new Map<string, Promise<NodeOAuthClient>>()
  function client(at: string): Promise<NodeOAuthClient> {
    const there = made.get(at)
    if (there) return there
    const one = createClient(sql, at, bluesky.standIn).catch((error) => {
      made.delete(at)
      throw error
    })
    made.set(at, one)
    return one
  }

  const cookie = (c: Context) => (isSecure(c) ? "__Host-signin" : "signin")

  /** Whoever has just come back, or null if too many have come from there. */
  async function arrive(c: Context, did: string, agreed: string): Promise<Pick<Me, "did" | "id"> | null> {
    // Otherwise they would be there without a name at first. But nobody has to wait for that for long.
    const asking = { tries: 1, signal: AbortSignal.timeout(3_000) }
    const [account] = await bluesky.profiles([did], asking).catch(() => [])
    const [known] = await sql`select from users where did = ${did}`
    if (!known && !allowNew(c)) return null
    return sql.begin(async (tx) => {
      // Until Bluesky has said whether they want to be shown to everybody, nobody without an account sees them.
      const [row] = await tx<{ id: string }[]>`
        insert into users (id, did, private, agreed_at, agreed_to) overriding system value
        values (${newId()}::bigint, ${did}, true, now(), ${agreed})
        on conflict (did) do update set
          -- As long as the words are the same, the first yes is the one that counts.
          agreed_at = case when users.agreed_to = excluded.agreed_to then users.agreed_at else excluded.agreed_at end,
          agreed_to = excluded.agreed_to
        returning id::text`
      if (account) await saveAccount(tx, account)
      return { did, id: row!.id }
    })
  }

  return {
    async describe(c: Context): Promise<Response> {
      const at = here(c)
      if (!at.startsWith("https:")) return c.notFound()
      c.header("Cache-Control", "public, max-age=300")
      return c.json((await client(at)).clientMetadata)
    },

    /** A page asks where to go, and then goes there. */
    async start(c: Context): Promise<Response> {
      const parsed = request.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: "invalid" }, 400)
      const { handle, create, back, agreed } = parsed.data
      const reply = (reply: SignInReply) => c.json(reply)

      const at = here(c)
      const who = handle?.trim() ? toHandle(handle) : entrance
      if (!who) return reply({ problem: "handle" })
      // Only the browser that left may come back. Otherwise somebody could send you the end of a sign-in of
      // their own, and you would answer in their name. With two tabs at once, both of them share the cookie.
      const browser = getCookie(c, cookie(c)) ?? secret()
      const started: Started = { browser: hash(browser), back: onThisSite(back, at), agreed }
      try {
        const url = await (await client(at)).authorize(who, {
          state: JSON.stringify(started),
          prompt: create && who === entrance ? "create" : undefined,
          signal: AbortSignal.timeout(10_000),
        })
        const kept = { path: "/", httpOnly: true, sameSite: "Lax", secure: isSecure(c), maxAge: 60 * 60 } as const
        setCookie(c, cookie(c), browser, kept)
        return reply({ url: url.href })
      } catch (error) {
        if (who !== entrance && isUnknown(error)) return reply({ problem: "handle" })
        log("A sign-in could not begin", error)
        return reply({ problem: "unreachable" })
      }
    },

    /** Somebody comes back from Bluesky, one way or another. It is a page to them, so it always leads to one. */
    async finish(c: Context): Promise<Response> {
      const at = here(c)
      const home = `${at}/`
      const goTo = (back: string, news?: SignInProblem | Me["id"]) => {
        const url = new URL(back)
        url.searchParams.delete("signin")
        if (news) url.searchParams.set("signin", news)
        return c.redirect(url.href, 303)
      }
      c.header("Cache-Control", "no-store")
      try {
        const { session, state } = await (await client(at)).callback(new URL(c.req.url).searchParams)
        // Now we know who it is, and that was all. What we could still do with this is over at once.
        session.signOut().catch((error) => log("A token could not be given back", error))
        const { browser, back, agreed } = JSON.parse(state!) as Started
        const mine = getCookie(c, cookie(c))
        if (!mine || hash(mine) !== browser) return goTo(back, "other-browser")
        const me = await arrive(c, session.did, agreed)
        if (!me) return goTo(back, "failed")
        await sessions.start(c, me)
        // Whom they follow can come while they are looking at the page.
        void refresher.refresh(me)
        // The page may have kept an answer for whoever signs in, and has to know that this is them.
        return goTo(back, me.id)
      } catch (error) {
        const reply = error instanceof OAuthCallbackError ? error : null
        // It has worked before, and they have only gone back to it, or loaded it again.
        if (!reply?.state && (await sessions.find(c).catch(() => null))) return goTo(home)
        const back = reply?.state ? (JSON.parse(reply.state) as Started).back : home
        if (reply?.params.get("error") === "access_denied") return goTo(back, "cancelled")
        log("A sign-in failed", error)
        return goTo(back, "failed")
      }
    },
  }
}

/** One connection pool per service. Even a trusted handle can lead to a server we have never seen. */
export function oauthFetch(standIn: string | null) {
  return createSafeFetch({
    ssrfProtection: !standIn,
    allowImplicitRedirect: true,
    allowCustomPort: true,
    timeout: 5_000,
    responseMaxSize: 512 * 1024,
  })
}

interface Writing {
  metadata: string
  callback: string
  scope: string
  safeFetch: ReturnType<typeof oauthFetch>
}

/** The optional writing client has its own identity, callback and state, separate from sign-in. */
export async function createClient(
  sql: Sql,
  origin: string,
  standIn: string | null,
  writing?: Writing,
): Promise<NodeOAuthClient> {
  const key = origin.startsWith("https:") ? await readKey(sql) : null
  const redirect_uris: [string] = [origin + (writing?.callback ?? WAY_BACK)]
  const scope = writing?.scope ?? "atproto"
  const options = {
    // Bluesky lets a site that signs for itself start far more sign-ins, and people who come back need not
    // say yes again. In development it cannot look at such a document, and everything goes into the address.
    clientMetadata: key
      ? {
          client_id: origin + (writing?.metadata ?? ABOUT_US),
          client_name: writing ? "Cohere proposals" : "Cohere",
          client_uri: origin,
          redirect_uris,
          scope,
          response_types: ["code"],
          grant_types: ["authorization_code"],
          application_type: "web",
          dpop_bound_access_tokens: true,
          token_endpoint_auth_method: "private_key_jwt",
          token_endpoint_auth_signing_alg: "ES256",
        }
      : buildAtprotoLoopbackClientMetadata({ scope, redirect_uris }),
    keyset: key ? [key] : undefined,
    requestLock: requestLocalLock,
    safeFetch: writing?.safeFetch ?? oauthFetch(standIn),
    stateStore: writing ? inMemory<NodeSavedState>(true) : pendingSignIns(sql),
    sessionStore: inMemory<NodeSavedSession>(),
    ...(standIn && { allowHttp: true, plcDirectoryUrl: standIn, handleResolver: standIn }),
  }
  return new NodeOAuthClient(options as NodeOAuthClientOptions)
}

function pendingSignIns(sql: Sql) {
  return {
    async set(state: string, data: NodeSavedState) {
      await sql`delete from signins where created_at < now() - interval '1 hour'`
      await sql`insert into signins (state, data) values (${state}, ${sql.json(data as never)})`
    },
    // Reading takes it away in the same step, so that no answer works twice, whichever server gets it.
    async get(state: string) {
      const [row] = await sql<{ data: NodeSavedState }[]>`
        delete from signins where state = ${state} and created_at > now() - interval '1 hour' returning data`
      return row?.data
    },
    async del() {},
  }
}

/** A whole address at this name of the site, or its front page if a browser could take this for any other place. */
export function onThisSite(path: string, at: string): string {
  const url = URL.canParse(path, at) ? new URL(path, at) : null
  return url?.origin === at ? url.href : `${at}/`
}

/**
 * All servers have to use the same key, so it is in the database. Whichever needs it first makes it. Whatever else
 * this site asks Bluesky for, it signs with the same one (see posting.ts).
 */
export async function readKey(sql: Sql): Promise<JoseKey> {
  const read = async () => (await sql<{ value: string }[]>`select value from secrets where name = 'signin'`)[0]?.value
  const there = await read()
  if (there) return JoseKey.fromJWK(there)
  const { privateJwk } = await JoseKey.generate(["ES256"], new Date().toISOString().slice(0, 10))
  await sql`insert into secrets (name, value) values ('signin', ${JSON.stringify(privateJwk)}) on conflict do nothing`
  return JoseKey.fromJWK((await read())!)
}

function inMemory<T>(singleUse = false) {
  const map = new Map<string, T>()
  return {
    async get(key: string) {
      const value = map.get(key)
      if (singleUse) map.delete(key)
      return value
    },
    set: async (key: string, value: T) => void map.set(key, value),
    del: async (key: string) => void map.delete(key),
  }
}

/** Nobody has this handle. The library reports everything that can go wrong in the same way, and only the cause differs. */
const isUnknown = (error: unknown): boolean =>
  error instanceof OAuthResolverError && (error.cause as Error | undefined)?.name === "IdentityResolverError"

/** Some of these words come from the address, so nobody gets to write lines of their own into the log. */
const log = (what: string, error: unknown) => console.error(`${what}:`, JSON.stringify(reasonOf(error)))

/** What people type or paste: "@Alice.bsky.social", "alice", a link to a profile, invisible characters and all. */
export function toHandle(text: string): string | null {
  const plain = text
    .replace(/[\p{Cf}\s]/gu, "")
    .replace(/^(?:https?:\/\/)?(?:www\.)?bsky\.app\/profile\/([^/?#]+).*$/i, "$1")
    .replace(/^(at:\/\/|@)/i, "")
  if (/^did:(plc|web):[\w.:%-]+$/.test(plain)) return plain
  const handle = plain.toLowerCase()
  if (/^[a-z0-9-]+$/.test(handle)) return `${handle}.bsky.social`
  return /^([a-z0-9-]+\.)+[a-z][a-z0-9-]*$/.test(handle) ? handle : null
}

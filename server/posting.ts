import { AsyncLocalStorage } from "node:async_hooks"
import { randomUUID } from "node:crypto"
import { setTimeout as sleep } from "node:timers/promises"
import {
  buildAtprotoLoopbackClientMetadata,
  isExpectedSessionError,
  NodeOAuthClient,
  type NodeOAuthClientOptions,
  type NodeSavedSession,
  type NodeSavedState,
  OAuthCallbackError,
  type OAuthSession,
} from "@atproto/oauth-client-node"
import { bindFetch, createSafeFetch } from "@atproto-labs/fetch-node"
import type { Context } from "hono"
import { z } from "zod"
import type { Me } from "../shared/protocol.ts"
import type { PostingAskReply, PostingNews } from "../shared/talk.ts"
import type { Bluesky } from "./bluesky.ts"
import type { Sql } from "./db.ts"
import type { Locks } from "./lock.ts"
import { reasonOf } from "./reason.ts"
import { POST } from "./record.ts"
import { createSeal } from "./seal.ts"
import { onThisSite, readKey } from "./signin.ts"

/** Bluesky fetches this to see who asks. To Bluesky it is another site than the one that signs people in. */
export const ABOUT_POSTING = "/oauth-client-posting.json"
/** Bluesky sends people back here, whatever they have said. */
export const POSTING_WAY_BACK = "/api/posting/callback"

/** Who somebody is. Bluesky wants that in everything a site asks for. */
const WHO = "atproto"
/** Writing posts. Not changing them, not deleting them, and nothing else that somebody has there. */
export const TO_POST = `repo:${POST}?action=create`
/** Sending along the picture of a question, for the card of a post about it. */
export const TO_UPLOAD = "blob:image/png"
/**
 * All that is ever asked for. Bluesky compares it letter for letter with what the document says, so each of the three
 * is written down once, here.
 */
export const SCOPE = `${WHO} ${TO_POST} ${TO_UPLOAD}`

/** While one server writes for somebody, another one waits: at most for this long, in case the first one has died. */
const TURN = "2 minutes"
/** Whoever leaves does not wait for longer until Bluesky has heard that they took their yes back. */
const GIVE_BACK_MS = 8_000
/** Of the people who have no session left, so many at a time. */
const SWEEP_AT_ONCE = 20

const request = z.object({ back: z.string().max(2_000) })

/** The library's types spell out what such an address may look like. Whether this one will do, it checks itself. */
type WayBack = NonNullable<NonNullable<Parameters<NodeOAuthClient["authorize"]>[1]>["redirect_uri"]>
const wayBack = (at: string) => (at + POSTING_WAY_BACK) as WayBack
/** A place on somebody's own server. */
type Path = `/${string}`

/** What there is to remember while somebody is at Bluesky. */
interface Asked {
  /** Who asked. Only their own yes is kept. */
  did: string
  back: string
}

/** A while in which this server alone writes for somebody. */
export interface Turn {
  /** Asks their own server for something, in their name. Null if Bluesky has to ask them again first. */
  send: (path: Path, init: RequestInit) => Promise<Response | null>
  /** Asks their own server for something that anybody may know. */
  look: (path: Path) => Promise<Response>
  /** Whether it is still this server's turn, and for as long again. If not, nothing more may be written. */
  still: () => Promise<boolean>
}

export interface PostingOptions {
  sql: Sql
  bluesky: Pick<Bluesky, "standIn">
  /** Where people find the site. Only there can anybody write: to Bluesky, each other name would be another site. */
  origin: () => string
  /** 32 bytes that are not in the database (POSTING_KEY). What is kept there is sealed with them. */
  key: Uint8Array
  locks: Pick<Locks, "hold">
  /** How long Bluesky gets to answer. It is slow at times, and a post that is cut off may be there all the same. */
  patienceMs?: number
  /** How long whoever leaves waits for Bluesky to hear of it. A test has less time than that. */
  giveBackMs?: number
}

/** New tokens came for a yes that was taken back while they were on their way. */
class TakenBack extends Error {}

/**
 * Whether what was kept for somebody is over. The library says so in its own ways, and when new tokens found nothing
 * to be kept for, it has given them back to Bluesky and says that it could not store them.
 */
const isOver = (error: unknown): boolean =>
  isExpectedSessionError(error) ||
  (error instanceof AggregateError && error.errors.some((each) => each instanceof TakenBack))

export type Posting = ReturnType<typeof createPosting>

/**
 * Writing posts for people on Bluesky. Signing in does not allow that, so whoever wants to write from here is sent
 * to Bluesky once more, and says yes to a second site there: "Cohere (posting)", which asks for nothing but to create
 * posts and to upload the picture that goes with one. That yes is kept here, sealed, one for each person, until they
 * take it back.
 */
export function createPosting(options: PostingOptions) {
  const { sql, bluesky, origin, key, locks, patienceMs = 30_000, giveBackMs = GIVE_BACK_MS } = options
  const { standIn } = bluesky
  const seal = createSeal(key)
  // The same care as for signing in, but more patience: here it is not about who somebody is, but about whether
  // something of theirs got written.
  const careful = createSafeFetch({
    ssrfProtection: !standIn,
    allowImplicitRedirect: true,
    allowCustomPort: true,
    timeout: patienceMs,
    responseMaxSize: 512 * 1024,
  })
  // To the library, a TypeError while it fetches somebody's tokens means that what is kept for them is broken, and it
  // throws that away. But a connection that breaks is a TypeError to Node as well, and says nothing about what is
  // kept. Bound like this, such a failure is an error of another kind, which is what the library counts on.
  const safeFetch = bindFetch(careful)
  /** Set while somebody comes back from Bluesky with a yes. Only then is there anything new to keep. */
  const arriving = new AsyncLocalStorage<true>()

  /** Making it takes the database, so it waits for the first who needs it. If it fails, the next one tries. */
  const made = new Map<string, Promise<NodeOAuthClient>>()
  function client(at = origin()): Promise<NodeOAuthClient> {
    const there = made.get(at)
    if (there) return there
    const one = createClient(at).catch((error) => {
      made.delete(at)
      throw error
    })
    made.set(at, one)
    return one
  }

  async function createClient(at: string): Promise<NodeOAuthClient> {
    const signing = at.startsWith("https:") ? await readKey(sql) : null
    const redirect_uris: [WayBack] = [wayBack(at)]
    const options = {
      clientMetadata: signing
        ? {
            client_id: at + ABOUT_POSTING,
            client_name: "Cohere (posting)",
            client_uri: at,
            policy_uri: `${at}/privacy`,
            redirect_uris,
            scope: SCOPE,
            response_types: ["code"],
            // With the second one, the yes lasts for longer than an hour.
            grant_types: ["authorization_code", "refresh_token"],
            application_type: "web",
            dpop_bound_access_tokens: true,
            token_endpoint_auth_method: "private_key_jwt",
            token_endpoint_auth_signing_alg: "ES256",
          }
        : buildAtprotoLoopbackClientMetadata({ scope: SCOPE, redirect_uris }),
      keyset: signing ? [signing] : undefined,
      // What Bluesky hands out to come back with works once. Two servers that used it at the same moment would lose it.
      requestLock: locks.hold,
      safeFetch,
      stateStore: {
        async set(state: string, data: NodeSavedState) {
          await sql`delete from posting_asks where created_at < now() - interval '1 hour'`
          const sealed = seal.seal(JSON.stringify(data), state)
          const who = toAsked(data.appState)?.did ?? null
          await sql`insert into posting_asks (state, did, sealed) values (${state}, ${who}, ${sealed})`
        },
        // Reading takes it away in the same step, so that no answer works twice, whichever server gets it.
        async get(state: string) {
          const [row] = await sql<{ sealed: Buffer }[]>`
            delete from posting_asks where state = ${state} and created_at > now() - interval '1 hour'
            returning sealed`
          const data = row && seal.open(row.sealed, state)
          return data ? (JSON.parse(data) as NodeSavedState) : undefined
        },
        async del() {},
      },
      // Every call reads the database: another server may have been given new tokens a moment ago.
      sessionStore: {
        get: read,
        async set(did: string, session: NodeSavedSession) {
          const sealed = seal.seal(JSON.stringify(session), did)
          if (arriving.getStore()) {
            await sql`
              insert into posting (did, sealed) values (${did}, ${sealed})
              on conflict (did) do update set sealed = excluded.sealed`
            return
          }
          // New tokens for a yes that is kept here. If it is not kept any more, they said stop while the tokens were
          // on their way, and their yes must not come back with them. The library gives them back to Bluesky then.
          const kept = await sql`update posting set sealed = ${sealed} where did = ${did}`
          if (kept.count === 0) throw new TakenBack("What these tokens are for was taken back")
        },
        async del(did: string) {
          await sql`delete from posting where did = ${did}`
        },
      },
      ...(standIn && { allowHttp: true, plcDirectoryUrl: standIn, handleResolver: standIn }),
    }
    return new NodeOAuthClient(options as NodeOAuthClientOptions)
  }

  /** What is kept for somebody. One that does not open, like after a change of the key, is as good as none, and goes. */
  async function read(did: string): Promise<NodeSavedSession | undefined> {
    const [row] = await sql<{ sealed: Buffer }[]>`select sealed from posting where did = ${did}`
    if (!row) return undefined
    const session = seal.open(row.sealed, did)
    if (session !== null) return JSON.parse(session) as NodeSavedSession
    await sql`delete from posting where did = ${did} and sealed = ${row.sealed}`
    return undefined
  }

  /** What it takes to write for somebody. Null if Bluesky has to ask them first, or again. */
  async function restore(did: string): Promise<OAuthSession | null> {
    try {
      return await (await client()).restore(did)
    } catch (error) {
      // The library has thrown away what was kept: it has run out, or they have taken it back, there or here.
      if (isOver(error)) return null
      throw error
    }
  }

  /**
   * Their yes is over, here and at Bluesky. If Bluesky does not hear of it, what was kept is gone all the same, and
   * with it the only way to use what Bluesky still holds.
   */
  async function revoke(did: string): Promise<void> {
    // Whoever is on their way to Bluesky right now finds nothing to come back to.
    await sql`delete from posting_asks where did = ${did}`
    const [kept] = await sql`select from posting where did = ${did}`
    if (!kept) return
    const told = (async () => (await client()).revoke(did))().catch((error) =>
      log("A permission to post could not be given back", error),
    )
    await Promise.race([told, sleep(giveBackMs, undefined, { ref: false })])
    // If another server is fetching new tokens for them at this moment, it finds nothing to keep them for.
    await sql`delete from posting where did = ${did}`
  }

  /** What has become of a yes: whether it is the one that was asked for, by whoever is here now. */
  async function judge(session: OAuthSession, asked: Asked | null, me: Me | null): Promise<PostingNews> {
    if (!me || !asked) return "failed"
    if (session.did !== me.did) return "other-account"
    // Somebody else has asked for it, and this is only where it ended.
    if (asked.did !== me.did) return "failed"
    // A server that does not know these permissions leaves them out, and says yes to the rest.
    const granted = (await session.getTokenInfo(false)).scope.split(" ")
    return [TO_POST, TO_UPLOAD].every((each) => granted.includes(each)) ? "ready" : "failed"
  }

  const goTo = (c: Context, back: string, news?: PostingNews) => {
    const url = new URL(back)
    url.searchParams.delete("posting")
    if (news) url.searchParams.set("posting", news)
    return c.redirect(url.href, 303)
  }

  return {
    /** What Bluesky reads about who is asking. In development it cannot look, and everything is in the address. */
    async describe(c: Context): Promise<Response> {
      if (!origin().startsWith("https:")) return c.notFound()
      c.header("Cache-Control", "public, max-age=300")
      return c.json((await client()).clientMetadata)
    },

    /** Whether their yes is kept here. That it still holds at Bluesky shows when it is used. */
    has: async (did: string): Promise<boolean> => (await read(did)) !== undefined,

    /** A page asks where to go to say yes, and then goes there. */
    async ask(c: Context, me: Me): Promise<Response> {
      const parsed = request.safeParse(await c.req.json().catch(() => null))
      if (!parsed.success) return c.json({ error: "invalid" }, 400)
      const at = origin()
      const asked: Asked = { did: me.did, back: onThisSite(parsed.data.back, at) }
      try {
        // Bluesky is told who is asking, and shows them that account. But it is only what they come back with that counts.
        const url = await (await client(at)).authorize(me.did, {
          scope: SCOPE,
          redirect_uri: wayBack(at),
          state: JSON.stringify(asked),
          signal: AbortSignal.timeout(10_000),
        })
        return c.json({ url: url.href } satisfies PostingAskReply)
      } catch (error) {
        log("Bluesky could not be asked for the permission to post", error)
        return c.json({ problem: "unreachable" } satisfies PostingAskReply)
      }
    },

    /**
     * Somebody comes back from Bluesky, one way or another. It is a page to them, so it always leads to one. `me` is
     * whoever is signed in in this browser. Their yes is kept if it is theirs: they asked for it, they gave it, and it
     * covers what is needed. Anything else is given back at once.
     */
    async finish(c: Context, me: Me | null): Promise<Response> {
      const at = origin()
      const home = `${at}/`
      c.header("Cache-Control", "no-store")
      try {
        const params = new URL(c.req.url).searchParams
        const arrival = async () => (await client(at)).callback(params, { redirect_uri: wayBack(at) })
        const { session, state } = await arriving.run(true, arrival)
        const asked = toAsked(state)
        const news = await judge(session, asked, me).catch((error): PostingNews => {
          log("A permission to post could not be looked at", error)
          return "failed"
        })
        if (news !== "ready") {
          await session.signOut().catch((error) => log("A permission to post could not be given back", error))
          await sql`delete from posting where did = ${session.did}`
        }
        return goTo(c, asked?.back ?? home, news)
      } catch (error) {
        const reply = error instanceof OAuthCallbackError ? error : null
        // It has worked before, and they have only gone back to it, or loaded it again.
        if (!reply?.state && me && (await read(me.did).catch(() => undefined))) return goTo(c, home)
        const back = toAsked(reply?.state)?.back ?? home
        if (reply?.params.get("error") === "access_denied") return goTo(c, back, "cancelled")
        log("Asking for the permission to post failed", error)
        return goTo(c, back, "failed")
      }
    },

    revoke,

    /**
     * Does something in somebody's name, as the only one who does so right now, on any server. Two that write for the
     * same person at once could not both count what that person has written, and might both ask Bluesky for new
     * tokens in the middle of it. "ask" if Bluesky has to ask them first, "busy" if another one is at it.
     */
    async turn<T>(did: string, work: (turn: Turn) => Promise<T>): Promise<T | "ask" | "busy"> {
      const mine = randomUUID()
      const take = async (): Promise<boolean> => {
        const taken = await sql`
          update posting set busy = ${mine}, busy_until = now() + ${TURN}::interval
          where did = ${did} and (busy = ${mine} or busy_until is null or busy_until < now())`
        return taken.count > 0
      }
      if (!(await take())) return (await read(did)) ? "busy" : "ask"
      try {
        const session = await restore(did)
        if (!session) return "ask"
        // Their own server. Bluesky says which one it is together with the yes.
        const { aud } = await session.getTokenInfo(false)
        return await work({
          still: take,
          async send(path, init) {
            try {
              return await session.fetchHandler(path, init)
            } catch (error) {
              if (isOver(error)) return null
              throw error
            }
          },
          look: (path) => safeFetch(new URL(path, aud)),
        })
      } catch (error) {
        // What was kept is of no use any more, and the library has thrown it away.
        if (isOver(error)) return "ask"
        throw error
      } finally {
        await sql`update posting set busy = null, busy_until = null where did = ${did} and busy = ${mine}`.catch(
          () => {},
        )
      }
    },

    /**
     * Tidies up. Whoever has no session left cannot write from here any more, and cannot take their yes back either,
     * so it is given back for them. And what was only kept for a while has had its time.
     */
    async sweep(): Promise<void> {
      await tidyUp(sql)
      const left = await sql<{ did: string }[]>`
        select p.did from posting p
        where not exists (select from sessions s join users u on u.id = s.user_id where u.did = p.did)
        order by p.kept_at limit ${SWEEP_AT_ONCE}`
      for (const { did } of left) await revoke(did)
    },
  }
}

/**
 * What was only kept for a while has had its time: who was on their way to Bluesky, and the notes of which posts were
 * written from here, which are there for as long as a page may send one again. None of this takes the key, so it also
 * goes on where nobody can write any more.
 */
export async function tidyUp(sql: Sql): Promise<void> {
  await sql`delete from posting_asks where created_at < now() - interval '1 hour'`
  await sql`delete from written where created_at < now() - interval '1 day'`
}

/**
 * The same where there is no key. Nothing can be given back to Bluesky there, and nobody can use what is kept, so it
 * waits for the day that the key is back. But whoever is no longer here leaves nothing behind, locked or not.
 */
export async function tidyUpWithoutKey(sql: Sql): Promise<void> {
  await tidyUp(sql)
  await sql`delete from posting where not exists (select from users where users.did = posting.did)`
}

/** Somebody deletes everything here, and there is no key to give their yes back with. It goes all the same. */
export async function dropKept(sql: Sql, did: string): Promise<void> {
  await sql`delete from posting_asks where did = ${did}`
  await sql`delete from posting where did = ${did}`
}

function toAsked(state: string | null | undefined): Asked | null {
  try {
    const { did, back } = JSON.parse(state ?? "") as Partial<Asked>
    return typeof did === "string" && typeof back === "string" ? { did, back } : null
  } catch {
    return null
  }
}

/** Some of these words come from the address, so nobody gets to write lines of their own into the log. */
const log = (what: string, error: unknown) => console.error(`${what}:`, JSON.stringify(reasonOf(error)))

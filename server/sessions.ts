import { createHash, randomBytes } from "node:crypto"
import type { Context } from "hono"
import { deleteCookie, getCookie, setCookie } from "hono/cookie"
import { type Me, WHO_COOKIE, WHO_HEADER, whoIs } from "../shared/protocol.ts"
import type { Sql } from "./db.ts"

/** As long as browsers keep a cookie at all. */
const KEEP = 400 * 24 * 60 * 60

const hash = (text: string) => createHash("sha256").update(text).digest("hex")
/**
 * What is kept of a token. One that was given out under another name of the site is kept together with that name,
 * so it is good there and nowhere else. If such a name ever leads to somebody else's server, what browsers send
 * there is of no use here.
 */
const kept = (token: string, name: string | null) => hash(name === null ? token : `${token} ${name}`)

export type Sessions = ReturnType<typeof createSessions>

/**
 * Who is this? Whoever signs in with Bluesky gets a cookie with a long random token in it, and that is the
 * only proof there is. No page can read it, and the server keeps nothing but a hash.
 *
 * The second cookie says who that is, for the page to read. The page sends it back with everything it asks
 * for, and here the two are compared (see WHO_HEADER).
 *
 * `otherName` says under which other name of the site a request has come, or null at its own address.
 */
export function createSessions(
  sql: Sql,
  isSecure: (c: Context) => boolean,
  otherName: (c: Context) => string | null = () => null,
) {
  /**
   * All that can be kept of the token of this request. Under another name, one from the time when that was the
   * site's own name is good as well: it was given out there, and whoever has it may have answers to send.
   */
  const keptOf = (c: Context, token: string): string[] => {
    const name = otherName(c)
    return name === null ? [kept(token, null)] : [kept(token, name), kept(token, null)]
  }

  /** With this beginning, no other site next to this one can set it. Browsers insist on https for that. */
  const nameFor = (c: Context) => (isSecure(c) ? "__Host-session" : "session")

  function setCookies(c: Context, token: string, who: string): void {
    const options = { path: "/", secure: isSecure(c), sameSite: "Lax", maxAge: KEEP } as const
    setCookie(c, nameFor(c), token, { ...options, httpOnly: true })
    setCookie(c, WHO_COOKIE, who, options)
  }
  function clearCookies(c: Context): void {
    for (const name of [nameFor(c), WHO_COOKIE]) deleteCookie(c, name, { path: "/", secure: isSecure(c) })
  }

  /** Whoever is signed in, going by the session alone. */
  async function find(c: Context): Promise<Me | null> {
    const token = getCookie(c, nameFor(c))
    if (!token) return null
    const [row] = await sql<(Me & { stale: boolean; session: string })[]>`
      select u.id::text, u.did, coalesce(u.handle, u.did) as handle, u.name, u.avatar,
             s.seen_at < now() - interval '1 day' as stale, s.token_hash as session
      from sessions s join users u on u.id = s.user_id where s.token_hash = any(${keptOf(c, token)}::text[])`
    if (!row) return null
    const { stale, session, ...me } = row
    // Browsers drop a cookie some time after it was last set, however often it has been used since.
    if (stale) await sql`update sessions set seen_at = now() where token_hash = ${session}`
    // Without the second cookie the page would think that nobody is signed in, and load again and again.
    if (stale || getCookie(c, WHO_COOKIE) !== whoIs(me)) setCookies(c, token, whoIs(me))
    return me
  }

  /**
   * The same for a page that says whom it belongs to, or null if both agree that it is nobody. If they do
   * not agree, this is the reply, and nothing else may happen: 403 to load again, 401 to sign in again, and
   * 410 if they have deleted everything and this page has yet to do the same.
   */
  async function check(c: Context): Promise<Me | null | Response> {
    const me = await find(c)
    const page = c.req.header(WHO_HEADER)
    if (me) {
      if (page === whoIs(me)) return me
      return page?.startsWith(`${me.did}#`)
        ? c.json({ error: "forgotten" }, 410)
        : c.json({ error: "somebody else" }, 403)
    }
    if (!page) return null
    clearCookies(c)
    const [forgotten] = await sql`select from forgotten where key_hash = ${hash(page)}`
    return forgotten ? c.json({ error: "forgotten" }, 410) : signedOut(c)
  }

  /** Ends the session of this browser. Returns who it was, if that was the last one they had anywhere. */
  const drop = async (c: Context): Promise<string | null> => {
    const token = getCookie(c, nameFor(c))
    if (!token) return null
    // What is deleted here is still there for the rest of the statement, so it is told apart by what is kept of it.
    const mine = keptOf(c, token)
    const [left] = await sql<{ did: string }[]>`
      with gone as (delete from sessions where token_hash = any(${mine}::text[]) returning user_id)
      select u.did from gone join users u on u.id = gone.user_id
      where not exists (
        select from sessions s where s.user_id = gone.user_id and s.token_hash <> all(${mine}::text[]))
      limit 1`
    return left?.did ?? null
  }

  return {
    find,
    check,

    /** Binds an extra permission to the browser that asked for it. Always check the session separately. */
    binding(c: Context): string | null {
      const token = getCookie(c, nameFor(c))
      return token ? kept(token, otherName(c)) : null
    },

    /** They have proved who they are. From now on this browser is theirs, whoever had it before. */
    async start(c: Context, me: Pick<Me, "did" | "id">): Promise<void> {
      await drop(c)
      const token = randomBytes(32).toString("base64url")
      await sql`insert into sessions (token_hash, user_id) values (${kept(token, otherName(c))}, ${me.id}::bigint)`
      setCookies(c, token, whoIs(me))
    },

    /** Says who has left, if they are signed in nowhere else: what was kept for all of their browsers can go now. */
    async end(c: Context): Promise<string | null> {
      const left = await drop(c)
      clearCookies(c)
      return left
    },
  }
}

export const signedOut = (c: Context) => c.json({ error: "signed out" }, 401)

import { setTimeout as sleep } from "node:timers/promises"
import { type Bluesky, POSTS_AT_ONCE, type Posted } from "./bluesky.ts"
import type { Sql, Transaction } from "./db.ts"
import { reasonOf } from "./reason.ts"
import { answeredBy, isPost, linksIn, questionsIn, quotedBy, writtenAt } from "./record.ts"
import { type Heard, listen } from "./stream.ts"

/** For each author. It is enough for a lively evening, and not for filling the site. */
const MOST_A_DAY = 50
/** For so long nobody asks Bluesky again what a post says. Whoever deletes one does not have to wait: see `take`. */
const REMEMBER_MS = 60_000
const MOST_REMEMBERED = 5_000
/** How often to write down how far we have listened. */
const NOTE_MS = 10_000
const MOST_REST_MS = 60_000

export interface Seen {
  /** What they say, except for those that Bluesky does not show to everybody. */
  posts: Map<string, Posted>
  /** Bluesky has not said anything about these. */
  unknown: Set<string>
}

export interface TalkOptions {
  sql: Sql
  bluesky: Pick<Bluesky, "posts" | "streams" | "standIn">
  /** Where people find the site. A post is about a question if it links to its page there. */
  origin: () => string
  noteMs?: number
  retryMs?: number
}

export type Talk = ReturnType<typeof createTalk>

/**
 * Keeps track of where people talk about the questions on Bluesky. It listens to everything that is posted there, and
 * makes a note of whatever links to a question here, or answers or quotes such a post. Nobody hears of one before
 * Bluesky shows it, so what nobody gets to see there does not count here either.
 */
export function createTalk({ sql, bluesky, origin, noteMs = NOTE_MS, retryMs = 1_000 }: TalkOptions) {
  const stop = new AbortController()
  const host = () => new URL(origin()).host
  /** The addresses of all posts that we have a note of. Out of a hundred that come in, hardly one is about them. */
  const known = new Set<string>()
  /** The oldest come first, because every one is put in at the end. */
  const remembered = new Map<string, { post: Promise<Posted | null>; until: number }>()
  /** What has been heard is written down in the same order. */
  let writing: Promise<unknown> = Promise.resolve()

  const log = (what: string, error: unknown) => {
    if (!stop.signal.aborted) console.error(`${what}:`, reasonOf(error))
  }

  // ---------------------------------------------------------------- what they say

  /** What these posts say, as Bluesky has it now, or has had it within the last minute. */
  async function look(uris: string[], { fresh = false, tries = 1 } = {}): Promise<Seen> {
    const now = Date.now()
    const open = uris.filter((uri) => fresh || (remembered.get(uri)?.until ?? 0) <= now)
    for (let i = 0; i < open.length; i += POSTS_AT_ONCE) {
      const some = open.slice(i, i + POSTS_AT_ONCE)
      const reply = bluesky.posts(some, { tries, signal: AbortSignal.any([stop.signal, AbortSignal.timeout(8_000)]) })
      for (const uri of some) {
        const entry = { post: reply.then((posts) => posts.get(uri) ?? null), until: now + REMEMBER_MS }
        remembered.delete(uri)
        remembered.set(uri, entry)
        // The next one who wants to know asks again.
        entry.post.catch(() => remembered.get(uri) === entry && remembered.delete(uri))
      }
    }
    const replies = uris.map((uri) => [uri, remembered.get(uri)!.post] as const)
    for (const [uri, { until }] of remembered) {
      if (until > now && remembered.size <= MOST_REMEMBERED) break
      remembered.delete(uri)
    }
    const seen: Seen = { posts: new Map(), unknown: new Set() }
    for (const [uri, reply] of replies) {
      const post = await reply.catch(() => undefined)
      if (post === undefined) seen.unknown.add(uri)
      // If it is here for nothing but a quote, and whoever has been quoted does not want that, it goes.
      else if (post && !(post.torn && questionsIn(post.links, host()).length === 0)) seen.posts.set(uri, post)
    }
    return seen
  }

  /**
   * Makes a note of whether Bluesky shows these. As long as it does not, they count nowhere here. It can take a moment
   * until it shows a new one, so that is looked at again soon, and then less and less often.
   */
  async function settle(uris: string[], { posts, unknown }: Seen): Promise<void> {
    const certain = uris.filter((uri) => !unknown.has(uri)).sort()
    if (certain.length === 0) return
    const there = certain.map((uri) => posts.has(uri))
    await sql`
      with
        each as (select * from unnest(${certain}::text[], ${there}::boolean[]) as each (uri, there)),
        mine as (
          select question_id, uri, there from posts join each using (uri) order by question_id, uri for update of posts
        )
      update posts set
        away_since = case when not there then coalesce(away_since, now()) end,
        look_at = now() + case when there then interval '1 day'
          else least(interval '1 day', greatest(interval '1 second', now() - coalesce(away_since, now()))) end
      from mine where posts.question_id = mine.question_id and posts.uri = mine.uri`
    if (!there.includes(false)) return
    wake()
    await sql.begin((tx) => remove(tx, tx`uri = any(${certain}::text[]) and away_since < now() - interval '30 days'`))
  }

  /** One after the other, and in the order in which everybody goes through them, so that nobody gets stuck. */
  async function remove(tx: Transaction, which: ReturnType<Transaction>): Promise<void> {
    const posts = await tx<{ question: string; uri: string }[]>`
      select question_id as question, uri from posts where ${which} order by question_id, uri for update`
    for (const { question, uri } of posts) await tx`delete from posts where question_id = ${question} and uri = ${uri}`
  }

  /** Looks at the next posts whose turn it is. Returns after how many milliseconds it is the turn of another one. */
  async function lookAfterSome(): Promise<number> {
    // Another server leaves them alone for a minute, in case this one does not get any further.
    const claimed = await sql<{ uri: string }[]>`
      update posts set look_at = now() + interval '1 minute'
      where (question_id, uri) in (
        select question_id, uri from posts where look_at <= now()
        order by look_at limit ${POSTS_AT_ONCE} for update skip locked)
      returning uri`
    const uris = [...new Set(claimed.map(({ uri }) => uri))]
    if (uris.length > 0) {
      const seen = await look(uris, { fresh: true })
      await settle(uris, seen)
      if (seen.unknown.size > 0) {
        await sql`update posts set look_at = now() where uri = any(${[...seen.unknown]}::text[]) and look_at > now()`
        return retryMs * 10
      }
    }
    const [next] = await sql<{ ms: number | null }[]>`
      select (extract(epoch from min(look_at)) - extract(epoch from now()))::float8 * 1000 as ms from posts`
    return next!.ms ?? MOST_REST_MS
  }

  let isAwake = false
  let ring = () => {}
  /** There is a new one, so do not rest any longer, or at all. */
  function wake(): void {
    isAwake = true
    ring()
  }
  async function rest(ms: number): Promise<void> {
    if (!isAwake) {
      await new Promise<void>((done) => {
        const timer = setTimeout(done, ms)
        ring = () => {
          clearTimeout(timer)
          done()
        }
      })
    }
    isAwake = false
  }

  async function lookAfterAll(): Promise<void> {
    while (!stop.signal.aborted) {
      const next = await lookAfterSome().catch((error) => {
        log("Could not look after what people say on Bluesky", error)
        return retryMs * 10
      })
      if (!stop.signal.aborted) await rest(Math.min(MOST_REST_MS, Math.max(retryMs / 10, next)))
    }
  }

  // ---------------------------------------------------------------- where they are

  /** Has to be quick, because everything that anybody posts comes through here. */
  function hear(post: Heard): void {
    const { uri, what, record } = post
    if (!known.has(uri)) {
      if (what === "delete" || !record || !isPost(uri)) return
      const isAnswer = [answeredBy(record), quotedBy(record)].some((other) => other !== null && known.has(other))
      if (!isAnswer && questionsIn(linksIn(record), host()).length === 0) return
      known.add(uri)
    }
    if (what === "delete") known.delete(uri)
    writing = writing.then(() => insist(() => take(post)))
  }

  /**
   * The database can be away for a while, and until it is back nothing gets lost. But if it is there and says no, it
   * says so each time. Null if it did not work out.
   */
  async function insist<T>(work: () => Promise<T>): Promise<T | null> {
    for (let tries = 1; !stop.signal.aborted; tries++) {
      try {
        return await work()
      } catch (error) {
        const isNo = (error as Error).name === "PostgresError" && tries >= 5
        if (isNo || tries === 1) log("Could not make a note of what is on Bluesky", error)
        if (isNo) return null
        await sleep(Math.min(MOST_REST_MS, retryMs * 2 ** tries), undefined, { signal: stop.signal }).catch(() => {})
      }
    }
    return null
  }

  async function take({ uri, did, what, record, at }: Heard): Promise<void> {
    remembered.delete(uri)
    if (what === "delete" || !record) {
      await sql.begin((tx) => remove(tx, tx`uri = ${uri}`))
      return
    }
    const questions = questionsIn(linksIn(record), host())
    const [answered, quoted] = [answeredBy(record), quotedBy(record)]
    const times = [new Date(writtenAt(record, at)), new Date(at)] as const
    await sql.begin(async (tx) => {
      // Somebody may be kept out right now: see settlePost. Either that is done by now, or it waits for this.
      await tx`lock table kept_out in share mode`
      if (what === "update") await takeBack(tx, uri, questions, quoted)
      // An answer belongs to the thread that it is in, even if it has a link as well.
      await tx`
        insert into posts (question_id, uri, author, root, posted_at, heard_at)
        select question_id, ${uri}, ${did}, coalesce(root, uri), ${times[0]}, ${times[1]} from posts
        where uri = ${answered} and status <> 'hidden' and ${isWelcome(tx, did, times[1])}
        on conflict do nothing`
      await tx`
        insert into posts (question_id, uri, author, posted_at, heard_at)
        select id, ${uri}, ${did}, ${times[0]}, ${times[1]} from questions
        where status = 'live' and ${isWelcome(tx, did, times[1])}
          and (id = any(${questions}::text[])
            or id in (select question_id from posts where uri = ${quoted} and status <> 'hidden'))
        on conflict do nothing`
    })
    wake()
  }

  /** What it says now can be about something else, and whatever an owner has said was about what it said before. */
  async function takeBack(tx: Transaction, uri: string, questions: string[], quoted: string | null): Promise<void> {
    await tx`select from posts where uri = ${uri} order by question_id for update`
    await remove(
      tx,
      tx`uri = ${uri} and root is null and question_id <> all(${questions}::text[])
        and question_id not in (select question_id from posts where uri = ${quoted})`,
    )
    await tx`update posts set kept = false, look_at = now() where uri = ${uri}`
  }

  const isWelcome = (tx: Transaction, did: string, at: Date) => tx`
    not exists (select from kept_out where did = ${did})
    and (select count(*) from posts where author = ${did} and heard_at > ${at}::timestamptz - interval '1 day')
      < ${MOST_A_DAY}`

  async function listenToAll(): Promise<void> {
    const before = await insist(async () => {
      // In this order. Whatever another server writes down in between comes in here once more.
      const [last] = await sql<{ until: Date }[]>`select until from heard`
      for (const { uri } of await sql<{ uri: string }[]>`select distinct uri from posts`) known.add(uri)
      return { until: last?.until.getTime() ?? null }
    })
    if (!before || stop.signal.aborted) return

    const stream = listen({
      streams: bluesky.streams,
      from: before.until,
      hear,
      log: (line) => console.log(line),
      retryMs,
      // Where somebody only plays Bluesky, it can be quiet for a long time.
      ...(bluesky.standIn && { silenceMs: 2 ** 30 }),
    })
    let noted = before.until
    const note = async () => {
      const { until } = stream
      await writing
      if (until === null || until === noted) return
      await sql`
        insert into heard (until) values (${new Date(until)})
        on conflict (id) do update set until = greatest(heard.until, excluded.until)`
      noted = until
    }
    while (!stop.signal.aborted) {
      await sleep(noteMs, undefined, { signal: stop.signal }).catch(() => {})
      if (!stop.signal.aborted) await note().catch((error) => log("Could not note how far we have listened", error))
    }
    await stream.close()
  }

  let work: Promise<unknown> | undefined
  return {
    look,
    settle,
    /** Does all of this from now on, and on its own. */
    start(): void {
      work ??= Promise.all([listenToAll(), lookAfterAll()])
    },
    async close(): Promise<void> {
      stop.abort()
      wake()
      await work
      await writing
    },
  }
}

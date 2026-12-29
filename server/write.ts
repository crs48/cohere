import { setTimeout as sleep } from "node:timers/promises"
import type { Me } from "../shared/protocol.ts"
import type { WriteProblem, WriteRequest } from "../shared/talk.ts"
import { type Author, type Bluesky, ownPost, type Posted } from "./bluesky.ts"
import { type Blob, compose, isBlob, isLanguageTag, LARGEST_PICTURE, unfit } from "./compose.ts"
import type { Sql } from "./db.ts"
import { A_SPICY_QUESTION, ABOUT_A_QUESTION } from "./pages.ts"
import type { Card } from "./picture.ts"
import type { Pictures } from "./pictures.ts"
import type { Posting, Turn } from "./posting.ts"
import type { Blocks } from "./profiles.ts"
import { reasonOf } from "./reason.ts"
import { type Hosts, POST, type PostRecord, questionsIn, type Reference } from "./record.ts"
import { MOST_A_DAY, type Talk } from "./talk.ts"
import { newKey } from "./tid.ts"

/** How many posts somebody can write from here. It is counted in the database, so it holds on every server. */
const [A_MINUTE, AN_HOUR] = [5, 30]
/**
 * Bluesky's own pages take a moment until they show a new post. For so long, somebody can answer what they have just
 * written from here on the word of their own server alone.
 */
const OWN_WORD = "2 minutes"

/** What has become of a post that somebody wanted to write: there it is, or why not. */
export type Outcome = { post: Posted; root: string | null } | { problem: WriteProblem; wait?: number }

/**
 * The note of a post that was to be written. It is only certain to be there once it has a `cid`. What the post says
 * is not kept here: nothing that anybody says on Bluesky is.
 */
interface Kept {
  rkey: string
  cid: string | null
  root: string | null
}

export interface WriterOptions {
  sql: Sql
  bluesky: Pick<Bluesky, "posts">
  blocks: Pick<Blocks, "among">
  talk: Pick<Talk, "wrote" | "look" | "sent">
  posting: Pick<Posting, "turn" | "has" | "revoke">
  pictures: Pick<Pictures, "cardOf" | "make">
  /** Where people find the site. The card of a new thread leads to the page of its question there. */
  origin: () => string
  host: () => Hosts
  /** For how long to wait while another server writes for the same person. */
  waitMs?: number
}

export type Writer = ReturnType<typeof createWriter>

/**
 * Writes posts on Bluesky for people who have allowed that: a new thread about a question, or an answer to a post
 * that is shown here. What somebody typed is the post, and nothing is added to it.
 */
export function createWriter(options: WriterOptions) {
  const { sql, bluesky, blocks, talk, posting, pictures, origin, host, waitMs = 10_000 } = options
  const no = (problem: WriteProblem): Outcome => ({ problem })
  const addressOf = (did: string, rkey: string) => `at://${did}/${POST}/${rkey}`

  const find = async (did: string, key: string): Promise<Kept | undefined> =>
    (await sql<Kept[]>`select rkey, cid, root from written where did = ${did} and key = ${key}`)[0]

  /**
   * For how many seconds they have to wait, if they have written too much: here within a minute or an hour, or
   * anywhere on Bluesky within a day, where more would not be kept here anyway (see talk.ts). A post that may or may
   * not have been written counts, and the one that this is about does not.
   */
  async function tooMany(did: string, key: string): Promise<number | null> {
    const lately = (time: string, most: number) => sql`(
      select ceil(extract(epoch from created_at + ${time}::interval - now()))::int from written
      where did = ${did} and key <> ${key} and created_at > now() - ${time}::interval
      order by created_at desc offset ${most - 1} limit 1)`
    const [waits] = await sql<Record<"minute" | "hour" | "day", number | null>[]>`
      select ${lately("1 minute", A_MINUTE)} as minute, ${lately("1 hour", AN_HOUR)} as hour, (
        select ceil(extract(epoch from heard_at + interval '1 day' - now()))::int from posts
        where author = ${did} and heard_at > now() - interval '1 day'
        order by heard_at desc offset ${MOST_A_DAY - 1} limit 1) as day`
    const longest = Math.max(0, ...Object.values(waits!).map((wait) => wait ?? 0))
    return longest > 0 ? longest : null
  }

  /** Whether their server has this record, and what it says. It is an error if it does not tell. */
  async function probe(turn: Turn, did: string, rkey: string): Promise<{ cid: string; value: PostRecord } | null> {
    const response = await turn.look(
      `/xrpc/com.atproto.repo.getRecord?${new URLSearchParams({ repo: did, collection: POST, rkey })}`,
    )
    const body = (await response.json().catch(() => null)) as { cid?: unknown; value?: unknown; error?: unknown } | null
    if (response.ok && typeof body?.cid === "string" && body.value && typeof body.value === "object")
      return { cid: body.cid, value: body.value }
    if (response.status === 400 && body?.error === "RecordNotFound") return null
    throw new Error(`Asked whether a post is there, and the answer was ${response.status}`)
  }

  /**
   * What Bluesky says about these posts right now. One that was written from here a moment ago may not show there
   * yet. Then it is what this server has sent, for as long as it remembers that. And for a post of their own, which
   * another server may have sent, it is what their own server says.
   */
  async function fresh(turn: Turn, me: Author, uris: string[]): Promise<Map<string, Posted>> {
    const seen = await bluesky.posts(uris, { tries: 1, signal: AbortSignal.timeout(8_000) })
    for (const uri of uris.filter((uri) => !seen.has(uri))) {
      const [, did = "", rkey = ""] = uri.match(/^at:\/\/([^/]+)\/[^/]+\/([^/]+)$/) ?? []
      const said = (await talk.sent(uri)) ?? (did === me.did ? await mine(turn, me, rkey) : null)
      if (said) seen.set(uri, said)
    }
    return seen
  }

  /** A post that they have written from here a moment ago, as their own server has it. */
  async function mine(turn: Turn, me: Author, rkey: string): Promise<Posted | null> {
    const [note] = await sql`
      select from written
      where did = ${me.did} and rkey = ${rkey} and cid is not null and created_at > now() - ${OWN_WORD}::interval`
    const there = note && (await probe(turn, me.did, rkey))
    return there ? ownPost(me, addressOf(me.did, rkey), there.cid, there.value, Date.now()) : null
  }

  /**
   * What an answer has to say about the posts above it, or why it cannot be written: the post is not there for them
   * any more, or its thread is closed to them. Bluesky would take the answer in any case, and then show it to nobody.
   */
  async function above(
    turn: Turn,
    me: Author,
    question: string,
    parent: string,
  ): Promise<{ root: Reference; parent: Reference; top: string } | WriteProblem> {
    const [row] = await sql<{ author: string; top: string; topAuthor: string }[]>`
      select p.author, t.uri as top, t.author as "topAuthor"
      from posts p join posts t on t.question_id = p.question_id and t.uri = coalesce(p.root, p.uri)
      where p.question_id = ${question} and p.uri = ${parent} and p.status = 'live' and p.away_since is null
        and t.root is null and t.status = 'live' and t.away_since is null`
    if (!row) return "gone"
    const seen = await fresh(turn, me, [...new Set([parent, row.top])])
    const [answered, top] = [seen.get(parent), seen.get(row.top)]
    if (!answered?.cid || !top) return "gone"
    if (top.torn && questionsIn(top.links, host()).length === 0) return "gone"
    // An answer that does not say where its thread begins cannot be answered so that Bluesky puts it in its place.
    if (answered.parent !== null && !answered.thread) return "gone"
    const root = answered.thread ?? { uri: parent, cid: answered.cid }
    // On Bluesky a thread can begin above what begins it here. Its first post there says who may answer.
    const first =
      root.uri === parent ? answered : root.uri === row.top ? top : (await fresh(turn, me, [root.uri])).get(root.uri)
    if (!first) return "gone"

    const others = [...new Set([row.author, row.topAuthor, first.by.did])].filter((did) => did !== me.did)
    const mine = await blocks.among(me.did, others)
    if (mine.blocked.size > 0) return "closed"
    if (mine.unknown.size > 0) return "unreachable"
    if (row.author !== row.topAuthor) {
      // What one of them has written below a post of the other is shown to nobody.
      const theirs = await blocks.among(row.topAuthor, [row.author])
      if (theirs.blocked.size > 0) return "gone"
      if (theirs.unknown.size > 0) return "unreachable"
    }
    if (first.gated && first.by.did !== me.did) return "closed"
    if (first.hides.includes(parent) || top.hides.includes(parent)) return "gone"
    return { root, parent: { uri: parent, cid: answered.cid }, top: row.top }
  }

  /** The picture of the question, on their server, for the card of a post about it. A post can do without. */
  async function pictureOf(turn: Turn, question: string, card: Card): Promise<Blob | null | "ask"> {
    try {
      const picture = await pictures.make(question, card)
      if (!picture || picture.length >= LARGEST_PICTURE || !(await turn.still())) return null
      const response = await turn.send("/xrpc/com.atproto.repo.uploadBlob", {
        method: "POST",
        headers: { "Content-Type": "image/png" },
        body: picture,
      })
      if (!response) return "ask"
      const body = (await response.json().catch(() => null)) as { blob?: unknown } | null
      return response.ok && isBlob(body?.blob) ? body.blob : null
    } catch (error) {
      log("The picture for a post could not be sent along", error)
      return null
    }
  }

  /**
   * It is on Bluesky. The first time that this is certain, it is there for everybody here as well, on the word of its
   * author's server, until Bluesky has had its time to show it. That word counts once. Whoever sends the same post
   * again later gets it back, but cannot make it show here for longer than Bluesky would have it.
   */
  async function finish(author: Author, key: string, kept: Kept, cid: string, record: PostRecord): Promise<Outcome> {
    const [uri, at] = [addressOf(author.did, kept.rkey), Date.now()]
    const post = ownPost(author, uri, cid, record, at)
    const first = await sql`update written set cid = ${cid} where did = ${author.did} and key = ${key} and cid is null`
    // If this fails, it is heard from Bluesky like any other, a moment later.
    if (first.count > 0)
      await talk
        .wrote({ uri, did: author.did, what: "create", record, at }, post)
        .catch((error) => log("A post that was written could not be shown at once", error))
    return { post, root: kept.root }
  }

  interface Draft {
    question: string
    /** What is on its card. A spicy question goes without its words, because the post reaches people who never chose to see them. */
    card: Card | "spicy"
    text: string
    parent: string | null
    lang: string | null
  }

  /** The part that only one server does at a time for each person. */
  async function inTurn(turn: Turn, author: Author, key: string, draft: Draft): Promise<Outcome> {
    const { did } = author
    const { question, card, text, parent, lang } = draft
    // Somebody may have written it while this one waited for its turn, or an earlier try has left no word of how it
    // ended. Their own server knows what is there, and what it says.
    const before = await find(did, key)
    if (before) {
      const there = await probe(turn, did, before.rkey)
      if (there) return finish(author, key, before, there.cid, there.value)
      // It was written, and they have deleted it since. Sending it again does not bring it back.
      if (before.cid) return no("gone")
    }
    // Only now is it certain how many there are, since nobody else writes for them right now. And only now is it
    // certain that this one is not among them: a try that has left a note and no post does not count against itself.
    const wait = await tooMany(did, key)
    if (wait !== null) return { problem: "slow-down", wait }

    const where = parent === null ? null : await above(turn, author, question, parent)
    if (typeof where === "string") return no(where)
    const thumb = where || card === "spicy" ? null : await pictureOf(turn, question, card)
    if (thumb === "ask") return no("ask")
    const record = compose({
      text,
      lang,
      at: Date.now(),
      ...(where
        ? { above: { root: where.root, parent: where.parent } }
        : {
            card: {
              uri: `${origin()}/q/${question}`,
              title: card === "spicy" ? A_SPICY_QUESTION : card.body,
              description: ABOUT_A_QUESTION,
              ...(thumb && { thumb }),
            },
          }),
    })

    // What came before may have taken a while, or have ended their yes. Either way this server writes no more.
    if (!(await turn.still())) return no((await posting.has(did)) ? "unreachable" : "ask")
    // Written down before it is sent, and under the same key whenever it is sent again: whatever goes wrong on the
    // way, there can never be two of them.
    const [kept] = await sql<Kept[]>`
      insert into written (did, key, rkey, root) values (${did}, ${key}, ${newKey()}, ${where?.top ?? null})
      on conflict (did, key) do update set root = excluded.root
      returning rkey, cid, root`
    if (!kept) return no("unreachable")
    /** Their server has said no, and this was the first time it was asked: then there is nothing to keep in mind. */
    const forget = async () => {
      if (!before) await sql`delete from written where did = ${did} and key = ${key} and cid is null`
    }
    let response: Response | null
    try {
      response = await turn.send("/xrpc/com.atproto.repo.createRecord", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ repo: did, collection: POST, rkey: kept.rkey, record }),
      })
    } catch (error) {
      // No answer says nothing. It may be there all the same, and the next try asks first.
      log("A post was sent, and no answer came", error)
      return no("unreachable")
    }
    if (!response) {
      await forget()
      return no("ask")
    }
    const body = (await response.json().catch(() => null)) as { cid?: unknown; error?: unknown } | null
    if (response.ok)
      return typeof body?.cid === "string" ? finish(author, key, kept, body.cid, record) : no("unreachable")
    if (response.status >= 400 && response.status < 500) await forget()
    if (response.status === 401) return no((await posting.has(did)) ? "unreachable" : "ask")
    if (response.status === 403 && body?.error === "ScopeMissingError") {
      // What they have allowed does not cover this any more. Only asking them again helps.
      await posting.revoke(did)
      return no("ask")
    }
    log("A post was not taken", new Error(`${response.status} ${String(body?.error).slice(0, 100)}`))
    return no("unreachable")
  }

  return {
    /**
     * Writes a post about a question for somebody who is signed in, or an answer to `parent`. Sending the same thing
     * again, under the same `key`, never makes a second post: it leads to the one that is there.
     */
    async write(me: Me, question: string, { key, text: typed, parent, lang }: WriteRequest): Promise<Outcome> {
      const [author] = await sql<Author[]>`
        select did, coalesce(handle, did) as handle, name, avatar, private from users
        where id = ${me.id}::bigint and not exists (select from kept_out where kept_out.did = users.did)`
      if (!author) return no("off")
      const card = await pictures.cardOf(question)
      if (!card) return no("gone")
      // Half a character, as a text has it that was cut in the wrong place, is no text to Bluesky. What is left of it
      // becomes the sign for that, as it does wherever such a text is read.
      const text = typed.toWellFormed().trim()
      const wrong = unfit(text)
      if (wrong) return no(wrong)
      const before = await find(author.did, key)
      if (before?.cid) {
        // It has been written, and this is the page asking again. If Bluesky shows the post by now, or this server
        // still knows what it sent, that is the answer. If not, their own server says what there is (see inTurn).
        const uri = addressOf(author.did, before.rkey)
        const shown = (await talk.look([uri])).posts.get(uri)
        if (shown) return { post: shown, root: before.root }
      } else if (!before) {
        // Only a post that nobody has tried to write yet is counted here. One with a note may be on Bluesky although
        // nobody here knows, and then it is the answer, however much they have written since: see inTurn.
        const wait = await tooMany(author.did, key)
        if (wait !== null) return { problem: "slow-down", wait }
      }

      const draft = { question, card, text, parent: parent ?? null, lang: lang && isLanguageTag(lang) ? lang : null }
      const patience = Date.now() + waitMs
      try {
        for (;;) {
          const outcome = await posting.turn(author.did, (turn) => inTurn(turn, author, key, draft))
          if (outcome === "ask") return no("ask")
          if (outcome !== "busy") return outcome
          // Another request still writes for them, here or on another server, because Bluesky takes its time. It
          // may be about this very post. Whoever has waited this long can send the same again later, and safely.
          if (Date.now() > patience) return no("unreachable")
          await sleep(200)
        }
      } catch (error) {
        log("A post could not be written", error)
        return no("unreachable")
      }
    },
  }
}

/** Never what somebody wrote: that is theirs. */
const log = (what: string, error: unknown) => console.error(`${what}:`, JSON.stringify(reasonOf(error)))

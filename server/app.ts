import { readFileSync } from "node:fs"
import { join } from "node:path"
import { getConnInfo } from "@hono/node-server/conninfo"
import { serveStatic } from "@hono/node-server/serve-static"
import { type Context, Hono } from "hono"
import { bodyLimit } from "hono/body-limit"
import { compress } from "hono/compress"
import { getCookie } from "hono/cookie"
import { HTTPException } from "hono/http-exception"
import { secureHeaders } from "hono/secure-headers"
import type { Background, BackgroundsResponse } from "../shared/background.ts"
import { type CircleResponse, GROUPS, ORDERS, type PeopleResponse, type Profile } from "../shared/people.ts"
import { HOME_HEADER, type Me, PROTOCOL, PROTOCOL_HEADER, type SyncResponse, WHO_COOKIE } from "../shared/protocol.ts"
import type { PostingAskReply, PostingState } from "../shared/talk.ts"
import { createBackgrounds } from "./backgrounds.ts"
import { countBefore, forgetBefore, hasOldKey } from "./before.ts"
import type { Bluesky } from "./bluesky.ts"
import { createPeople, readCircle, readCircleAnswers } from "./circle.ts"
import { createConversations } from "./conversation.ts"
import type { Sql } from "./db.ts"
import { preferredEncoding } from "./encode.ts"
import { forget } from "./forget.ts"
import type { Live } from "./live.ts"
import { createPages, type Reader } from "./pages.ts"
import { createPictures, type PictureOptions } from "./pictures.ts"
import { ABOUT_POSTING, dropKept, POSTING_WAY_BACK, type Posting } from "./posting.ts"
import { createBlocks, isDid, readProfile } from "./profiles.ts"
import { createProposalApi } from "./proposal-api.ts"
import { parsePush, previousQuestions, recordVotes } from "./push.ts"
import { network, oneByOne, rateLimit } from "./ratelimit.ts"
import { reasonOf } from "./reason.ts"
import { hostsOf } from "./record.ts"
import { part, type Refresher } from "./refresh.ts"
import { createReview } from "./review.ts"
import { createSessions, signedOut } from "./sessions.ts"
import { ABOUT_US, createSignIn, WAY_BACK } from "./signin.ts"
import { pull } from "./sync.ts"
import type { Talk } from "./talk.ts"
import { createWriter } from "./write.ts"
import { createWriter as createProposalWriter, WRITER_CALLBACK, WRITER_METADATA } from "./writer.ts"

export interface AppOptions {
  sql: Sql
  live: Live
  bluesky: Bluesky
  refresher: Refresher
  talk: Pick<Talk, "look" | "settle" | "wrote" | "sent"> & Partial<Pick<Talk, "remember" | "refresh">>
  /**
   * Writes posts on Bluesky for people who have allowed that. It is made of a key that is not in the database
   * (POSTING_KEY), and without it nobody can write from here: everything else is as it would be anyway.
   */
  posting?: Posting | null
  /** The account that accepts proposals. Without one the site never asks for the access that Proposals needs. */
  proposalDid?: string
  announce?: boolean
  /**
   * Where people find the site: "https://example.com". Bluesky sends them back there, so it comes from the
   * settings. Whoever sends a request can write any address into it.
   */
  origin: () => string
  /**
   * Other addresses that lead here, like "https://www.example.com" or the one the site had before. Whoever asks
   * for a page there is sent on to `origin`, and a link to a question there counts like one to the site itself.
   * Whoever signs in there comes back there, so these come from the settings as well, and for the same reason.
   */
  others?: readonly string[]
  /** The folder with the built website. Left out in development, where Vite serves it. */
  site?: string
  /** Older servers also accepted private submissions. Only the compatibility tests supply one. */
  legacy?: { review: boolean; submit: typeof previousQuestions }
  /** If set, only these signed-in accounts can review. */
  reviewerDids?: ReadonlySet<string>
  /** For sites without named reviewers. */
  reviewKey?: string | null
  /** Believe X-Real-IP and X-Forwarded-Proto. Only right behind a proxy that always sets them. */
  behindProxy?: boolean
  /** An email address to show with every question. */
  contact?: string | null
  /** Turns the drawing of a question into a picture. Tests have their own. */
  renderPicture?: PictureOptions["render"]
}

/** Everything at once is more work for the server than a few changes, so it counts for this many requests. */
const EVERYTHING = 5

/** Fetches the page again. If that does not help, twice more, a little later each time. */
const RELOAD = `const tried = Number(sessionStorage.getItem(import.meta.url))
sessionStorage.setItem(import.meta.url, tried + 1)
if (tried < 3) setTimeout(() => location.reload(), tried * 1000)
`

export function createApp(options: AppOptions) {
  const { sql, live, bluesky, refresher, talk, origin, site } = options
  const { review = true, submit = previousQuestions } = options.legacy ?? {}
  const { reviewKey = null, behindProxy = false, contact = null } = options
  const { posting = null } = options
  const { reviewerDids } = options
  const canReview = reviewerDids?.size ? (me: Me | null) => !!me && reviewerDids.has(me.did) : undefined
  /** The other names of the site, and the whole address that goes with each. */
  const names = new Map((options.others ?? []).map((other) => [new URL(other).host, new URL(other).origin]))
  const others = [...names.keys()]
  const app = new Hono()

  // Generous, because everybody at a conference can share one address. A browser that is turned
  // away tries again by itself, and nothing anybody answered is lost.
  const work = rateLimit({ burst: 2_000, perSecond: 200 })
  const answers = rateLimit({ burst: 10_000, perSecond: 200 })
  const newPeople = rateLimit({ burst: 500, perSecond: 500 / 3600 })
  const signIns = rateLimit({ burst: 30, perSecond: 30 / 600 })
  // For each person. Bluesky is asked every time, and nobody has to say yes that often.
  const askings = rateLimit({ burst: 10, perSecond: 10 / 600 })
  // For each person, not for each address. Enough to look at everybody you know, but not at everybody there is.
  const profiles = rateLimit({ burst: 100, perSecond: 12 / 3600 })
  // Making a picture keeps the server from everything else for a moment, and it only makes so many (see pictures.ts).
  // No address gets more than half of them. A picture that is there already costs nothing.
  /** The pictures that link previews show: the one of the site, and the one of each question. */
  const SHOWN_ELSEWHERE = /^\/(og|q\/[\w-]{1,64})\.png$/
  const newPictures = rateLimit({ burst: 20, perSecond: 2 })
  // Somebody with thousands of people around them keeps the database busy for a while. Their tabs wait for each other.
  const inTurn = oneByOne(10)

  const caller = (c: Context): string => {
    const forwarded = behindProxy ? c.req.header("x-real-ip") : undefined
    const ip = forwarded ?? (c.env?.incoming ? getConnInfo(c).remote.address : undefined)
    return ip ? network(ip) : "unknown"
  }
  const isSecure = (c: Context): boolean =>
    (behindProxy ? c.req.header("x-forwarded-proto") : undefined)?.startsWith("https") ??
    new URL(c.req.url).protocol === "https:"
  const slowDown = (c: Context, seconds = 10) => {
    c.header("Retry-After", String(seconds))
    return c.json({ error: "slow down" }, 429)
  }
  /** The other name of the site that this request found it under, or null at its own. */
  const otherName = (c: Context): string | null => {
    const { host } = new URL(c.req.url)
    return names.has(host) && host !== new URL(origin()).host ? host : null
  }
  /** Where the site is, if this request found it under another of its names. */
  const elsewhere = (c: Context): string | null => (otherName(c) === null ? null : origin())
  /**
   * The address that this request found the site at: under another of its names that one, as the settings have it.
   * A browser keeps cookies and unsent answers for each address apart, so a sign-in has to end where it began.
   */
  const here = (c: Context): string => names.get(otherName(c) ?? "") ?? origin()
  const sessions = createSessions(sql, isSecure, otherName)
  const allowNew = (c: Context) => newPeople.take(caller(c))
  const signIn = createSignIn({ sql, bluesky, refresher, sessions, origin, here, isSecure, allowNew })
  const proposalWriter = createProposalWriter({ sql, bluesky, sessions, here })
  const blocks = createBlocks(bluesky)
  const readPeople = createPeople(sql)
  const backgrounds = createBackgrounds(sql)
  const pictures = createPictures({ sql, render: options.renderPicture })
  /**
   * Only under the site's own name can anybody write. To Bluesky each other name would be another site, which would
   * have to ask for a yes of its own, and one is enough.
   */
  const postingHere = (c: Context): Posting | null => (elsewhere(c) ? null : posting)
  const host = () => hostsOf(origin(), others)
  const writer = posting && createWriter({ sql, bluesky, blocks, talk, posting, pictures, origin, host })
  /** Somebody has left for good, or everywhere. What they allowed here goes back to Bluesky. */
  const giveBack = async (did: string | null): Promise<void> => {
    // If this fails, the server finds it later: nobody has a session for it any more (see the sweep in posting.ts).
    if (did)
      await posting?.revoke(did).catch((error) => console.error("A yes to posting is still here:", reasonOf(error)))
  }

  const careful: NonNullable<Parameters<typeof secureHeaders>[0]> = {
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      // The pictures of people come from there.
      imgSrc: ["'self'", "data:", "https://cdn.bsky.app"],
      objectSrc: ["'none'"],
      baseUri: ["'none'"],
      formAction: ["'self'"],
      frameAncestors: ["'none'"],
    },
    xFrameOptions: "DENY",
    referrerPolicy: "strict-origin-when-cross-origin",
  }
  const forUs = secureHeaders(careful)
  // Nothing here is for other sites to load, except what is made to be shown there with a link to us.
  const forEverybody = secureHeaders({ ...careful, crossOriginResourcePolicy: "cross-origin" })
  app.use((c, next) => (SHOWN_ELSEWHERE.test(c.req.path) ? forEverybody : forUs)(c, next))

  /**
   * Whether this browser may have something of its own here: it is signed in, or has answers from before there were
   * accounts. It is given its page under whatever name it asks for it, and the page goes once nothing stays behind.
   */
  const known = (c: Context): boolean => Boolean(getCookie(c, WHO_COOKIE)) || hasOldKey(c)
  // A page that is still open under the old name keeps working there, and hears with every answer where to go.
  app.use("/api/*", async (c, next) => {
    await next()
    const home = elsewhere(c)
    if (home) c.header(HOME_HEADER, home)
  })

  app.onError((error, c) => {
    if (error instanceof HTTPException) return error.getResponse()
    // The address as it was sent, still encoded, so that nobody can write lines of their own into the log.
    console.error(`${c.req.method} ${new URL(c.req.url).pathname}:`, error)
    // A reply of its own. What had been said about the other one, like how long to keep it, is not true of this one.
    return Response.json({ error: "unavailable" }, { status: 503, headers: { "Cache-Control": "no-store" } })
  })

  // It says nothing about the database on purpose. The server only starts once it has reached it,
  // and if it goes away later, a restart would not help, but take the pages down as well.
  app.get("/healthz", (c) => c.text("ok"))

  // ---------------------------------------------------------------- api

  // Bluesky asks for the one, and sends browsers to the other. Neither knows of the header that the rest needs.
  if (options.proposalDid) {
    app.get(WRITER_METADATA, (c) => proposalWriter.describe(c))
    app.get(WRITER_CALLBACK, (c) => (work.take(caller(c)) ? proposalWriter.finish(c) : slowDown(c)))
  }
  app.get(ABOUT_US, (c) => signIn.describe(c))
  app.get(WAY_BACK, (c) => (work.take(caller(c)) ? signIn.finish(c) : slowDown(c)))
  // The same for writing posts, which to Bluesky is a site of its own. Where nobody can write, there is neither.
  app.get(ABOUT_POSTING, (c) => postingHere(c)?.describe(c) ?? c.notFound())
  app.get(POSTING_WAY_BACK, async (c) => {
    const there = postingHere(c)
    if (!there) return c.notFound()
    if (!work.take(caller(c))) return slowDown(c)
    // Whoever is signed in in this browser. If that cannot be told, it is nobody, and nothing is kept.
    return there.finish(c, await sessions.find(c).catch(() => null))
  })

  const api = new Hono()
  api.use(compress())
  api.use(async (c, next) => {
    c.header("Cache-Control", "no-store")
    // A page on another site cannot send this header, so nobody can answer on your behalf.
    // EventSource cannot send headers at all, so the read-only stream takes it from the address.
    const protocol = c.req.header(PROTOCOL_HEADER) ?? (c.req.path === "/api/live" ? c.req.query("protocol") : undefined)
    if (protocol !== String(PROTOCOL)) return c.json({ error: "update" }, 409)
    if (!work.take(caller(c))) return slowDown(c)
    return next()
  })

  api.get("/sync", async (c) => {
    const me = await sessions.check(c)
    if (me instanceof Response) return me
    const pulled = await pull(sql, {
      epoch: c.req.query("epoch") ?? null,
      since: toCursor(c.req.query("since")),
      votesSince: toCursor(c.req.query("votesSince")),
      userId: me?.id ?? null,
    })
    if (pulled.reset) work.charge(caller(c), EVERYTHING - 1)
    return c.json({ ...pulled, me, contact, review, canReview: canReview?.(me) } satisfies SyncResponse)
  })

  api.post("/push", bodyLimit({ maxSize: 64 * 1024 }), async (c) => {
    if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
    const push = parsePush(await c.req.json().catch(() => null))
    if (!push) return c.json({ error: "invalid" }, 400)
    if (!answers.take(caller(c), push.votes.length)) return slowDown(c)

    const me = await sessions.check(c)
    if (me instanceof Response) return me
    if (!me && push.votes.length + push.questions.length > 0) return signedOut(c)
    const asked = me ? await submit(sql, me.id, push.questions) : []
    if (me) await recordVotes(sql, me.id, push.votes)

    const touched = [...push.votes.map((vote) => vote[0]), ...push.questions.map((question) => question.id)]
    const pulled = await pull(sql, { ...push, userId: me?.id ?? null, touched })
    if (pulled.reset) work.charge(caller(c), EVERYTHING - 1)
    // News of questions they asked earlier, besides what became of the ones they just sent.
    const earlier = pulled.asked.filter(({ id }) => !asked.some((each) => each.id === id))
    return c.json({
      ...pulled,
      me,
      asked: [...asked, ...earlier],
      contact,
      review,
      canReview: canReview?.(me),
    } satisfies SyncResponse)
  })

  api.post("/signin", bodyLimit({ maxSize: 8 * 1024 }), (c) =>
    signIns.take(caller(c)) ? signIn.start(c) : slowDown(c),
  )
  api.post("/signout", async (c) => {
    proposalWriter.disconnect(c)
    // Without a session here nobody can write, or take their yes back. So it does not stay behind.
    await giveBack(await sessions.end(c))
    return c.json({ ok: true })
  })

  /** What only somebody who is signed in can ask for. */
  const forMe = (reply: (c: Context, me: Me) => Promise<Response>) => async (c: Context) => {
    const me = await sessions.check(c)
    if (me instanceof Response) return me
    return me ? reply(c, me) : signedOut(c)
  }

  api.delete(
    "/me",
    forMe(async (c, me) => {
      // This leaves a line in the database, the same as somebody new.
      if (!allowNew(c)) return slowDown(c)
      proposalWriter.disconnect(c)
      // First what they allowed goes back to Bluesky, and only then do they go. So if this stops halfway, they are
      // still here and can do it again. Where the key for that is missing, nothing can be given back, and what is
      // kept of them goes all the same.
      if (posting) await giveBack(me.did)
      else await dropKept(sql, me.did)
      await forget(sql, [me.id])
      await sessions.end(c)
      return c.json({ ok: true })
    }),
  )

  // Whether somebody can write posts from here. It says what is kept here, and asks Bluesky nothing.
  api.get("/posting", async (c) => {
    const state = (state: PostingState["state"]) => c.json({ state } satisfies PostingState)
    const there = postingHere(c)
    if (!there) return state("off")
    const me = await sessions.check(c)
    if (me instanceof Response) return me
    if (!me) return state("sign-in")
    const [out] = await sql`select from kept_out where did = ${me.did}`
    if (out) return state("off")
    return state((await there.has(me.did)) ? "ready" : "ask")
  })
  api.post(
    "/posting/ask",
    bodyLimit({ maxSize: 8 * 1024 }),
    forMe(async (c, me) => {
      if (!c.req.header("content-type")?.startsWith("application/json")) return c.json({ error: "invalid" }, 415)
      const there = postingHere(c)
      const [out] = there ? await sql`select from kept_out where did = ${me.did}` : []
      if (!there || out) return c.json({ problem: "off" } satisfies PostingAskReply)
      return askings.take(me.did) ? there.ask(c, me) : slowDown(c, 60)
    }),
  )
  api.post(
    "/posting/stop",
    forMe(async (c, me) => {
      await posting?.revoke(me.did)
      return c.json({ ok: true })
    }),
  )

  api.get(
    "/circle",
    forMe(async (c, me) => {
      const since = toCursor(c.req.query("since"))
      const refreshing = await refresher.refreshIfOld(me)
      const circle = await inTurn(me.id, () => readCircle(sql, me, { epoch: c.req.query("epoch") ?? null, since }))
      if (!circle) return slowDown(c, 2)
      if (circle.reset) work.charge(caller(c), EVERYTHING - 1)
      // Somebody opens the app. If a new list is on its way, they have to ask for everything once more.
      const cursor = (since === 0 && refreshing) || !circle.ready ? 0 : circle.cursor
      return c.json({ ...circle, cursor } satisfies CircleResponse)
    }),
  )
  /** A block can be newer than either list of follows. Check it before showing anybody's answers. */
  async function checkBlocks(me: Me, people: { did: string }[]) {
    const { blocked, unknown } = await blocks.among(
      me.did,
      people.map(({ did }) => did),
    )
    if (unknown.size) return null
    if (blocked.size) await part(sql, me.did, [...blocked])
    return blocked
  }

  api.get(
    "/circle/:id",
    forMe(async (c, me) => {
      const id = c.req.param("id") ?? ""
      if (!/^[\w-]{4,64}$/.test(id)) return c.json({ error: "invalid" }, 400)
      work.charge(caller(c), EVERYTHING - 1)
      await refresher.refreshIfOld(me)
      const offset = toCursor(c.req.query("offset"))
      const reply = await inTurn(me.id, async () => {
        const result = await readCircleAnswers(sql, me, id, offset)
        const blocked = await checkBlocks(me, result.people)
        if (!blocked) return c.json({ error: "unavailable" }, 503)
        if (!blocked.size) return c.json(result)
        // The sides take turns. Removing one person can change the order of everyone after them.
        if (result.next !== null) {
          const first = result.people.findIndex(({ did }) => blocked.has(did))
          return c.json({ people: result.people.slice(0, first), next: offset + first })
        }
        return c.json({ people: result.people.filter(({ did }) => !blocked.has(did)), next: null })
      })
      return reply ?? slowDown(c, 2)
    }),
  )
  api.get(
    "/people",
    forMe(async (c, me) => {
      work.charge(caller(c), EVERYTHING - 1)
      await refresher.refreshIfOld(me)
      const who = GROUPS.find((group) => group === c.req.query("who"))
      const order = ORDERS.find((sort) => sort === c.req.query("order")) ?? "alike"
      const offset = toCursor(c.req.query("offset"))
      const page = who && { who, order, offset }
      const reply = await inTurn(me.id, async () => {
        const result = await readPeople(me, page)
        if (!page) return c.json(result)
        const blocked = await checkBlocks(me, result.people)
        if (!blocked) return c.json({ error: "unavailable" }, 503)
        const people = result.people.filter(({ did }) => !blocked.has(did))
        // Parting removes them from the network, so the next page now starts a little earlier.
        const next = result.next === null || who === "everyone" ? result.next : result.next - blocked.size
        return c.json({ ...result, people, next } satisfies PeopleResponse)
      })
      return reply ?? slowDown(c, 2)
    }),
  )
  api.get(
    "/people/:did",
    forMe(async (c, me) => {
      const did = c.req.param("did") ?? ""
      const mine = did === me.did
      if (!mine && !profiles.take(me.did)) return slowDown(c, 300)
      const missing = () => c.json({ error: "not found" }, 404)
      if (!isDid(did)) return missing()
      // Whoever is blocked hears the same as if the other one were not here, and after the same time. So Bluesky
      // is asked in any case.
      const [profile, blocked] = await Promise.all([
        readProfile(sql, me, did),
        mine ? false : blocks.between(me.did, did).catch(() => "unknown"),
      ])
      if (blocked === "unknown") {
        // Not all of it, or somebody could have us ask Bluesky as fast as they like.
        profiles.charge(me.did, -0.9)
        return c.json({ error: "unavailable" }, 503)
      }
      // If this fails, the next refresh of their lists does the same.
      if (blocked) void part(sql, me.did, [did]).catch(() => {})
      return profile && !blocked ? c.json(profile satisfies Profile) : missing()
    }),
  )

  // What this browser said when nobody had to sign in.
  api.get("/before", async (c) => c.json({ answers: await countBefore(c, sql) }))
  api.delete("/before", async (c) => {
    if (!allowNew(c)) return slowDown(c)
    await forgetBefore(c, sql)
    return c.json({ ok: true })
  })

  api.get("/background", async (c) => {
    const known = { epoch: c.req.query("epoch") ?? null, since: toCursor(c.req.query("since")) }
    const changed = await backgrounds.since(known)
    // Everything is only put together once, but what has changed since then is looked up and packed for each of them.
    if (changed && changed.rows.length > 20) work.charge(caller(c), EVERYTHING - 1)
    if (changed) return c.json(changed satisfies BackgroundsResponse)
    const encoding = preferredEncoding(c.req.header("accept-encoding"))
    const body = await backgrounds.everything(encoding)
    c.header("Content-Type", "application/json")
    c.header("Vary", "Accept-Encoding")
    if (encoding !== "identity") c.header("Content-Encoding", encoding)
    return c.body(body)
  })
  api.get("/background/:id", async (c) => {
    const background = await backgrounds.one(c.req.param("id"))
    return background ? c.json(background satisfies Background) : c.json({ error: "not found" }, 404)
  })

  api.get("/live", (c) => {
    const stream = live.connect(caller(c))
    if (!stream) return c.json({ error: "full" }, 503)
    c.header("Content-Type", "text/event-stream")
    c.header("Cache-Control", "no-store, no-transform")
    c.header("X-Accel-Buffering", "no")
    return c.body(stream)
  })

  const { check } = sessions
  // Showing one of them can mean a couple of questions to Bluesky, which only answers so many.
  api.use("/talk/*", (c, next) => {
    // A whole thread is as much to ask about as a page of the list.
    work.charge(caller(c), 5)
    return next()
  })
  const forTalk = { sql, talk, blocks, origin, others, check, forMe, slowDown }
  api.route("/talk", createConversations({ ...forTalk, writer: (c) => (postingHere(c) ? writer : null) }))
  const { proposalDid, announce } = options
  const reading = { sql, talk, blocks, origin, others, proposalDid }
  const proposals = { ...reading, writer: proposalWriter, check, forMe, slowDown, caller, signIns }
  api.route("/", createProposalApi(proposals))
  api.route("/review", createReview({ ...reading, key: reviewKey, canReview, check, caller, announce }))

  api.all("*", (c) => c.json({ error: "not found" }, 404))
  app.route("/api", api)

  // ---------------------------------------------------------------- website

  if (site) {
    const pages = createPages({
      sql,
      live,
      pictures,
      contact,
      review,
      canReview,
      origin: (c) => `${isSecure(c) ? "https" : "http"}://${new URL(c.req.url).host}`,
      template: readFileSync(join(site, "index.html"), "utf8"),
    })
    /**
     * In a rush, or without the database, the page still comes, just without the questions in it.
     * The app shows what the browser has, and keeps asking for the rest.
     */
    const page = (render: (c: Context, reader: Reader) => Promise<Response>) => async (c: Context) => {
      const home = elsewhere(c)
      if (home && !known(c)) {
        const { pathname, search } = new URL(c.req.url)
        // Not for good. A browser that knows a move by heart never asks again, whatever becomes of the old name.
        // And for this browser only: another one may have something here, and is then given its page.
        c.header("Cache-Control", "private, max-age=3600")
        return c.redirect(home + pathname + search, 308)
      }
      if (!work.take(caller(c))) return pages.shell(c)
      try {
        const me = await sessions.find(c)
        // Visitors all get the same page, which is made once. Anybody else gets their own.
        if (me) work.charge(caller(c), EVERYTHING - 1)
        return await render(c, { me })
      } catch (error) {
        console.error("A page had to go without its questions:", (error as Error).message)
        return pages.shell(c)
      }
    }
    app.get("/", page(pages.home))
    app.get("/topics", page(pages.named("Topics")))
    app.get("/proposals", page(pages.named("Proposals")))
    app.get("/ask", page(pages.named("Propose a statement")))
    app.get("/you", page(pages.named("You")))
    app.get("/people", page(pages.named("People")))
    app.get("/privacy", page(pages.named("Privacy policy")))
    app.get("/terms", page(pages.named("Terms of Service")))
    const unlisted = (name: string) => (c: Context) => {
      c.header("X-Robots-Tag", "noindex")
      return page(pages.named(name))(c)
    }
    // It says nothing about who that is, or whether they are here. Only somebody who is signed in gets to know.
    app.get("/u/:did", unlisted("Profile"))
    // Only reviewers get a link here.
    app.get("/review", unlisted("Review"))
    app.get("/t/:id", page(pages.topic))
    // What a shared link to a question shows. It is not a page, so it goes around everything that makes one.
    app.get("/q/:picture{[\\w-]{1,64}\\.png}", (c) => {
      if (!work.take(caller(c))) return slowDown(c)
      return pictures.serve(c, c.req.param("picture").slice(0, -4), () => newPictures.take(caller(c)))
    })
    app.get("/q/:id", page(pages.question))
    app.get("/shell", (c) => pages.shell(c))
    app.get("/index.html", (c) => c.redirect("/", 301))

    const files = (cacheControl: string) =>
      serveStatic({
        root: site,
        precompressed: true,
        onFound: (_, c) => c.header("Cache-Control", cacheControl),
      })
    // Built files have a hash of their contents in the name, so a copy never goes stale.
    app.get("/assets/*", files("public, max-age=31536000, immutable"), (c) => {
      c.header("Cache-Control", "no-store")
      // Somebody got their page just before a new version came, and the script for it just after.
      // Only a page gets this. The service worker would keep it in place of the app.
      if (c.req.path.endsWith(".js") && c.req.header("sec-fetch-dest") === "script")
        return c.body(RELOAD, 200, { "Content-Type": "text/javascript; charset=utf-8" })
      return c.text("Not found", 404)
    })
    app.get("/sw.js", files("no-cache"))
    app.get("*", files("public, max-age=3600"), (c) => pages.missing(c))
  }

  return app
}

function toCursor(text: string | undefined): number {
  const value = Number(text)
  return Number.isSafeInteger(value) && value > 0 ? value : 0
}

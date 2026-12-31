import { existsSync } from "node:fs"
import type { Server } from "node:http"
import type { AddressInfo } from "node:net"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { serve } from "@hono/node-server"
import { MIN_REVIEW_KEY } from "../shared/review.ts"
import { createApp } from "./app.ts"
import { createBluesky } from "./bluesky.ts"
import { closeGently } from "./close.ts"
import { connect, type Sql } from "./db.ts"
import { startLive } from "./live.ts"
import { createLocks } from "./lock.ts"
import { migrate, seed } from "./migrate.ts"
import { createPosting, tidyUpWithoutKey } from "./posting.ts"
import { isDid } from "./profiles.ts"
import { startNotices } from "./proposal-notices.ts"
import { createRefresher } from "./refresh.ts"
import { keyFrom } from "./seal.ts"
import { createTalk } from "./talk.ts"

const { env } = process
const production = env.NODE_ENV === "production"
const root = join(import.meta.dirname, "..")
const port = Number(env.PORT ?? 3000)

const databaseUrl = env.DATABASE_URL ?? (production ? undefined : "postgres://cohere:cohere@127.0.0.1:54329/cohere")
if (!databaseUrl) throw new Error("Set DATABASE_URL to a Postgres connection string.")

// Anything but a clear "live" keeps new questions back. Showing one too few is easier to put right.
const reviewQuestions = env.NEW_QUESTIONS?.trim().toLowerCase() !== "live"
const reviewerDids = new Set((env.REVIEWER_DIDS ?? "").split(/[\s,]+/).filter(Boolean))
if ((env.REVIEWER_DIDS?.trim() && !reviewerDids.size) || ![...reviewerDids].every(isDid))
  throw new Error("REVIEWER_DIDS must contain account DIDs separated by spaces or commas.")
const reviewKey = env.REVIEW_KEY?.trim() ?? ""
const validKey = reviewKey.length >= MIN_REVIEW_KEY
if (!reviewerDids.size) {
  if (reviewKey && !validKey) console.log(`REVIEW_KEY is too short to be safe. It needs ${MIN_REVIEW_KEY} characters.`)
  if (reviewQuestions && !validKey)
    console.log("New questions will wait, and nobody can approve them without REVIEW_KEY or REVIEWER_DIDS.")
}

// Bluesky sends people back to a site with https, or to a server on their own computer, and nowhere else.
const given = env.PUBLIC_URL?.trim() || (env.RAILWAY_PUBLIC_DOMAIN ? `https://${env.RAILWAY_PUBLIC_DOMAIN}` : "")
const address = URL.canParse(given) ? new URL(given) : null
if (given && address?.protocol !== "https:" && address?.hostname !== "127.0.0.1")
  throw new Error("PUBLIC_URL has to be the address of the site, like https://example.com or http://127.0.0.1:3000")
const origin = () => address?.origin ?? `http://127.0.0.1:${(server.address() as AddressInfo).port}`
// The site may answer to more names: the same one with www, or the one it had before it moved.
const others = (env.OTHER_URLS ?? "")
  .split(/[\s,]+/)
  .filter(Boolean)
  .map((other) => {
    const url = URL.canParse(other) ? new URL(other) : null
    if (!url || !["https:", "http:"].includes(url.protocol))
      throw new Error("OTHER_URLS has to be addresses like https://www.example.com, with a space between them")
    return url.origin
  })
const behindProxy = env.RAILWAY_ENVIRONMENT_ID !== undefined || env.BEHIND_PROXY === "1"
if (behindProxy && !address) console.log("Nobody can sign in until PUBLIC_URL says where the site is.")

const standIn = env.BLUESKY_API ? new URL(env.BLUESKY_API).origin : null
if (standIn) console.log(`Something else plays Bluesky here, at ${standIn}. Anybody can be anybody.`)

// What people allow here is kept sealed with this key. It is not in the database, so a copy of that alone lets
// nobody post. Without it nobody can write from here, and everything else is as it would be anyway.
const postingKey = keyFrom(env.POSTING_KEY?.trim() ?? "")
if (env.POSTING_KEY?.trim() && !postingKey)
  console.log("POSTING_KEY has to be 64 hex characters (32 bytes). Until it is, nobody can post on Bluesky from here.")

const setup = connect(databaseUrl, { max: 1, patient: true })
await waitForDatabase(setup)
const { applied } = await migrate(setup, root)
if (applied.length > 0) console.log(`Applied ${applied.join(", ")}`)
await seed(setup, root)
await setup.end()

const sql = connect(databaseUrl)
const live = await startLive(sql)
const bluesky = createBluesky(standIn)
const proposalDid = env.PROPOSAL_DID?.trim() || undefined
if (proposalDid && !isDid(proposalDid)) throw new Error("PROPOSAL_DID must be the DID of @cohere.fyi.")
const locks = postingKey && createLocks(databaseUrl)
const posting = postingKey && locks ? createPosting({ sql, bluesky, origin, key: postingKey, locks }) : null
// Without a key nothing can be given back, but what was only kept for a while still goes, and so does whoever has left.
const refresher = createRefresher(sql, bluesky, { tidy: posting?.sweep ?? (() => tidyUpWithoutKey(sql)) })
const talk = createTalk({ sql, bluesky, origin, proposalDid, others: others.map((other) => new URL(other).host) })
// The demo and tests must never be able to post to the real service.
const password = !standIn && address?.protocol === "https:" && env.PROPOSAL_APP_PASSWORD?.trim()
const stopNotices = proposalDid && password ? startNotices(sql, talk, proposalDid, origin(), password) : null
const site = join(root, "dist")
const app = createApp({
  sql,
  live,
  bluesky,
  refresher,
  talk,
  posting,
  origin,
  others,
  site: existsSync(join(site, "index.html")) ? site : undefined,
  proposalDid,
  announce: Boolean(stopNotices),
  reviewQuestions,
  reviewerDids,
  reviewKey: validKey ? reviewKey : null,
  behindProxy,
  contact: env.CONTACT?.trim() || null,
})

const ready = ({ port }: AddressInfo) => console.log(`Cohere is listening on port ${port}`)
const server = serve({ fetch: app.fetch, port }, ready) as Server
// Longer than the proxy in front keeps its connections, so it never picks up one we are closing.
server.keepAliveTimeout = 75_000
const close = closeGently(server)
refresher.start()
// Nobody posts links to a site that only runs on somebody's own computer, so there is nothing to listen for.
if (standIn || address?.protocol === "https:") talk.start()

let stopping = false
async function stop(): Promise<void> {
  if (stopping) return
  stopping = true
  setTimeout(() => process.exit(1), 10_000).unref()
  const closed = close()
  await live.close()
  await Promise.all([refresher.close(), talk.close(), stopNotices?.()])
  await closed
  if (locks) await locks.close()
  await sql.end({ timeout: 5 })
  process.exit(0)
}
process.on("SIGTERM", stop)
process.on("SIGINT", stop)

/** On a first deploy the database may still be starting. */
async function waitForDatabase(sql: Sql): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      await sql`select 1`
      return
    } catch (error) {
      if (attempt >= 30) throw error
      console.log(`Waiting for the database (${(error as Error).message})`)
      await sleep(2_000)
    }
  }
}

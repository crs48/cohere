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
import { migrate, seed } from "./migrate.ts"
import { isDid } from "./profiles.ts"
import { startNotices } from "./proposal-notices.ts"
import { createRefresher } from "./refresh.ts"
import { createTalk } from "./talk.ts"

const { env } = process
const production = env.NODE_ENV === "production"
const root = join(import.meta.dirname, "..")
const port = Number(env.PORT ?? 3000)

const databaseUrl = env.DATABASE_URL ?? (production ? undefined : "postgres://cohere:cohere@127.0.0.1:54329/cohere")
if (!databaseUrl) throw new Error("Set DATABASE_URL to a Postgres connection string.")

// Anything but a clear "live" keeps new questions back. Showing one too few is easier to put right.
const reviewQuestions = env.NEW_QUESTIONS?.trim().toLowerCase() !== "live"
const reviewKey = env.REVIEW_KEY?.trim() ?? ""
const canReview = reviewKey.length >= MIN_REVIEW_KEY
if (reviewKey && !canReview) console.log(`REVIEW_KEY is too short to be safe. It needs ${MIN_REVIEW_KEY} characters.`)
if (reviewQuestions && !canReview)
  console.log("New questions will wait, and nobody can approve them without REVIEW_KEY.")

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

const setup = connect(databaseUrl, { max: 1, patient: true })
await waitForDatabase(setup)
const { applied } = await migrate(setup, root)
if (applied.length > 0) console.log(`Applied ${applied.join(", ")}`)
await seed(setup, root)
await setup.end()

const sql = connect(databaseUrl)
const live = await startLive(sql)
const bluesky = createBluesky(standIn)
const refresher = createRefresher(sql, bluesky)
const proposalDid = env.PROPOSAL_DID?.trim() || undefined
if (proposalDid && !isDid(proposalDid)) throw new Error("PROPOSAL_DID must be the DID of @cohere.fyi.")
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
  origin,
  others,
  site: existsSync(join(site, "index.html")) ? site : undefined,
  proposalDid,
  announce: Boolean(stopNotices),
  reviewQuestions,
  reviewKey: canReview ? reviewKey : null,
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

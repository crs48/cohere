import assert from "node:assert/strict"
import {
  createHash,
  createPrivateKey,
  createPublicKey,
  generateKeyPairSync,
  type KeyObject,
  randomUUID,
  sign,
  type webcrypto,
} from "node:crypto"
import { after, before, beforeEach, describe, test } from "node:test"
import { setTimeout as sleep } from "node:timers/promises"
import { JoseKey } from "@atproto/oauth-client-node"
import type { Hono } from "hono"
import { createBluesky } from "../server/bluesky.ts"
import { createPosting, type Posting, SCOPE, tidyUp, tidyUpWithoutKey } from "../server/posting.ts"
import { reasonOf } from "../server/reason.ts"
import { createSeal, keyFrom } from "../server/seal.ts"
import { newKey } from "../server/tid.ts"
import { PROTOCOL, PROTOCOL_HEADER, type SignInReply } from "../shared/protocol.ts"
import type { PostingAskReply, PostingState } from "../shared/talk.ts"
import { type Somebody, startBluesky } from "./bluesky.ts"
import {
  allowPosting,
  Cookies,
  handleOf,
  headersOf,
  newDid,
  ORIGIN,
  POSTING_KEY,
  type SignedIn,
  signIn,
  startServer,
  type TestServer,
  until,
} from "./helpers.ts"

/** Letting the site write posts on Bluesky: who is asked for what, what is kept of it, and how it goes away again. */

const WAY_BACK = `${ORIGIN}/api/posting/callback`
const [TO_POST, TO_UPLOAD] = ["repo:app.bsky.feed.post?action=create", "blob:image/png"]

let fake: Awaited<ReturnType<typeof startBluesky>>
let server: TestServer
let posting: Posting
let app: Hono
before(async () => {
  fake = await startBluesky()
  server = await startServer({ bluesky: createBluesky(fake.url, { retryMs: 1 }) })
  posting = server.posting()
  app = server.another({ posting })
})
after(async () => {
  await server.close()
  await fake.close()
})
beforeEach(async () => {
  await server.sql`delete from users`
  await server.sql`truncate posting, posting_asks, kept_out, signins`
  fake.people.length = fake.log.length = fake.revoked.length = fake.asked.length = 0
  fake.grants.clear()
  fake.apps.clear()
  fake.trouble = null
  fake.lifetime = 3600
})

/** What a page does for whoever is signed in, at this app and under this name of the site. */
function page(account: SignedIn | null, at = app, origin = ORIGIN) {
  const request = (path: string, body?: unknown) =>
    at.request(new URL(path, origin).href, {
      headers: { ...headersOf(account), ...(body !== undefined && { "content-type": "application/json" }) },
      ...(body !== undefined && { method: "POST", body: JSON.stringify(body) }),
    })
  return {
    request,
    state: async () => ((await (await request("/api/posting")).json()) as PostingState).state,
    ask: async (back = "/") => (await (await request("/api/posting/ask", { back })).json()) as PostingAskReply,
    /** Goes to Bluesky, presses a button there, and comes back. */
    allow: (how?: Parameters<typeof allowPosting>[3]) => allowPosting(at, fake, account!, how),
    stop: async () => (await request("/api/posting/stop", {})).status,
    signOut: async () => (await request("/api/signout", {})).status,
  }
}

/** Somebody with an account at Bluesky who has signed in here. */
async function somebody(at = app, origin = ORIGIN) {
  const did = newDid()
  const there: Somebody = { did, handle: handleOf(did) }
  fake.people.push(there)
  const signedIn = signIn(server.sql, { did })
  await signedIn.ready
  // Where there is https, a browser keeps the session under a name that no other site can set.
  const cookie = origin.startsWith("https:") ? signedIn.cookie.replace(/^session=/, "__Host-session=") : signedIn.cookie
  const account = { ...signedIn, cookie }
  return { ...account, there, ...page(account, at, origin) }
}

const count = async (table: "posting" | "posting_asks" | "written" | "sessions") =>
  (await server.sql`select from ${server.sql(table)}`).length
const sealedFor = async (did: string) =>
  (await server.sql<{ sealed: Buffer }[]>`select sealed from posting where did = ${did}`)[0]?.sealed
const grantsOf = (did: string) => [...fake.grants.values()].filter((grant) => grant.did === did)
/** Asks their own server for something that takes the permission to upload a picture. */
const use = (with_: Posting, did: string) =>
  with_.turn(did, async ({ send }) => {
    const sent = { method: "POST", headers: { "Content-Type": "image/png" }, body: new Uint8Array([1, 2, 3]) }
    return (await send("/xrpc/com.atproto.repo.uploadBlob", sent))?.status ?? null
  })

describe("signing in stays what it was", () => {
  test("the site says about itself what it has always said, to the letter", async () => {
    const origin = () => "https://polls.test"
    const there = server.another({ origin, posting: server.posting({ origin }) })
    const response = await there.request("https://polls.test/oauth-client-metadata.json")
    const { jwks, ...said } = (await response.json()) as Record<string, unknown>
    assert.deepEqual(said, {
      redirect_uris: ["https://polls.test/api/signin/callback"],
      response_types: ["code"],
      grant_types: ["authorization_code"],
      scope: "atproto",
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "ES256",
      application_type: "web",
      subject_type: "public",
      authorization_signed_response_alg: "RS256",
      client_id: "https://polls.test/oauth-client-metadata.json",
      client_name: "Cohere",
      client_uri: "https://polls.test",
      dpop_bound_access_tokens: true,
    })
    assert.equal((jwks as { keys: unknown[] }).keys.length, 1)
  })

  /** A browser of its own, which keeps the cookies that it is given. Returns how it opens an address. */
  function browser() {
    const cookies = new Cookies()
    return async (address: string, init: RequestInit = {}) =>
      cookies.keep(
        await app.request(new URL(address, ORIGIN).href, {
          ...init,
          headers: { cookie: String(cookies), ...init.headers },
        }),
      )
  }
  /** The page asks where somebody goes to sign in. Returns that address at Bluesky. */
  async function leaveToSignIn(open: ReturnType<typeof browser>, handle: string): Promise<string> {
    const headers = { [PROTOCOL_HEADER]: String(PROTOCOL), "content-type": "application/json" }
    const body = JSON.stringify({ handle, back: "/", agreed: "first" })
    const reply = (await (await open("/api/signin", { method: "POST", headers, body })).json()) as SignInReply
    return (reply as { url: string }).url
  }

  test("whoever signs in is asked who they are and nothing else, and nothing of it is kept", async () => {
    const alice: Somebody = { did: newDid(), handle: "alice.test" }
    fake.people.push(alice)
    const open = browser()
    const url = await leaveToSignIn(open, "alice.test")

    assert.equal(fake.asked.length, 1)
    const [{ client, scope, back }] = fake.asked as [(typeof fake.asked)[number]]
    assert.equal(scope, "atproto")
    assert.equal(back, `${ORIGIN}/api/signin/callback`)
    // A site on somebody's own computer says in its name what it may ask for. Nothing there means nothing more.
    assert.equal(new URL(client).searchParams.get("scope") ?? "atproto", "atproto")
    assert.equal((await open(fake.decide(url, alice.did))).status, 303)
    await until(() => fake.revoked.length === 1, "Bluesky has its token back")
    assert.equal(fake.grants.size, 0)
    assert.deepEqual([await count("sessions"), await count("posting")], [1, 0])
  })

  test("and whoever has let the site post keeps that when they sign in again: to Bluesky these are two sites", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    const allowed = grantsOf(ann.did)
    assert.equal(allowed.length, 1)

    // In another browser, the long way round. What Bluesky hands over for that goes back at once, as always.
    const open = browser()
    const url = await leaveToSignIn(open, ann.there.handle)
    assert.equal((await open(fake.decide(url, ann.did))).status, 303)
    await until(() => fake.revoked.length === 1, "Bluesky has the token for signing in back")
    assert.equal(await count("sessions"), 2)
    assert.deepEqual(grantsOf(ann.did), allowed, "and not what they allowed for posting")
    assert.deepEqual([await ann.state(), await use(posting, ann.did)], ["ready", 200])
  })
})

describe("nobody can post from here", () => {
  test("where there is no key to seal with: everything is as it was before", async () => {
    const [visitor, ann] = [page(null, server.app), await somebody(server.app)]
    assert.deepEqual([await visitor.state(), await ann.state()], ["off", "off"])
    assert.deepEqual(await ann.ask(), { problem: "off" })
    assert.equal((await server.app.request("/oauth-client-posting.json")).status, 404)
    assert.equal((await server.app.request(`${WAY_BACK}?state=x&code=y`)).status, 404)
    assert.equal(await ann.stop(), 200, "there is nothing to stop, which is what they want")
    assert.deepEqual([fake.asked.length, await count("posting_asks")], [0, 0])
  })

  test("where the key is gone: what people allowed waits for it, but nothing stays of whoever leaves", async () => {
    const [ann, ben, cat] = [await somebody(), await somebody(), await somebody()]
    for (const each of [ann, ben, cat]) assert.equal((await each.allow()).news, "ready")
    await ben.ask()
    const kept = async () => (await server.sql<{ did: string }[]>`select did from posting`).map(({ did }) => did).sort()
    // The same database, and a server that was started without the key.
    const [without, everybody] = [server.app, [ann.did, ben.did, cat.did].sort()]
    assert.equal(await page(ann, without).state(), "off")
    assert.equal(await page(ann, without).stop(), 200)
    assert.equal(await page(ann, without).signOut(), 200)
    await tidyUpWithoutKey(server.sql)
    assert.deepEqual([await kept(), fake.revoked, await count("posting_asks")], [everybody, [], 1])

    // Whoever deletes everything leaves nothing, although nothing can be given back for them.
    assert.equal((await without.request("/api/me", { method: "DELETE", headers: headersOf(ben) })).status, 200)
    assert.deepEqual([await kept(), await count("posting_asks")], [[ann.did, cat.did].sort(), 0])
    // Nor does whoever an owner takes out.
    await server.sql`delete from users where id = ${cat.id}::bigint`
    await tidyUpWithoutKey(server.sql)
    assert.deepEqual([await kept(), fake.revoked], [[ann.did], []])
    // When the key is back, what waited is given back for whoever has signed out everywhere since.
    await posting.sweep()
    assert.deepEqual([await kept(), grantsOf(ann.did), fake.revoked.length], [[], [], 1])
  })

  test("under another name of the site: to Bluesky that would be another site", async () => {
    const both = server.another({ posting, others: ["http://old.cohere.test"] })
    const [old, visitor] = [await somebody(both, "http://old.cohere.test"), page(null, both, "http://old.cohere.test")]
    assert.deepEqual([await visitor.state(), await old.state()], ["off", "off"])
    assert.deepEqual(await old.ask(), { problem: "off" })
    assert.equal((await both.request("http://old.cohere.test/oauth-client-posting.json")).status, 404)
    assert.equal((await both.request("http://old.cohere.test/api/posting/callback?state=x&code=y")).status, 404)
    assert.equal(fake.asked.length, 0)

    const home = page(old, both)
    assert.equal(await home.state(), "ask", "under its own name it is there for the same person")
    assert.equal((await home.allow()).news, "ready")
    assert.deepEqual([await home.state(), await old.state()], ["ready", "off"])
  })

  test("if they are kept out of the conversations here", async () => {
    const ann = await somebody()
    assert.equal(await ann.state(), "ask")
    await server.sql`insert into kept_out (did) values (${ann.did})`
    assert.equal(await ann.state(), "off")
    assert.deepEqual(await ann.ask(), { problem: "off" })
    assert.equal(fake.asked.length, 0)
  })

  test("if nobody is signed in: then that comes first", async () => {
    const visitor = page(null)
    assert.equal(await visitor.state(), "sign-in")
    assert.equal((await visitor.request("/api/posting/ask", { back: "/" })).status, 401)
    assert.equal((await visitor.request("/api/posting/stop", {})).status, 401)
  })
})

describe("asking for the permission", () => {
  test("yes, all the way: Bluesky is asked for exactly three things, and what it gives is kept", async () => {
    assert.equal(SCOPE, "atproto repo:app.bsky.feed.post?action=create blob:image/png")
    const ann = await somebody()
    assert.equal(await ann.state(), "ask")

    const asked = (await ann.ask("/q/seed-001?x=1#top")) as { url: string }
    assert.ok(asked.url.startsWith(`${fake.url}/oauth/authorize?client_id=http%3A%2F%2Flocalhost%3F`), asked.url)
    assert.equal(fake.asked.length, 1)
    const [{ client, scope, back, hint }] = fake.asked as [(typeof fake.asked)[number]]
    assert.deepEqual([scope, back, hint], [SCOPE, WAY_BACK, ann.there.handle])
    const said = new URL(client).searchParams
    assert.deepEqual([said.get("scope"), said.getAll("redirect_uri")], [SCOPE, [WAY_BACK]], "a client of its own")
    assert.deepEqual([await count("posting"), await count("posting_asks")], [0, 1])
    assert.equal(await ann.state(), "ask", "nothing counts before they are back")

    const answer = await app.request(fake.decide(asked.url, ann.did), { headers: { cookie: ann.cookie } })
    assert.equal(answer.status, 303)
    assert.equal(answer.headers.get("location"), `${ORIGIN}/q/seed-001?x=1&posting=ready#top`)
    assert.equal(answer.headers.get("cache-control"), "no-store")
    assert.equal(await ann.state(), "ready")
    assert.deepEqual([await count("posting"), await count("posting_asks")], [1, 0])
    const [grant] = grantsOf(ann.did)
    assert.equal(grant?.scope, SCOPE)
    assert.ok(grant.refresh, "Bluesky lets the site come back for more, for as long as the yes holds")
    assert.equal(await use(posting, ann.did), 200, "and it works")
  })

  test("no: nothing is kept, and they are told so", async () => {
    const ann = await somebody()
    assert.deepEqual(await ann.allow({ choice: "deny", back: "/you" }), {
      news: "cancelled",
      at: `${ORIGIN}/you?posting=cancelled`,
    })
    assert.equal(await ann.state(), "ask")
    assert.deepEqual([await count("posting"), await count("posting_asks"), fake.grants.size], [0, 0, 0])
    assert.ok(!fake.log.includes("token"), "Bluesky is not asked for anything after a no")
  })

  test("a yes from another account is given back at once", async () => {
    const [ann, ben] = [await somebody(), await somebody()]
    assert.equal((await ann.allow({ choice: ben.did })).news, "other-account")
    assert.deepEqual([await ann.state(), await ben.state()], ["ask", "ask"])
    assert.deepEqual([await count("posting"), fake.grants.size], [0, 0])
    assert.equal(fake.revoked.length, 1, "Bluesky has heard that nobody wants it")
  })

  test("a yes to less than was asked for is no yes", async () => {
    const ann = await somebody()
    for (const only of ["atproto", `atproto ${TO_POST}`, `atproto ${TO_UPLOAD}`, `atproto ${TO_POST}x ${TO_UPLOAD}`]) {
      assert.equal((await ann.allow({ only })).news, "failed", only)
      assert.equal(await ann.state(), "ask")
      assert.deepEqual([await count("posting"), fake.grants.size], [0, 0], only)
    }
    assert.equal((await ann.allow({ only: `${TO_UPLOAD} atproto ${TO_POST} more` })).news, "ready", "the order is none")
  })

  test("it only counts for whoever asked, in the browser where they are signed in", async () => {
    const [ann, ben] = [await somebody(), await somebody()]
    const leave = async () => fake.decide(((await ann.ask()) as { url: string }).url, ann.did)
    const arrive = async (address: string, cookie: string) => {
      const answer = await app.request(address, { headers: { cookie } })
      return [answer.status, answer.headers.get("location")]
    }

    assert.deepEqual(await arrive(await leave(), ""), [303, `${ORIGIN}/?posting=failed`], "nobody is signed in")
    assert.deepEqual([await count("posting"), fake.grants.size], [0, 0])

    // Ann has asked, and then somebody else signs in in her browser, and says yes as themselves.
    const { url } = (await ann.ask()) as { url: string }
    assert.deepEqual(await arrive(fake.decide(url, ben.did), ben.cookie), [303, `${ORIGIN}/?posting=failed`])
    assert.deepEqual([await count("posting"), fake.grants.size], [0, 0])
    assert.deepEqual([await ann.state(), await ben.state()], ["ask", "ask"])

    assert.deepEqual(await arrive(await leave(), ann.cookie), [303, `${ORIGIN}/?posting=ready`])
  })

  test("the way back leads to this site, whatever the page says", async () => {
    const ann = await somebody()
    for (const back of ["https://evil.example/x", "//evil.example", "/\\evil.example", "javascript:alert(1)"])
      assert.equal((await ann.allow({ back })).at, `${ORIGIN}/?posting=ready`, back)
    assert.equal((await ann.allow({ back: "/q/x?posting=failed&y=2" })).at, `${ORIGIN}/q/x?y=2&posting=ready`)
  })

  test("an answer from Bluesky works once", async () => {
    const [ann, ben] = [await somebody(), await somebody()]
    const answer = fake.decide(((await ann.ask()) as { url: string }).url, ann.did)
    const arrive = async (cookie: string) =>
      (await app.request(answer, { headers: { cookie } })).headers.get("location")
    assert.equal(await arrive(ann.cookie), `${ORIGIN}/?posting=ready`)
    const before = await sealedFor(ann.did)
    assert.equal(await arrive(ann.cookie), `${ORIGIN}/`, "whoever loads it again is where they were, and hears nothing")
    assert.equal(await arrive(ben.cookie), `${ORIGIN}/?posting=failed`, "and it is of no use to anybody else")
    assert.deepEqual(await sealedFor(ann.did), before)
    assert.deepEqual([await ann.state(), await ben.state(), fake.grants.size], ["ready", "ask", 1])
  })

  test("if Bluesky cannot be asked, they hear that, and nobody asks all the time", async () => {
    const ann = await somebody()
    fake.trouble = (what) => (what.startsWith("par") ? 500 : undefined)
    assert.deepEqual(await ann.ask(), { problem: "unreachable" })
    fake.trouble = null
    for (let n = 0; n < 9; n++) assert.ok("url" in (await ann.ask()))
    const more = await ann.request("/api/posting/ask", { back: "/" })
    assert.deepEqual([more.status, more.headers.get("retry-after")], [429, "60"])
    assert.ok("url" in (await (await somebody()).ask()), "each for themselves")

    const ben = await somebody()
    assert.equal((await ben.request("/api/posting/ask", { back: 7 })).status, 400)
    const typed = await app.request("/api/posting/ask", { method: "POST", headers: headersOf(ben), body: "back=/" })
    assert.equal(typed.status, 415)
  })
})

describe("where there is https", () => {
  const at = "https://polls.test"
  const origin = () => at
  type Document = { client_id: string; scope: string; jwks: { keys: never[] }; [more: string]: unknown }
  const start = () => server.another({ origin, posting: server.posting({ origin }) })
  const read = async (there: Hono, path: string) => (await (await there.request(at + path)).json()) as Document

  test("posting is a site of its own to Bluesky, which signs with the same key", async () => {
    const there = start()
    const response = await there.request(`${at}/oauth-client-posting.json`)
    assert.deepEqual([response.status, response.headers.get("cache-control")], [200, "public, max-age=300"])
    const { jwks, ...said } = (await response.json()) as Document
    assert.deepEqual(said, {
      redirect_uris: [`${at}/api/posting/callback`],
      response_types: ["code"],
      grant_types: ["authorization_code", "refresh_token"],
      scope: "atproto repo:app.bsky.feed.post?action=create blob:image/png",
      token_endpoint_auth_method: "private_key_jwt",
      token_endpoint_auth_signing_alg: "ES256",
      application_type: "web",
      subject_type: "public",
      authorization_signed_response_alg: "RS256",
      client_id: `${at}/oauth-client-posting.json`,
      client_name: "Cohere (posting)",
      client_uri: at,
      policy_uri: `${at}/privacy`,
      dpop_bound_access_tokens: true,
    })
    assert.deepEqual(jwks, (await read(there, "/oauth-client-metadata.json")).jwks)
    assert.ok(!JSON.stringify(jwks).includes('"d"'), "the private half stays here")
    assert.equal((await app.request("/oauth-client-posting.json")).status, 404, "in development there is none")
  })

  test("it gets what its document asks for, and nothing that the document does not say", async () => {
    const there = start()
    const { client_id, jwks, scope, grant_types, redirect_uris } = await read(there, "/oauth-client-posting.json")
    const ann = await somebody(there, at)

    // Bluesky has an old copy of the document, from before it asked for anything.
    fake.apps.set(client_id, { keys: jwks.keys })
    assert.deepEqual(await ann.ask(), { problem: "unreachable" })
    assert.equal(fake.asked.length, 0)

    fake.apps.set(client_id, { keys: jwks.keys, scope, grant_types, redirect_uris } as never)
    const asked = (await ann.ask("/you")) as { url: string }
    assert.equal(new URL(asked.url).searchParams.get("client_id"), `${at}/oauth-client-posting.json`)
    assert.deepEqual(fake.asked.at(-1), {
      client: client_id,
      scope: SCOPE,
      back: `${at}/api/posting/callback`,
      hint: ann.there.handle,
    })
    const answer = await there.request(fake.decide(asked.url, ann.did), { headers: { cookie: ann.cookie } })
    assert.equal(answer.headers.get("location"), `${at}/you?posting=ready`)
    assert.equal(await ann.state(), "ready")
    assert.ok(grantsOf(ann.did)[0]?.refresh)
  })

  test("a new key for the site ends what people allowed with the old one: they are asked again", async () => {
    const there = start()
    const { client_id, jwks, scope, grant_types, redirect_uris } = await read(there, "/oauth-client-posting.json")
    fake.apps.set(client_id, { keys: jwks.keys, scope, grant_types, redirect_uris } as never)
    const ann = await somebody(there, at)
    const asked = (await ann.ask()) as { url: string }
    await there.request(fake.decide(asked.url, ann.did), { headers: { cookie: ann.cookie } })
    assert.deepEqual([await ann.state(), await count("posting")], ["ready", 1])

    // The database got into the wrong hands, and the owner has deleted the key in it, as the README says. The
    // server that starts after that makes a new one, on another day and so with another name.
    const [old] = await server.sql<{ value: string }[]>`select value from secrets where name = 'signin'`
    const { privateJwk } = await JoseKey.generate(["ES256"], "2020-02-02")
    await server.sql`update secrets set value = ${JSON.stringify(privateJwk)} where name = 'signin'`
    try {
      const fresh = server.posting({ origin })
      assert.equal(await use(fresh, ann.did), "ask")
      assert.equal(await count("posting"), 0, "whoever has the old key and this row has nothing to renew it with here")
      assert.equal(await page(ann, server.another({ origin, posting: fresh }), at).state(), "ask")
    } finally {
      await server.sql`update secrets set value = ${old!.value} where name = 'signin'`
    }
  })
})

describe("what is kept", () => {
  test("nobody who reads the database can read it, or use it for somebody else", async () => {
    const ann = await somebody()
    await ann.ask()
    const [waiting] = await server.sql<{ state: string; did: string; sealed: Buffer }[]>`select * from posting_asks`
    assert.equal(waiting?.did, ann.did)
    assert.doesNotMatch(waiting.sealed.toString("latin1"), /verifier|kty|dpopKey|"d"|back/)

    assert.equal((await ann.allow()).news, "ready")
    const [grant] = grantsOf(ann.did)
    const sealed = (await sealedFor(ann.did))!
    for (const how of ["latin1", "utf8", "base64", "hex"] as const) {
      const text = Buffer.from(sealed.toString("latin1"), "latin1").toString(how)
      for (const secret of [grant!.access, grant!.refresh!, "tok-", "ref-", "kty", "tokenSet", '"d"'])
        assert.ok(!text.includes(secret), `${secret} as ${how}`)
    }
    const columns = await server.sql<{ name: string }[]>`
      select column_name as name from information_schema.columns where table_name = 'posting' order by 1`
    assert.deepEqual(
      columns.map(({ name }) => name),
      ["busy", "busy_until", "did", "kept_at", "sealed"],
    )

    const seal = createSeal(keyFrom(POSTING_KEY)!)
    const opened = JSON.parse(seal.open(sealed, ann.did)!) as { tokenSet: Record<string, string>; dpopKey: object }
    assert.deepEqual([opened.tokenSet.access_token, opened.tokenSet.refresh_token], [grant!.access, grant!.refresh])
    assert.equal(seal.open(sealed, newDid()), null, "in the row of somebody else it does not open")
    assert.equal(createSeal(keyFrom("f".repeat(64))!).open(sealed, ann.did), null)

    await ann.allow()
    assert.notDeepEqual(await sealedFor(ann.did), sealed)
    const again = seal.seal("the same words", ann.did)
    assert.notDeepEqual(seal.seal("the same words", ann.did), again, "never sealed the same way twice")
  })

  test("with another key it is as good as not there, and goes", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    const other = server.posting({ key: "f".repeat(64) })
    const there = page(ann, server.another({ posting: other }))
    assert.equal(await there.state(), "ask")
    assert.equal(await count("posting"), 0)
    assert.equal(await other.turn(ann.did, async () => "written"), "ask")
    assert.equal(await ann.state(), "ask", "and the key from before does not bring it back")

    // Somebody has changed a row by hand, or it comes from somewhere else.
    assert.equal((await ann.allow()).news, "ready")
    await server.sql`update posting set sealed = sealed || '\\x00'::bytea`
    assert.deepEqual([await ann.state(), await count("posting")], ["ask", 0])
  })
})

describe("the permission goes back to Bluesky", () => {
  const isGone = async (did: string) => {
    assert.deepEqual([await sealedFor(did), grantsOf(did)], [undefined, []])
    assert.ok(fake.revoked.length > 0)
  }

  test("when they say stop", async () => {
    const [ann, ben] = [await somebody(), await somebody()]
    for (const each of [ann, ben]) assert.equal((await each.allow()).news, "ready")
    const { access } = grantsOf(ann.did)[0]!
    assert.equal(await ann.stop(), 200)
    await isGone(ann.did)
    assert.deepEqual(fake.revoked, [access])
    assert.deepEqual([await ann.state(), await ben.state(), grantsOf(ben.did).length], ["ask", "ready", 1])
    assert.equal(await ann.stop(), 200, "twice is as good as once")
    assert.equal(await posting.turn(ann.did, async () => "written"), "ask")
  })

  test("when they sign out of the last browser, and not before", async () => {
    const ann = await somebody()
    const phone = signIn(server.sql, { did: ann.did, id: ann.id })
    await phone.ready
    assert.equal((await ann.allow()).news, "ready")
    assert.equal(await page(phone).signOut(), 200)
    assert.deepEqual([await count("sessions"), await count("posting"), fake.revoked.length], [1, 1, 0])
    assert.equal(await ann.state(), "ready", "it is for the person, and not for one browser")
    assert.equal(await ann.signOut(), 200)
    assert.equal(await count("sessions"), 0)
    await isGone(ann.did)
  })

  test("when that last browser signs out under another name of the site, where nobody can write", async () => {
    const old = "http://old.cohere.test"
    const both = server.another({ posting, others: [old] })
    const ann = await somebody(both)
    assert.equal((await ann.allow()).news, "ready")
    // A second browser has signed in under the old name. Such a session is kept together with that name, and is good
    // there only: see sessions.ts.
    const token = randomUUID()
    const kept = createHash("sha256")
      .update(`${token} ${new URL(old).host}`)
      .digest("hex")
    await server.sql`insert into sessions (token_hash, user_id) values (${kept}, ${ann.id}::bigint)`
    const second = { ...ann, cookie: ann.cookie.replace(/session=[^;]*/, `session=${token}`) }
    assert.equal(await page(second, both, old).signOut(), 200)
    assert.deepEqual([await count("sessions"), await count("posting"), fake.revoked.length], [1, 1, 0])
    // The first one is from before the site moved, so it is good under both names, and it is the last.
    assert.equal(await page(ann, both, old).signOut(), 200)
    assert.equal(await count("sessions"), 0)
    await isGone(ann.did)
  })

  test("when they delete their account: first that, and then nothing of theirs is left", async () => {
    const [ann, ben] = [await somebody(), await somebody()]
    for (const each of [ann, ben]) assert.equal((await each.allow()).news, "ready")
    await ann.ask()
    await server.sql`insert into written (did, key, rkey) values (${ann.did}, ${"k".repeat(16)}, '3kaaaaaaaaaaa')`
    assert.equal((await ann.request("/api/me", undefined)).status, 404, "only a DELETE does it")
    // Bluesky hears of it while they are still here: if anything stops this halfway, they can do it again.
    const there: number[] = []
    fake.trouble = async (what) => {
      if (what === "revoke") there.push((await server.sql`select from users where did = ${ann.did}`).length)
      return undefined
    }
    assert.equal((await app.request("/api/me", { method: "DELETE", headers: headersOf(ann) })).status, 200)
    fake.trouble = null
    assert.deepEqual(there, [1], "Bluesky was told once, and before they went")
    await isGone(ann.did)
    for (const table of ["posting", "posting_asks", "written"] as const) {
      const left = await server.sql<{ did: string }[]>`select did from ${server.sql(table)}`
      assert.deepEqual(
        left.map(({ did }) => did).filter((did) => did === ann.did),
        [],
        table,
      )
    }
    assert.deepEqual([await ben.state(), grantsOf(ben.did).length], ["ready", 1])
  })

  test("when no browser is signed in as them any more, whatever became of their sessions", async () => {
    const [ann, ben] = [await somebody(), await somebody()]
    for (const each of [ann, ben]) assert.equal((await each.allow()).news, "ready")
    await server.sql`insert into posting_asks (state, sealed, created_at) values ('old', '\\x01', now() - interval '2 hours')`
    await server.sql`
      insert into written (did, key, rkey, created_at) values
        (${ben.did}, ${"a".repeat(16)}, '3kaaaaaaaaaaa', now() - interval '25 hours'),
        (${ben.did}, ${"b".repeat(16)}, '3kaaaaaaaaaab', now() - interval '23 hours')`
    await server.refresher.round()
    assert.deepEqual([await count("posting"), fake.revoked.length], [2, 0], "everybody is still signed in")
    assert.deepEqual([await count("posting_asks"), await count("written")], [0, 1], "what has had its time is gone")

    await server.sql`delete from sessions where user_id = ${ann.id}::bigint`
    await server.refresher.round()
    await isGone(ann.did)
    assert.deepEqual([await ben.state(), grantsOf(ben.did).length], ["ready", 1])
  })

  test("what was only kept for a while goes after that, also where nobody can write any more", async () => {
    const ann = await somebody()
    const kept = async () => {
      const notes = await server.sql<{ rkey: string }[]>`select rkey from written order by rkey`
      const asks = await server.sql<{ state: string }[]>`select state from posting_asks order by state`
      return [notes.map(({ rkey }) => rkey), asks.map(({ state }) => state)]
    }
    const leave = () => server.sql`
      with notes as (
        insert into written (did, key, rkey, created_at) values
          (${ann.did}, 'a-key-from-yesterday', 'old', now() - interval '25 hours'),
          (${ann.did}, 'a-key-from-today', 'new', now() - interval '23 hours')
        on conflict do nothing)
      insert into posting_asks (state, did, sealed, created_at) values
        ('old', ${ann.did}, '\\x00', now() - interval '61 minutes'), ('new', ${ann.did}, '\\x00', now() - interval '59 minutes')
      on conflict do nothing`
    await leave()
    assert.deepEqual(await kept(), [
      ["new", "old"],
      ["new", "old"],
    ])
    // A server without the key does this much, and no more.
    await tidyUp(server.sql)
    assert.deepEqual(await kept(), [["new"], ["new"]])
    await leave()
    await posting.sweep()
    assert.deepEqual(await kept(), [["new"], ["new"]])
  })

  test("and if Bluesky does not hear of it, it is gone from here all the same", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    // Bluesky has forgotten where to hand things back.
    fake.trouble = (what) => (what === "directions" ? 500 : undefined)
    fake.people.length = 0
    assert.equal(await ann.stop(), 200)
    assert.deepEqual([await count("posting"), await ann.state()], [0, "ask"])
  })

  test("and it does not come back with a new token that another server was fetching at that moment", async () => {
    const ann = await somebody()
    // So short that it has as good as run out when it comes.
    fake.lifetime = 1
    assert.equal((await ann.allow()).news, "ready")
    fake.lifetime = 3600
    // Another server is asking Bluesky for a new token for her, and Bluesky takes its time.
    const gate = Promise.withResolvers<void>()
    fake.trouble = async (what) => (what === "refresh" ? void (await gate.promise) : undefined)
    const using = use(server.posting(), ann.did)
    await until(() => fake.log.includes("refresh"), "the other server is renewing her token")

    // She says stop on a server that does not get to tell Bluesky: the other one is at it, and before that is over
    // this one has ended, as the older of two servers does in every deployment.
    const never = { hold: () => new Promise<never>(() => {}) }
    const leaving = page(ann, server.another({ posting: server.posting({ locks: never, giveBackMs: 50 }) }))
    assert.equal(await leaving.stop(), 200)
    assert.deepEqual([await sealedFor(ann.did), await ann.state()], [undefined, "ask"])

    // Now the new token comes. There is nothing left to keep it for, so it goes back to Bluesky, and her yes with it.
    gate.resolve()
    assert.equal(await using, "ask")
    assert.deepEqual([await sealedFor(ann.did), await ann.state(), grantsOf(ann.did)], [undefined, "ask", []])
    assert.equal(fake.revoked.length, 1)
    assert.equal(await posting.turn(ann.did, async () => "written"), "ask")
  })
})

describe("two servers at once", () => {
  test("what one of them does under a name, the other one waits for", async () => {
    const [one, other] = [server.locks(), server.locks()]
    const order: string[] = []
    const gate = Promise.withResolvers<void>()
    const first = one.hold("somebody", async () => {
      order.push("one begins")
      await gate.promise
      order.push("one ends")
      return 1
    })
    await until(() => order.length === 1, "the first one holds it")
    const second = other.hold("somebody", async () => order.push("the other one") && 2)
    const third = one.hold("somebody", async () => order.push("one again") && 3)
    await other.hold("somebody else", async () => order.push("another name"))
    await sleep(150)
    assert.deepEqual(order, ["one begins", "another name"])
    gate.resolve()
    assert.deepEqual([await first, await second, await third], [1, 2, 3])
    assert.deepEqual(order.slice(0, 3), ["one begins", "another name", "one ends"])

    await assert.rejects(
      one.hold("somebody", async () => Promise.reject(new Error("it broke"))),
      /it broke/,
    )
    assert.equal(await other.hold("somebody", async () => "free again"), "free again")
  })

  test("however many names are held, and for however long, every other name is free", async () => {
    const [one, other] = [server.locks(), server.locks()]
    const gate = Promise.withResolvers<void>()
    let holding = 0
    // People whose own server takes its time to hand out a new token. Each of them holds their own name for that long.
    const slow = Array.from({ length: 12 }, (_, n) =>
      one.hold(`somebody slow ${n}`, async () => {
        holding++
        await gate.promise
      }),
    )
    try {
      await until(() => holding === slow.length, "each of them holds their own name")
      const asked = Date.now()
      assert.equal(await one.hold("somebody else", async () => "written"), "written")
      assert.ok(Date.now() - asked < 1_000, "nobody else waits for any of them")
      // And each of those names is held for real, although it is one connection that holds them all.
      let taken = false
      const waiting = other.hold("somebody slow 7", async () => {
        taken = true
      })
      await sleep(200)
      assert.equal(taken, false)
      gate.resolve()
      await waiting
    } finally {
      gate.resolve()
      await Promise.all(slow)
    }
    assert.equal(await other.hold("somebody slow 7", async () => "free again"), "free again")
  })

  test("nobody waits for a name for ever, and whoever gives up has changed nothing", async () => {
    const [one, hasty] = [server.locks(), server.locks({ patienceMs: 300 })]
    const gate = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const first = one.hold("somebody", async () => {
      held.resolve()
      await gate.promise
      return "done"
    })
    await held.promise
    let begun = false
    const late = hasty.hold("somebody", async () => {
      begun = true
    })
    await assert.rejects(late, /held the lock for too long/)
    assert.equal(begun, false, "what it wanted to do was never begun")
    gate.resolve()
    assert.equal(await first, "done")
    assert.equal(await hasty.hold("somebody", async () => "its turn now"), "its turn now")
  })

  test("a server that loses its connection to the database has let go of everything, and goes on with a new one", async () => {
    const [one, other] = [server.locks(), server.locks()]
    const gate = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const first = one.hold("somebody", async () => {
      held.resolve()
      await gate.promise
      return "done"
    })
    await held.promise
    // The database ends the connections that locks are held on, as it does for all of them when it restarts.
    await server.sql`
      select pg_terminate_backend(pid) from pg_stat_activity
      where datname = current_database() and application_name = 'cohere-locks'`
    assert.equal(await other.hold("somebody", async () => "free"), "free", "the database has let go of the name")
    gate.resolve()
    assert.equal(await first, "done", "and what was under way ends as it would have")
    // One connection for good does not mean that very one: the next name is held on a new one.
    assert.equal(await one.hold("somebody", async () => "held again"), "held again")
    let taken = false
    const [again, holding] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()]
    const second = one.hold("somebody", async () => {
      holding.resolve()
      await again.promise
    })
    await holding.promise
    const waiting = other.hold("somebody", async () => {
      taken = true
    })
    await sleep(200)
    assert.equal(taken, false, "and it is held for real")
    again.resolve()
    await Promise.all([second, waiting])
  })

  test("the tokens are only ever touched by one of them: a token that has run out is renewed once", async () => {
    const ann = await somebody()
    // So short that it has as good as run out when it comes.
    fake.lifetime = 1
    assert.equal((await ann.allow()).news, "ready")
    fake.lifetime = 3600
    const [before, old] = [await sealedFor(ann.did), grantsOf(ann.did)[0]!.access]
    const second = server.posting()

    // The first one is asking Bluesky for a new token. That takes a moment.
    fake.trouble = async (what) => (what === "refresh" ? void (await sleep(300)) : undefined)
    const one = use(posting, ann.did)
    await until(() => fake.log.includes("refresh"), "the first one is renewing the token")
    // As if it had died meanwhile: its turn is over, and the second one takes it.
    await server.sql`update posting set busy_until = now() - interval '1 minute'`
    const other = use(second, ann.did)
    assert.deepEqual([await one, await other], [200, 200])

    assert.equal(
      fake.log.filter((what) => what === "refresh").length,
      1,
      "the second one found the new one in the database",
    )
    const [grant] = grantsOf(ann.did)
    assert.ok(grant && grant.access !== old, "Bluesky has not taken the yes back, as it does if a token comes twice")
    const kept = (await sealedFor(ann.did))!
    assert.notDeepEqual(kept, before)
    const { tokenSet } = JSON.parse(createSeal(keyFrom(POSTING_KEY)!).open(kept, ann.did)!)
    assert.deepEqual(
      [tokenSet.access_token, tokenSet.refresh_token],
      [grant.access, grant.refresh],
      "the new one is kept",
    )

    fake.log.length = 0
    assert.deepEqual([await use(posting, ann.did), await use(second, ann.did)], [200, 200])
    assert.ok(!fake.log.includes("refresh"), "and it lasts")
  })

  test("the client waits for that lock, under the name that all servers know", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    const gate = Promise.withResolvers<void>()
    const held = Promise.withResolvers<void>()
    const holding = server.locks().hold(`@atproto-oauth-client-${ann.did}`, async () => {
      held.resolve()
      await gate.promise
    })
    await held.promise
    let done = false
    const turn = use(posting, ann.did).then((status) => {
      done = true
      return status
    })
    await sleep(200)
    assert.equal(done, false)
    gate.resolve()
    assert.equal(await turn, 200)
    await holding
  })

  test("one of them at a time writes for somebody, and the other one hears that it is busy", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    const second = server.posting()
    const gate = Promise.withResolvers<void>()
    const begun = Promise.withResolvers<void>()
    const one = posting.turn(ann.did, async ({ still }) => {
      begun.resolve()
      await gate.promise
      return still()
    })
    await begun.promise
    assert.equal(await second.turn(ann.did, async () => "written"), "busy")
    assert.equal(await posting.turn(ann.did, async () => "written"), "busy")
    gate.resolve()
    assert.equal(await one, true, "it was its turn until the end")
    assert.equal(await second.turn(ann.did, async () => "written"), "written")

    // A server that dies in the middle of it does not keep them from writing for good.
    const dead = posting.turn(ann.did, async ({ still }) => {
      await server.sql`update posting set busy_until = now() - interval '1 second'`
      assert.equal(await second.turn(ann.did, async () => "taken over"), "taken over")
      return still()
    })
    assert.equal(await dead, true, "nobody else was at it any more, so it is its turn again")
    assert.equal(await posting.turn(newDid(), async () => "written"), "ask")
  })
})

describe("a token", () => {
  test("that has run out long before anybody expected it is renewed, and the new one is kept", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    const before = await sealedFor(ann.did)
    fake.expire()
    assert.equal(await use(posting, ann.did), 200)
    assert.deepEqual(
      fake.log.filter((what) => ["uploadBlob", "refresh"].includes(what)),
      ["refresh", "uploadBlob"],
      "the first try was turned away, and the second one got through",
    )
    assert.notDeepEqual(await sealedFor(ann.did), before)
    fake.log.length = 0
    assert.equal(await use(server.posting(), ann.did), 200)
    assert.deepEqual(fake.log, ["uploadBlob"], "another server has it from the database")
  })

  test("that cannot be renewed because the yes is over: they are asked again, and nothing is left", async () => {
    const [ann, ben] = [await somebody(), await somebody()]
    fake.lifetime = 1
    for (const each of [ann, ben]) assert.equal((await each.allow()).news, "ready")
    fake.lifetime = 3600
    // They have taken it back at Bluesky, in the settings there.
    fake.grants.delete(grantsOf(ann.did)[0]!.id)
    assert.equal(await use(posting, ann.did), "ask")
    assert.deepEqual([await sealedFor(ann.did), await ann.state()], [undefined, "ask"])

    // Or Bluesky is only out of order right now. Then nothing is thrown away.
    fake.trouble = (what) => (what === "refresh" ? 500 : undefined)
    await assert.rejects(use(posting, ann.did === ben.did ? "" : ben.did))
    assert.equal(await ben.state(), "ready")
    fake.trouble = null
    assert.equal(await use(posting, ben.did), 200)
  })

  test("that could not be renewed because the connection broke is as good as before: nobody has said no", async () => {
    const ann = await somebody()
    fake.lifetime = 1
    assert.equal((await ann.allow()).news, "ready")
    fake.lifetime = 3600
    const [kept, grant] = [await sealedFor(ann.did), { ...grantsOf(ann.did)[0]! }]
    // Something on the way to Bluesky gives up in the middle of it, and no reply ever comes.
    fake.trouble = (what) => (what === "refresh" ? "hang up" : undefined)
    await assert.rejects(use(posting, ann.did), "that is trouble on the way, and not the end of her yes")
    assert.ok(fake.log.includes("refresh"))
    assert.deepEqual([await sealedFor(ann.did), await ann.state()], [kept, "ready"], "what is kept stays")
    assert.deepEqual(grantsOf(ann.did), [grant], "and Bluesky still has what the site comes back with")
    fake.trouble = null
    assert.equal(await use(posting, ann.did), 200, "so the next try gets through")
    assert.equal(fake.revoked.length, 0)
  })

  test("that Bluesky no longer takes, although it is not old: they are asked again", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    fake.grants.clear()
    assert.equal(await use(posting, ann.did), 401, "their server says no")
    assert.deepEqual([await sealedFor(ann.did), await ann.state()], [undefined, "ask"])
  })

  test("is waited for longer than a sign-in would be", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    // Signing in gives every server five seconds. Writing a post can take longer than that, and must not be cut off.
    fake.trouble = async (what) => (what === "uploadBlob" ? void (await sleep(5_500)) : undefined)
    assert.equal(await use(posting, ann.did), 200)
    const hasty = server.posting({ patienceMs: 200 })
    fake.trouble = async (what) => (what === "uploadBlob" ? void (await sleep(1_000)) : undefined)
    await assert.rejects(use(hasty, ann.did))
  })

  test("is never taken to an address inside, wherever somebody's server says it is", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    // Anybody can run a server of their own for their account, and it says itself where it is. This one names an
    // address that only answers from inside: where many a cloud hands its secrets to whatever runs in it.
    const [seal, inside] = [createSeal(keyFrom(POSTING_KEY)!), "https://169.254.169.254"]
    const kept = JSON.parse(seal.open((await sealedFor(ann.did))!, ann.did)!) as { tokenSet: Record<string, unknown> }
    kept.tokenSet = { ...kept.tokenSet, iss: inside, aud: inside }
    await server.sql`update posting set sealed = ${seal.seal(JSON.stringify(kept), ann.did)} where did = ${ann.did}`

    // The way it runs in production, where nothing plays Bluesky. In all other tests something does, on this very
    // computer, and only for that are such addresses let through.
    const careful = createPosting({
      sql: server.sql,
      bluesky: { standIn: null },
      origin: () => ORIGIN,
      key: keyFrom(POSTING_KEY)!,
      locks: server.locks(),
      patienceMs: 2_000,
    })
    const refused = await careful
      .turn(ann.did, async () => "written")
      .then(
        () => null,
        (error: unknown) => error,
      )
    assert.match(reasonOf(refused), /non-unicast address/, "it was turned away before anything was sent")
    assert.equal(await ann.state(), "ready", "and what is kept stays: nobody has said that it is over")
  })
})

describe("the made-up Bluesky takes no more than the real one, so that all of this means something", () => {
  const [POST, CREATE, UPLOAD] = [
    "app.bsky.feed.post",
    "/xrpc/com.atproto.repo.createRecord",
    "/xrpc/com.atproto.repo.uploadBlob",
  ] as const
  /** Sends this to their own server in their name, and says how that went: the status, and what it says is wrong. */
  const send = (did: string, path: typeof CREATE | typeof UPLOAD, body: object, type = "application/json") =>
    posting.turn(did, async ({ send }) => {
      const init = { method: "POST", headers: { "Content-Type": type } }
      const sent = await send(path, { ...init, body: isBytes(body) ? body : JSON.stringify(body) })
      return sent && [sent.status, ((await sent.json()) as { error?: string }).error ?? null]
    })
  const isBytes = (body: object): body is Uint8Array<ArrayBuffer> => body instanceof Uint8Array
  const post = () => ({ $type: POST, text: "Hello", createdAt: new Date().toISOString() })

  test("a record: only a post, in their own name, once, and with everything that a post needs", async () => {
    const [ann, ben] = [await somebody(), await somebody()]
    assert.equal((await ann.allow()).news, "ready")
    const written = fake.written.length
    const create = (record: unknown, more: object = {}) =>
      send(ann.did, CREATE, { repo: ann.did, collection: POST, rkey: newKey(), record, ...more })

    const rkey = newKey()
    assert.deepEqual(await create(post(), { rkey }), [200, null])
    // The real one calls this a failure of its own, and not something wrong with what was sent.
    assert.deepEqual(await create(post(), { rkey }), [500, "InternalServerError"], "there is one by that name already")
    assert.deepEqual(await create(post(), { rkey: "not a key" }), [400, "InvalidRequest"])
    assert.deepEqual(await create(post(), { repo: ben.did }), [401, "AuthenticationRequired"], "it is not theirs")
    const like = { $type: "app.bsky.feed.like", createdAt: new Date().toISOString(), subject: {} }
    assert.deepEqual(await create(like, { collection: "app.bsky.feed.like" }), [403, "ScopeMissingError"])

    const place = { uri: `at://${ben.did}/${POST}/3kaaaaaaaaaaa`, cid: fake.cid("anything") }
    const card = { uri: "https://example.com/", title: "A page", description: "About something." }
    const thumb = { $type: "blob", ref: { $link: fake.cid("nothing") }, mimeType: "image/png", size: 3 }
    const wrong: [what: string, record: object, error?: string][] = [
      ["it says that it is something else", { ...post(), $type: "app.bsky.feed.like" }],
      ["it says nothing", { $type: POST, createdAt: new Date().toISOString() }],
      ["it is too long", { ...post(), text: "a".repeat(301) }],
      ["it does not say when", { $type: POST, text: "Hello" }],
      ["it says when in words", { ...post(), createdAt: "yesterday" }],
      ["its languages are no list", { ...post(), langs: "en" }],
      ["its language only looks like the name of one", { ...post(), langs: ["en", "en-us-ab"] }],
      ["half a character is left in it", { ...post(), text: "Half \ud83d of it" }],
      ["a link is nowhere in it", { ...post(), facets: [{ index: { byteStart: -1, byteEnd: 2 }, features: [{}] }] }],
      ["an answer does not name what it answers", { ...post(), reply: { root: place, parent: { uri: place.uri } } }],
      ["a card has no title", { ...post(), embed: { $type: "app.bsky.embed.external", external: { uri: card.uri } } }],
      [
        "a picture was never uploaded",
        { ...post(), embed: { $type: "app.bsky.embed.external", external: { ...card, thumb } } },
        "BlobNotFound",
      ],
    ]
    for (const [what, record, error = "InvalidRequest"] of wrong)
      assert.deepEqual(await create(record), [400, error], what)
    assert.equal(fake.written.length, written + 1, "and of all that, one post was written")

    // A whole one, with all that a post from here can have, is taken.
    const fine = { ...post(), langs: ["en", "pt-BR", "zh-Hant-TW"], reply: { root: place, parent: place } }
    assert.deepEqual(await create(fine), [200, null])
  })

  test("a file: only the kind that was allowed, and a token only from the site that it was given to", async () => {
    const ann = await somebody()
    assert.equal((await ann.allow()).news, "ready")
    const bytes = new Uint8Array([1, 2, 3])
    assert.deepEqual(await send(ann.did, UPLOAD, bytes, "image/png"), [200, null])
    assert.deepEqual(await send(ann.did, UPLOAD, bytes, "image/jpeg"), [403, "ScopeMissingError"])
    assert.deepEqual(await send(ann.did, UPLOAD, bytes, "video/mp4"), [403, "ScopeMissingError"])

    // A token is good for the key that it was made for, and for no other. Whoever has got hold of the token alone,
    // from a log or a copy of something, gets nowhere with it.
    const seal = createSeal(keyFrom(POSTING_KEY)!)
    type Kept = { dpopJwk: webcrypto.JsonWebKey; tokenSet: { access_token: string } }
    const kept = JSON.parse(seal.open((await sealedFor(ann.did))!, ann.did)!) as Kept
    const [access, written] = [kept.tokenSet.access_token, fake.written.length]
    const attempt = (headers: Record<string, string>) =>
      fetch(fake.url + CREATE, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...headers },
        body: JSON.stringify({ repo: ann.did, collection: POST, record: post() }),
      })
    const bare = await attempt({ authorization: `DPoP ${access}` })
    assert.equal(bare.status, 401, "nothing shows that whoever sends it has the key")
    assert.equal((await attempt({ authorization: `Bearer ${access}` })).status, 401)
    assert.equal((await attempt({})).status, 401)
    const proof = (key: KeyObject) => proofOf(key, access, bare.headers.get("dpop-nonce")!, fake.url + CREATE)
    const stranger = generateKeyPairSync("ec", { namedCurve: "P-256" }).privateKey
    const theft = await attempt({ authorization: `DPoP ${access}`, dpop: proof(stranger) })
    assert.deepEqual(
      [theft.status, theft.headers.get("www-authenticate")?.split(",")[0]],
      [401, 'DPoP error="invalid_token"'],
    )
    assert.equal(fake.written.length, written)
    // The very same with the key that it was made for is taken. So it was the key that made the difference.
    const own = createPrivateKey({ key: kept.dpopJwk, format: "jwk" })
    assert.equal((await attempt({ authorization: `DPoP ${access}`, dpop: proof(own) })).status, 200)
    assert.equal(fake.written.length, written + 1)
  })
})

/** What a site sends along with a token, to show that it has the key that the token was made for. */
function proofOf(key: KeyObject, token: string, nonce: string, address: string): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url")
  const head = part({ typ: "dpop+jwt", alg: "ES256", jwk: createPublicKey(key).export({ format: "jwk" }) })
  const ath = createHash("sha256").update(token).digest("base64url")
  const body = part({ htm: "POST", htu: address, iat: Math.floor(Date.now() / 1000), jti: randomUUID(), nonce, ath })
  const signature = sign("sha256", Buffer.from(`${head}.${body}`), { key, dsaEncoding: "ieee-p1363" })
  return `${head}.${body}.${signature.toString("base64url")}`
}

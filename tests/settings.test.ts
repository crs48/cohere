import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { randomUUID } from "node:crypto"
import { once } from "node:events"
import { get } from "node:http"
import { after, before, test } from "node:test"
import { connect } from "../server/db.ts"
import { HOME_HEADER, PROTOCOL, PROTOCOL_HEADER, WHO_HEADER } from "../shared/protocol.ts"
import { REVIEW_HEADER } from "../shared/review.ts"
import type { PostingAskReply, PostingState, WriteReply } from "../shared/talk.ts"
import { startBluesky } from "./bluesky.ts"
import {
  handleOf,
  headersOf,
  heldUp,
  NOWHERE,
  newDatabase,
  newDid,
  newQuestion,
  POSTING_KEY,
  root,
  signIn,
  until,
} from "./helpers.ts"

/** The server the way it is started in production, with nothing but settings. */

const KEY = "correct horse battery staple"

let database: Awaited<ReturnType<typeof newDatabase>>
before(async () => {
  database = await newDatabase()
})
after(() => database.drop())

/** Starts it, does something with it, stops it, and returns what it has written meanwhile. */
async function run(
  settings: Record<string, string>,
  visit: (site: string, stop: () => void) => Promise<void>,
): Promise<string> {
  const { NEW_QUESTIONS: _, REVIEW_KEY: __, PUBLIC_URL: ___, RAILWAY_PUBLIC_DOMAIN: ____, ...all } = process.env
  const { OTHER_URLS: _____, REVIEWER_DIDS: ______, ...env } = all
  const given = { DATABASE_URL: database.url, NODE_ENV: "production", PORT: "0", BLUESKY_API: NOWHERE }
  const server = spawn(process.execPath, ["--no-warnings", "server/main.ts"], {
    cwd: root,
    env: { ...env, ...given, ...settings },
  })
  let said = ""
  const port = new Promise<string>((done, fail) => {
    server.once("exit", () => fail(new Error(`The server did not start:\n${said}`)))
    for (const output of [server.stdout, server.stderr]) {
      output.on("data", (text) => {
        said += text
        const [, port] = said.match(/listening on port (\d+)/) ?? []
        if (port) done(port)
      })
    }
  })
  const stop = () => void server.kill()
  try {
    await visit(`http://127.0.0.1:${await port}`, stop)
  } finally {
    stop()
    if (server.exitCode === null) await once(server, "exit")
  }
  assert.equal(server.exitCode, 0, "it was told to stop, and did, in its own time")
  return said
}

const headers = { [PROTOCOL_HEADER]: String(PROTOCOL), "content-type": "application/json" }
/** What becomes of a new question. */
async function ask(site: string, body: string): Promise<string> {
  const sql = connect(database.url, { max: 1 })
  const { who, cookie, ready } = signIn(sql)
  await ready.finally(() => sql.end())
  const question = newQuestion(body, "ai-safety")
  const push = { epoch: null, since: 0, votesSince: 0, votes: [], questions: [question] }
  const init = { method: "POST", headers: { ...headers, [WHO_HEADER]: who, cookie }, body: JSON.stringify(push) }
  const response = await fetch(`${site}/api/push`, init)
  return ((await response.json()) as { asked: { status: string }[] }).asked[0]!.status
}
const open = async (site: string, key: string) =>
  (await fetch(`${site}/api/review`, { headers: { ...headers, [REVIEW_HEADER]: encodeURIComponent(key) } })).status

test("new private submissions are rejected even with the former instant publication setting", async () => {
  const nobody = await run({}, async (site) => {
    assert.equal(await ask(site, "Does this one have to wait?"), "rejected")
    assert.equal(await open(site, KEY), 404)
  })
  assert.match(nobody, /Nobody can review proposals without REVIEW_KEY or REVIEWER_DIDS\./)

  const short = await run({ REVIEW_KEY: "swordfish", NEW_QUESTIONS: "yes" }, async (site) => {
    assert.equal(await ask(site, "Does this one have to wait as well?"), "rejected")
    assert.equal(await open(site, "swordfish"), 404, "easy to guess is as good as none")
  })
  assert.match(short, /REVIEW_KEY is too short to be safe\. It needs 20 characters\.\nNobody can review proposals/)
  assert.doesNotMatch(short, /swordfish/, "not even a bad key is written down")

  const ready = await run({ REVIEW_KEY: ` ${KEY}\n` }, async (site) => {
    assert.equal(await open(site, KEY), 200)
    assert.equal(await open(site, "something else entirely"), 403)
  })
  assert.doesNotMatch(ready, /REVIEW_KEY|horse|something else/)

  const live = await run(
    { NEW_QUESTIONS: "Live", REVIEW_KEY: KEY, PROPOSAL_DID: "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa" },
    async (site) => {
      assert.equal(await ask(site, "Is this one there at once?"), "rejected")
    },
  )
  assert.doesNotMatch(live, /REVIEW_KEY/)
})

test("named reviewers need only their own accounts and a mistake in the list cannot turn the key back on", async () => {
  const did = newDid()
  const other = newDid()
  const log = await run({ REVIEWER_DIDS: ` ${did},\n${other} ` }, async (site) => {
    const sql = connect(database.url, { max: 1 })
    try {
      for (const reviewer of [did, other]) {
        const account = signIn(sql, { did: reviewer })
        await account.ready
        const queue = await fetch(`${site}/api/review`, { headers: headersOf(account) })
        assert.equal(queue.status, 200)
      }
    } finally {
      await sql.end()
    }
  })
  assert.doesNotMatch(log, /did:|Nobody can review proposals/)
  for (const REVIEWER_DIDS of [`${did}, a.handle.test`, ","]) {
    await assert.rejects(
      run({ REVIEWER_DIDS, REVIEW_KEY: KEY }, async () => {}),
      /REVIEWER_DIDS must contain account DIDs/,
    )
  }
})

test("a server that has to stop answers whoever is waiting, and then it is gone", async () => {
  const sql = connect(database.url, { max: 2 })
  const { promise: held, resolve: letGo } = Promise.withResolvers<void>()
  try {
    await run({}, async (site, stop) => {
      const { who, cookie, ready } = signIn(sql)
      await ready
      const listening = await fetch(`${site}/api/live?protocol=${PROTOCOL}`)
      const locked = Promise.withResolvers<void>()
      const lock = sql.begin(async (tx) => {
        // Whatever sends the news to everybody never looks at these, so it does not have to wait as well.
        await tx`lock table votes`
        locked.resolve()
        await held
      })
      lock.catch(() => {}) // Whoever waits for it below hears of it.
      await locked.promise
      const waiting = fetch(`${site}/api/sync`, { headers: { ...headers, [WHO_HEADER]: who, cookie } })
      await until(async () => (await heldUp(sql)) === 1, "somebody waits for an answer")
      stop()
      await listening.text()
      const isOpen = () =>
        fetch(`${site}/healthz`).then(
          () => true,
          () => false,
        )
      await until(async () => !(await isOpen()), "nobody new gets in")
      letGo()
      await lock
      const answer = (await (await waiting).json()) as { questions: unknown[] }
      assert.ok(answer.questions.length > 0)
    })
  } finally {
    letGo()
    await sql.end()
  }
})

test("the site knows the other names that lead to it, and says under each of them where it lives", async () => {
  const settings = {
    PUBLIC_URL: "https://polls.test",
    OTHER_URLS: " https://www.polls.test,https://polls.up.railway.app/ ",
  }
  await run(settings, async (site) => {
    /** Where the site says it lives to somebody who found it under this name. */
    const homeFor = (host: string) =>
      new Promise<string | undefined>((done, fail) => {
        const asked = get(`${site}/api/nothing`, { headers: { host } }, (answer) => {
          answer.resume()
          done(answer.headers[HOME_HEADER] as string | undefined)
        })
        asked.on("error", fail)
      })
    assert.equal(await homeFor("www.polls.test"), "https://polls.test")
    assert.equal(await homeFor("polls.up.railway.app"), "https://polls.test")
    assert.equal(await homeFor("polls.test"), undefined, "at its own address there is nothing to say")
    assert.equal(await homeFor("elsewhere.test"), undefined)
  })
  for (const OTHER_URLS of ["www.polls.test", "https://www.polls.test ftp://polls.test"])
    await assert.rejects(
      run({ OTHER_URLS }, async () => {}),
      /OTHER_URLS has to be addresses/,
    )
})

test("Bluesky is told where the site is", async () => {
  /** What the site says about itself, if there is anything that Bluesky could look at. */
  const describe = async (site: string) => {
    const response = await fetch(`${site}/oauth-client-metadata.json`)
    return response.ok ? ((await response.json()) as { client_id: string; redirect_uris: string[] }) : response.status
  }
  const at = async (settings: Record<string, string>, origin: string) => {
    await run(settings, async (site) => {
      const { client_id, redirect_uris } = (await describe(site)) as Exclude<
        Awaited<ReturnType<typeof describe>>,
        number
      >
      assert.deepEqual(
        [client_id, ...redirect_uris],
        [`${origin}/oauth-client-metadata.json`, `${origin}/api/signin/callback`],
      )
    })
  }
  await at({ RAILWAY_PUBLIC_DOMAIN: "polls.up.railway.app" }, "https://polls.up.railway.app")
  await at({ RAILWAY_PUBLIC_DOMAIN: "polls.up.railway.app", PUBLIC_URL: " https://polls.test/ " }, "https://polls.test")
  for (const settings of [{}, { PUBLIC_URL: "http://127.0.0.1:5173" }] as Record<string, string>[])
    await run(settings, async (site) => assert.equal(await describe(site), 404))
  // Whoever finds the site through a proxy is not on this computer, so that is not where to send them back to.
  const lost = await run({ BEHIND_PROXY: "1" }, async () => {})
  assert.match(lost, /Nobody can sign in until PUBLIC_URL says where the site is\./)
  for (const PUBLIC_URL of ["http://polls.test", "polls.test", "http://localhost:3000"])
    await assert.rejects(
      run({ PUBLIC_URL }, async () => {}),
      /PUBLIC_URL has to be the address of the site/,
    )
})

/** Whether somebody who asks from this browser could write on Bluesky from here. */
const posting = async (site: string, mine: Record<string, string> = headers) =>
  ((await (await fetch(`${site}/api/posting`, { headers: mine })).json()) as PostingState).state
/** What the site says about itself to a Bluesky that is asked to let it post. */
const aboutPosting = async (site: string) => {
  const response = await fetch(`${site}/oauth-client-posting.json`)
  return response.ok ? ((await response.json()) as { client_id: string; scope: string }) : response.status
}

test("nobody can post on Bluesky from here unless POSTING_KEY is a whole key", async () => {
  const https = { PUBLIC_URL: "https://polls.test" }
  const without = await run(https, async (site) => {
    assert.deepEqual([await posting(site), await aboutPosting(site)], ["off", 404])
    assert.equal((await fetch(`${site}/api/posting/callback?state=x&code=y`, { redirect: "manual" })).status, 404)
  })
  assert.doesNotMatch(without, /POSTING_KEY/, "which is how it is for whoever has never heard of it")

  // Half a key, a password, a key with a letter that is none: the server says so once, and goes on without.
  for (const wrong of [POSTING_KEY.slice(1), "correct horse battery staple", `${POSTING_KEY.slice(2)}xy`]) {
    const said = await run({ ...https, POSTING_KEY: wrong }, async (site) => {
      assert.deepEqual([await posting(site), await aboutPosting(site)], ["off", 404])
      assert.equal((await fetch(`${site}/healthz`)).status, 200)
    })
    assert.match(said, /POSTING_KEY has to be 64 hex characters \(32 bytes\)\. Until it is, nobody can post/)
    assert.ok(!said.includes(wrong) && !said.includes("horse"), "not even a bad key is written down")
  }

  const withIt = await run({ ...https, POSTING_KEY: ` ${POSTING_KEY.toUpperCase()}\n` }, async (site) => {
    assert.equal(await posting(site), "sign-in")
    assert.deepEqual(await aboutPosting(site), {
      ...((await aboutPosting(site)) as object),
      client_id: "https://polls.test/oauth-client-posting.json",
      scope: "atproto repo:app.bsky.feed.post?action=create blob:image/png",
    })
    // Signing in is another matter, and says about itself what it always has.
    const signingIn = (await (await fetch(`${site}/oauth-client-metadata.json`)).json()) as { scope: string }
    assert.equal(signingIn.scope, "atproto")
  })
  assert.doesNotMatch(withIt, /POSTING_KEY|0123456789abcdef/i)
})

test("with a key, somebody lets the site post for them, writes, and takes that back again", async () => {
  const bluesky = await startBluesky()
  const sql = connect(database.url, { max: 2 })
  try {
    const said = await run({ POSTING_KEY, BLUESKY_API: bluesky.url }, async (site) => {
      const did = newDid()
      bluesky.people.push({ did, handle: handleOf(did), follows: [] })
      const account = signIn(sql, { did })
      await account.ready
      const mine = { ...headersOf(account), "content-type": "application/json" }
      const send = (path: string, body: unknown) =>
        fetch(`${site}/api/${path}`, { method: "POST", headers: mine, body: JSON.stringify(body) })
      const [{ id } = { id: "" }] = await sql<{ id: string }[]>`
        select id from questions where status = 'live' order by id limit 1`
      const draft = { key: randomUUID(), text: "Written from here, through the server as it runs in production." }

      assert.equal(await posting(site, mine), "ask")
      assert.deepEqual(await (await send(`talk/${id}/post`, draft)).json(), { problem: "ask" })
      const asked = (await (await send("posting/ask", { back: `/q/${id}` })).json()) as PostingAskReply
      assert.ok("url" in asked, JSON.stringify(asked))
      // They say yes over there, and their browser is sent back to where they came from.
      const back = await fetch(bluesky.decide(asked.url, did), {
        headers: { cookie: account.cookie },
        redirect: "manual",
      })
      assert.deepEqual([back.status, back.headers.get("location")], [303, `${site}/q/${id}?posting=ready`])
      assert.equal(await posting(site, mine), "ready")
      assert.deepEqual(
        bluesky.asked.map(({ scope }) => scope),
        ["atproto repo:app.bsky.feed.post?action=create blob:image/png"],
      )

      const reply = (await (await send(`talk/${id}/post`, draft)).json()) as WriteReply
      assert.ok("post" in reply, JSON.stringify(reply))
      assert.deepEqual([bluesky.written.length, bluesky.written[0]?.uri, reply.root], [1, reply.post.uri, null])
      // The card is the one of the question, with the picture that this server draws of it.
      const { external } = bluesky.written[0]!.record.embed as unknown as {
        external: { uri: string; title: string; thumb: { ref: { $link: string }; size: number } }
      }
      const [question] = await sql<{ body: string }[]>`select body from questions where id = ${id}`
      assert.deepEqual([external.uri, external.title], [`${site}/q/${id}`, question!.body])
      const picture = bluesky.blobs.get(external.thumb.ref.$link)!
      assert.deepEqual([...picture.bytes.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], "a PNG")
      assert.ok(picture.bytes.length === external.thumb.size && picture.bytes.length < 1_000_000)
      // Sent again, as when the answer got lost on its way: it is still one post.
      assert.deepEqual(await (await send(`talk/${id}/post`, draft)).json(), reply)
      assert.equal(bluesky.written.length, 1)
      // And it is on the page of the question, for everybody.
      const listed = (await (await fetch(`${site}/api/talk/${id}`, { headers })).json()) as {
        threads: { uri: string }[]
      }
      assert.deepEqual(
        listed.threads.map(({ uri }) => uri),
        [reply.post.uri],
      )

      assert.equal((await send("posting/stop", {})).status, 200)
      assert.deepEqual([await posting(site, mine), bluesky.revoked.length, bluesky.grants.size], ["ask", 1, 0])
      assert.equal((await sql`select from posting`).length, 0)
    })
    assert.doesNotMatch(said, /POSTING_KEY|0123456789abcdef|tok-|ref-/, "nothing of it is written down")
  } finally {
    await sql.end()
    await bluesky.close()
  }
})

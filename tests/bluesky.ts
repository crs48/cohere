import { createHash, createPublicKey, randomBytes, verify, type webcrypto } from "node:crypto"
import { once } from "node:events"
import { createServer, type IncomingMessage, type ServerResponse } from "node:http"
import type { AddressInfo } from "node:net"
import type { Duplex } from "node:stream"

/** Somebody with an account at the fake Bluesky. */
export interface Somebody {
  did: string
  handle: string
  /** A handle they had before, which still leads to them. */
  formerly?: string
  name?: string
  avatar?: string
  labels?: { src: string; val: string; neg?: boolean }[]
  /** The DIDs of whom they follow, the newest first. It does not matter whether the fake knows those. */
  follows?: string[]
  /** The DIDs of whom they block. */
  blocks?: string[]
  /** Why Bluesky shows them to nobody any more. */
  gone?: "AccountTakedown" | "AccountDeactivated" | "deleted"
  /** The server that their DID names as their home. This one, unless it says otherwise. */
  home?: string
}

/** Something that somebody has posted there. */
export interface FakePost {
  uri: string
  did: string
  record: { text: string; createdAt: string; [more: string]: unknown }
  /** When Bluesky heard of it, in Unix milliseconds. */
  at: number
  labels?: { src: string; val: string; neg?: boolean }[]
  likes?: number
  /** The answers that whoever wrote it has hidden. */
  hides?: string[]
  /** Whoever is quoted in it does not want that. */
  detached?: boolean
  /** Everybody who listens has heard of it, but nobody gets to see it yet. */
  unseen?: boolean
}
interface Says extends Partial<Pick<FakePost, "labels" | "likes" | "hides" | "unseen">> {
  /** The page that it links to, the way that Bluesky's own app does it for whoever comes from there. */
  link?: string
  /** The post that it answers, or the one that it quotes. */
  answers?: string
  quotes?: string
  at?: number
  /** Whatever else there is to be in the record. */
  record?: Record<string, unknown>
}

const POST = "app.bsky.feed.post"
const LIKE = "app.bsky.feed.like"
const WRITE = [
  "atproto",
  "repo:app.bsky.feed.post?action=create",
  "repo:app.bsky.feed.like?action=create&action=delete",
  "rpc:app.bsky.feed.getPosts?aud=did:web:api.bsky.app%23bsky_appview",
].join(" ")
const random = () => randomBytes(16).toString("base64url")
const sha256 = (text: string) => createHash("sha256").update(text).digest("base64url")
const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString())

/** Something the real one refuses as well. */
class Refused extends Error {
  readonly why: string
  constructor(error: string, why = "") {
    super(error)
    this.why = why
  }
}
const demand = (fine: unknown, error: string, why?: string): void => {
  if (!fine) throw new Refused(error, why)
}

/**
 * One small server that plays all the parts of Bluesky: the directory of DIDs, the lookup of handles,
 * somebody's home, the page where they press "Authorize", and what anybody can ask about anybody. There
 * are no passwords, and on that page everybody can be anybody. The server uses it if BLUESKY_API leads there.
 */
export async function startBluesky(people: Somebody[] = [], port = 0) {
  type Request = { params: URLSearchParams; key: string }
  const requests = new Map<string, Request>()
  const codes = new Map<string, Request & { did: string }>()
  const grants = new Map<string, { did: string; key: string }>()
  const proofs = new Set<string>()
  const nonce = random()
  const fake = {
    url: "",
    people,
    /** The public keys of sites that have one, by client_id. */
    apps: new Map<string, { keys: (webcrypto.JsonWebKey & { kid?: string })[] }>(),
    /** Everything that somebody has posted, by its address. */
    posts: new Map<string, FakePost>(),
    likes: new Map<string, string>(),
    cid(uri: string): string {
      return `bafy${sha256(JSON.stringify(fake.posts.get(uri)!.record))}`
    },
    /** What has been said about that so far. Whoever begins to listen can ask for it. */
    heard: [] as { at: number; line: Buffer }[],
    /** Lies to tell about who has answered, and for whom. */
    issuer: null as string | null,
    subject: null as string | null,
    /** Whatever it has been asked for, in order. */
    log: [] as string[],
    revoked: [] as string[],
    /** Asked before each reply to what is in the log. It can take its time, and can return a status to fail with. */
    trouble: null as ((what: string) => number | undefined | Promise<number | undefined>) | null,

    /** Presses a button on the page at this address, and returns the address that the browser is sent to. */
    decide(address: string, choice: string | "deny"): string {
      const uri = new URL(address).searchParams.get("request_uri") ?? ""
      const request = requests.get(uri)
      if (!request) throw new Error("This sign-in is over")
      requests.delete(uri)
      const back = new URL(request.params.get("redirect_uri")!)
      back.searchParams.set("iss", fake.issuer ?? fake.url)
      back.searchParams.set("state", request.params.get("state")!)
      if (choice === "deny") {
        back.searchParams.set("error", "access_denied")
        back.searchParams.set("error_description", "The user rejected the request")
      } else {
        const code = `cod-${random()}`
        codes.set(code, { ...request, did: choice })
        back.searchParams.set("code", code)
      }
      return back.href
    },
    /** Somebody posts something. Returns its address. */
    post(did: string, text: string, { labels, likes, hides, unseen, ...says }: Says = {}): string {
      const uri = `at://${did}/${POST}/3k${(++posted).toString(36).padStart(11, "0")}`
      const at = says.at ?? tick()
      const post: FakePost = { uri, did, record: recordOf(text, { ...says, at }), at, labels, likes, hides, unseen }
      fake.posts.set(uri, post)
      tell("create", post)
      return uri
    },
    /** They change what it says. */
    edit(uri: string, text: string, says: Says = {}): void {
      const post = fake.posts.get(uri)!
      post.record = recordOf(text, { at: post.at, ...says })
      tell("update", post)
    },
    remove(uri: string): void {
      tell("delete", fake.posts.get(uri)!)
      fake.posts.delete(uri)
    },
    /** How many are listening to what is being posted. */
    get listeners() {
      return listeners.size
    },
    hangUp(): void {
      for (const listener of listeners) listener.destroy()
    },
    async close(): Promise<void> {
      fake.hangUp()
      server.closeAllConnections()
      server.close()
      await once(server, "close")
    },
  }

  let posted = 0
  const listeners = new Set<Duplex>()
  /** Never the same moment twice, so that everything has an order. */
  let latest = 0
  const tick = () => (latest = Math.max(Date.now(), latest + 1))
  function tell(operation: "create" | "update" | "delete", { uri, did, record }: FakePost): void {
    const [at, rkey] = [tick(), uri.split("/").at(-1)]
    const payload = {
      ...{ $type: "network.bsky.jetstream.subscribeEvents#commit", did, seq: at, operation },
      ...{ time: new Date(at).toISOString(), collection: POST, rkey, ...(operation !== "delete" && { record }) },
    }
    const line = frame(JSON.stringify({ $type: "message", payload }))
    fake.heard.push({ at, line })
    for (const listener of listeners) listener.write(line)
  }
  function recordOf(text: string, { link, answers, quotes, at = Date.now(), record }: Says): FakePost["record"] {
    const label = link && `${link.replace(/^https?:\/\//, "").slice(0, 28)}...`
    const index = { byteStart: 0, byteEnd: Buffer.byteLength(label ?? "") }
    const above = answers && (fake.posts.get(answers)?.record.reply as { root: object } | undefined)
    return {
      $type: POST,
      text: label ? `${label}\n\n${text}` : text,
      createdAt: new Date(at).toISOString(),
      langs: ["en"],
      ...(link && {
        facets: [{ index, features: [{ $type: "app.bsky.richtext.facet#link", uri: link }] }],
        embed: { $type: "app.bsky.embed.external", external: { uri: link, title: "A question", description: "" } },
      }),
      ...(answers && { reply: { root: above ? above.root : { uri: answers }, parent: { uri: answers } } }),
      ...(quotes && { embed: { $type: "app.bsky.embed.record", record: { uri: quotes } } }),
      ...record,
    }
  }

  /** Checks the proof that comes with every request of a site, and says which key made it. */
  function keyOf(req: IncomingMessage): string {
    const [head, body, signature] = String(req.headers.dpop ?? "").split(".") as [string, string, string]
    demand(signature, "invalid_dpop_proof")
    const { typ, alg, jwk } = decode(head)
    const claims = decode(body)
    demand(claims.nonce === nonce, "use_dpop_nonce")
    demand(
      typ === "dpop+jwt" && alg === "ES256" && !jwk.d && isSigned(head, body, signature, jwk),
      "invalid_dpop_proof",
    )
    demand(claims.htm === req.method && claims.htu === fake.url + req.url!.split("?")[0], "invalid_dpop_proof")
    demand(Math.abs(Date.now() / 1000 - claims.iat) < 60 && !proofs.has(claims.jti), "invalid_dpop_proof")
    proofs.add(claims.jti)
    return sha256(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
  }

  function viewer(req: IncomingMessage): string {
    const token = req.headers.authorization?.match(/^DPoP (.+)$/)?.[1]
    const grant = token && grants.get(token)
    demand(grant && grant.key === keyOf(req), "invalid_token")
    demand(decode(req.headers.dpop!.toString().split(".")[1]!).ath === sha256(token!), "invalid_dpop_proof")
    return grants.get(token!)!.did
  }

  /** A site that has published a key must sign for itself. */
  function checkSite(params: URLSearchParams): void {
    const id = params.get("client_id") ?? ""
    const app = fake.apps.get(id)
    demand(app || id.startsWith("http://localhost"), "invalid_client")
    if (!app) return
    const [head, body, signature] = (params.get("client_assertion") ?? "").split(".") as [string, string, string]
    demand(signature, "invalid_client")
    const jwk = app.keys.find((each) => each.kid === decode(head).kid)
    demand(jwk && isSigned(head, body, signature, jwk), "invalid_client")
    const claims = decode(body)
    demand(claims.iss === id && claims.sub === id && claims.aud === fake.url, "invalid_client")
  }

  const find = (did: string | null) => fake.people.find((each) => each.did === did)
  const isHere = (did: string) => !find(did)?.gone
  const blocks = (one: string, other: string) => find(one)?.blocks?.includes(other)
  /** Bluesky makes up nothing about people it does not know, but a test need not describe everybody. */
  const profile = (did: string) => {
    const { handle = `${did.slice(-6)}.test`, name, avatar, labels = [], follows = [] } = find(did) ?? {}
    return { did, handle, displayName: name, avatar, labels, followsCount: follows.length }
  }

  function viewOf({ uri, did, record, at, labels = [], likes = 0, hides, detached }: FakePost, who?: string) {
    const embed = record.embed as { $type: string; record?: { uri: string }; [more: string]: unknown } | undefined
    const quoted = embed?.record && fake.posts.get(embed.record.uri)
    const about = quoted
      ? detached
        ? { $type: "app.bsky.embed.record#viewDetached", uri: quoted.uri, detached: true }
        : blocks(did, quoted.did) || blocks(quoted.did, did)
          ? { $type: "app.bsky.embed.record#viewBlocked", uri: quoted.uri, blocked: true, author: { did: quoted.did } }
          : {
              ...{ $type: "app.bsky.embed.record#viewRecord", uri: quoted.uri },
              ...{ author: profile(quoted.did), value: quoted.record },
            }
      : embed?.record && { $type: "app.bsky.embed.record#viewNotFound", uri: embed.record.uri, notFound: true }
    const replies = [...fake.posts.values()].filter(
      (post) => (post.record.reply as { parent?: { uri?: string } })?.parent?.uri === uri,
    )
    const quotes = [...fake.posts.values()].filter(
      (post) => (post.record.embed as { record?: { uri?: string } })?.record?.uri === uri,
    )
    const hearts = [...fake.likes].filter(([, subject]) => subject === uri)
    return {
      ...{ uri, cid: fake.cid(uri), author: profile(did), record, labels, indexedAt: new Date(at).toISOString() },
      likeCount: likes + hearts.length,
      replyCount: replies.length,
      quoteCount: quotes.length,
      ...(who && { viewer: { like: hearts.find(([id]) => id.startsWith(`at://${who}/`))?.[0] } }),
      ...(embed && { embed: { ...embed, $type: `${embed.$type}#view`, ...(about && { record: about }) } }),
      ...(hides && { threadgate: { record: { hiddenReplies: hides } } }),
    }
  }

  /** What anybody can ask about anybody. */
  function lookUp(method: string, params: URLSearchParams, who?: string): unknown {
    const actor = params.get("actor") ?? ""
    const somebody = find(actor)
    switch (method) {
      case "getProfiles":
        return {
          profiles: params
            .getAll("actors")
            .filter((did) => find(did) && isHere(did))
            .map(profile),
        }
      case "getProfile":
        demand(somebody && somebody.gone !== "deleted", "InvalidRequest", "Profile not found")
        demand(!somebody!.gone, String(somebody!.gone), "Account is not there right now")
        return profile(actor)
      case "getFollows": {
        demand(somebody && isHere(actor), "InvalidRequest", "Actor not found")
        const { follows = [] } = somebody!
        const [from, limit] = [Number(params.get("cursor") ?? 0), Number(params.get("limit") ?? 50)]
        const end = from + limit
        // First it takes a page, and then it leaves people out. So a page can be short, or even empty.
        const page = follows.slice(from, end).filter((did) => isHere(did) && !blocks(actor, did) && !blocks(did, actor))
        return {
          subject: profile(actor),
          follows: page.map(profile),
          ...(end < follows.length && { cursor: String(end) }),
        }
      }
      case "getPosts":
        return {
          posts: params.getAll("uris").flatMap((uri) => {
            const post = fake.posts.get(uri)
            return post && !post.unseen && isHere(post.did) ? [viewOf(post, who)] : []
          }),
        }
      case "getRelationships":
        return {
          actor,
          relationships: params.getAll("others").map((did) => ({
            did,
            ...(somebody?.follows?.includes(did) && { following: `at://${actor}/app.bsky.graph.follow/1` }),
            ...(find(did)?.follows?.includes(actor) && { followedBy: `at://${did}/app.bsky.graph.follow/1` }),
            ...(blocks(actor, did) && { blocking: `at://${actor}/app.bsky.graph.block/1` }),
            ...(blocks(did, actor) && { blockedBy: `at://${did}/app.bsky.graph.block/1` }),
          })),
        }
    }
    throw new Refused("MethodNotImplemented")
  }

  async function answer(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const { pathname, searchParams } = new URL(req.url!, fake.url)
    const json = (status: number, body: unknown) =>
      void res
        .writeHead(status, { "Content-Type": "application/json", "DPoP-Nonce": nonce })
        .end(JSON.stringify(body, null, 1))
    const note = async (what: string) => {
      fake.log.push(what)
      const status = await fake.trouble?.(what)
      if (status) json(status, { error: "InternalServerError", message: "Something is broken" })
      return status !== undefined
    }
    let text = ""
    for await (const chunk of req) text += chunk
    const params = new URLSearchParams(text)

    const [, method] = pathname.match(/^\/xrpc\/app\.bsky\.\w+\.(\w+)$/) ?? []
    if (method) {
      const { actor, actors, uris, cursor } = Object.fromEntries(searchParams)
      const about = actors
        ? `${searchParams.getAll("actors").length} people`
        : uris
          ? `${searchParams.getAll("uris").length} posts`
          : actor
      if (await note([method, about, cursor].filter(Boolean).join(" "))) return
      const who = req.headers.authorization ? viewer(req) : undefined
      if (who) demand(method === "getPosts" && searchParams.getAll("uris").length <= 25, "invalid_request")
      return json(200, lookUp(method, searchParams, who))
    }

    switch (`${req.method} ${pathname}`) {
      case "GET /xrpc/com.atproto.repo.getRecord": {
        const uri = `at://${searchParams.get("repo")}/${searchParams.get("collection")}/${searchParams.get("rkey")}`
        const post = fake.posts.get(uri)
        demand(post, "RecordNotFound")
        return json(200, { uri, cid: fake.cid(uri), value: post!.record })
      }
      case "POST /xrpc/com.atproto.repo.createRecord": {
        const did = viewer(req)
        const { repo, collection, rkey, record } = JSON.parse(text)
        demand(repo === did && collection === record.$type, "invalid_request")
        demand(collection === POST || collection === LIKE, "invalid_request")
        if (await note(`createRecord ${collection}`)) return
        const uri = `at://${did}/${collection}/${rkey ?? random()}`
        demand(!fake.posts.has(uri) && !fake.likes.has(uri), "RecordAlreadyExists")
        if (collection === LIKE) {
          demand(fake.posts.has(record.subject.uri), "invalid_request")
          fake.likes.set(uri, record.subject.uri)
          return json(200, { uri, cid: `bafy${sha256(text)}` })
        }
        const post = { uri, did, record, at: tick() }
        fake.posts.set(uri, post)
        tell("create", post)
        return json(200, { uri, cid: fake.cid(uri) })
      }
      case "POST /xrpc/com.atproto.repo.deleteRecord": {
        const did = viewer(req)
        const { repo, collection, rkey } = JSON.parse(text)
        demand(repo === did && collection === LIKE, "invalid_request")
        if (await note(`deleteRecord ${collection}`)) return
        fake.likes.delete(`at://${did}/${collection}/${rkey}`)
        return json(200, {})
      }
      case "GET /xrpc/com.atproto.identity.resolveHandle": {
        const handle = searchParams.get("handle")!
        const person = fake.people.find((each) => [each.handle, each.formerly].includes(handle))
        demand(person, "InvalidRequest", "Unable to resolve handle")
        return json(200, { did: person!.did })
      }
      case "GET /.well-known/oauth-protected-resource":
        if (await note("directions")) return
        return json(200, { resource: fake.url, authorization_servers: [fake.url] })
      case "GET /.well-known/oauth-authorization-server":
        return json(200, {
          issuer: fake.url,
          authorization_endpoint: `${fake.url}/oauth/authorize`,
          token_endpoint: `${fake.url}/oauth/token`,
          revocation_endpoint: `${fake.url}/oauth/revoke`,
          pushed_authorization_request_endpoint: `${fake.url}/oauth/par`,
          require_pushed_authorization_requests: true,
          scopes_supported: WRITE.split(" "),
          response_types_supported: ["code"],
          response_modes_supported: ["query"],
          grant_types_supported: ["authorization_code", "refresh_token"],
          code_challenge_methods_supported: ["S256"],
          token_endpoint_auth_methods_supported: ["none", "private_key_jwt"],
          token_endpoint_auth_signing_alg_values_supported: ["ES256"],
          dpop_signing_alg_values_supported: ["ES256"],
          authorization_response_iss_parameter_supported: true,
          client_id_metadata_document_supported: true,
        })
      case "POST /oauth/par": {
        const key = keyOf(req)
        checkSite(params)
        demand(params.get("code_challenge_method") === "S256" && params.get("code_challenge"), "invalid_request")
        const writer = new URL(params.get("redirect_uri")!).pathname === "/api/writer/callback"
        demand(params.get("scope") === (writer ? WRITE : "atproto") && params.get("state"), "invalid_request")
        if (await note(`par hint=${params.get("login_hint")} prompt=${params.get("prompt")}`)) return
        const uri = `urn:ietf:params:oauth:request_uri:req-${random()}`
        requests.set(uri, { params, key })
        return json(201, { request_uri: uri, expires_in: 300 })
      }
      case "GET /oauth/authorize": {
        const request = requests.get(searchParams.get("request_uri") ?? "")
        if (!request) return void res.writeHead(400).end("This sign-in is over. Start again.")
        const hint = request.params.get("login_hint")
        const choices = fake.people.filter(({ did, handle }) => !hint || hint === did || hint === handle)
        const button = (value: string, label: string) =>
          `<p><button name="choice" value="${value}">${label}</button></p>`
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
          `<!doctype html><meta name="viewport" content="width=device-width"><title>Authorize</title>
          <h1>A fake Bluesky</h1><form method="post">${button("deny", "Deny access")}
          ${choices.map(({ did, handle }) => button(did, `Authorize as ${handle}`)).join("")}</form>`,
        )
        return
      }
      case "POST /oauth/authorize":
        res.writeHead(303, { Location: fake.decide(fake.url + req.url, params.get("choice") ?? "deny") }).end()
        return
      case "POST /oauth/token": {
        const key = keyOf(req)
        checkSite(params)
        if (await note("token")) return
        const code = codes.get(params.get("code") ?? "")
        codes.delete(params.get("code") ?? "")
        demand(params.get("grant_type") === "authorization_code" && code?.key === key, "invalid_grant")
        demand(sha256(params.get("code_verifier") ?? "") === code!.params.get("code_challenge"), "invalid_grant")
        for (const name of ["client_id", "redirect_uri"])
          demand(params.get(name) === code!.params.get(name), "invalid_grant")
        const token = `tok-${random()}`
        const scope = code!.params.get("scope")
        if (scope === WRITE) grants.set(token, { did: code!.did, key })
        return json(200, {
          access_token: token,
          token_type: "DPoP",
          scope,
          expires_in: 3600,
          sub: fake.subject ?? code!.did,
        })
      }
      case "POST /oauth/revoke":
        keyOf(req)
        grants.delete(params.get("token") ?? "")
        fake.revoked.push(params.get("token") ?? "")
        return json(200, {})
    }

    // Whatever is left is the directory, where every DID has a page.
    const person = find(decodeURIComponent(pathname.slice(1)))
    if (!person) return json(404, { message: "Not found" })
    json(200, {
      "@context": ["https://www.w3.org/ns/did/v1"],
      id: person.did,
      alsoKnownAs: [`at://${person.handle}`],
      verificationMethod: [],
      service: [{ id: "#atproto_pds", type: "AtprotoPersonalDataServer", serviceEndpoint: person.home ?? fake.url }],
    })
  }

  const server = createServer((req, res) => {
    answer(req, res).catch((error) => {
      const known = error instanceof Refused
      if (!known) console.error("The fake Bluesky:", error)
      if (res.headersSent) return res.end()
      const challenge = req.headers.authorization && known && error.message === "use_dpop_nonce"
      res.writeHead(challenge ? 401 : known ? 400 : 500, {
        "Content-Type": "application/json",
        "DPoP-Nonce": nonce,
        ...(challenge && { "WWW-Authenticate": 'DPoP error="use_dpop_nonce"' }),
      })
      res.end(JSON.stringify(known ? { error: error.message, message: error.why } : { error: "InternalServerError" }))
    })
  })
  // Whoever wants to hear what is being posted, as it happens. From some moment on, if they say so.
  server.on("upgrade", (req, socket) => {
    const { pathname, searchParams } = new URL(req.url!, fake.url)
    if (pathname !== "/xrpc/network.bsky.jetstream.subscribeEvents") return void socket.destroy()
    const from = Number(searchParams.get("cursor") ?? Number.POSITIVE_INFINITY) / 1_000
    const key = `${req.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`
    const head = [
      "HTTP/1.1 101 Switching Protocols",
      "Upgrade: websocket",
      "Connection: Upgrade",
      `Sec-WebSocket-Accept: ${createHash("sha1").update(key).digest("base64")}`,
      `Sec-WebSocket-Protocol: ${req.headers["sec-websocket-protocol"]}`,
    ]
    socket.write(`${head.join("\r\n")}\r\n\r\n`)
    for (const { at, line } of fake.heard) if (at >= from) socket.write(line)
    listeners.add(socket)
    const leave = () => {
      listeners.delete(socket)
      socket.destroy()
    }
    // Whatever a listener sends, it only wants to say goodbye.
    socket.on("data", leave).on("error", leave).on("close", leave)
  })
  // Where there is no IPv6, as in many containers, "localhost" would be a place to listen where nobody looks.
  server.listen(port, "127.0.0.1")
  await once(server, "listening")
  // To a browser, "localhost" and "127.0.0.1" are two different sites, just as the real two are.
  fake.url = `http://localhost:${(server.address() as AddressInfo).port}`
  return fake
}

/** A line of text, the way that a server sends it over a WebSocket. */
function frame(text: string): Buffer {
  const body = Buffer.from(text)
  const length = Buffer.alloc(8)
  length.writeBigUInt64BE(BigInt(body.length))
  const size = body.length < 126 ? length.subarray(7) : body.length < 65_536 ? length.subarray(6) : length
  const kind = size.length === 1 ? [] : [size.length === 2 ? 126 : 127]
  return Buffer.concat([Buffer.from([0x81, ...kind]), size, body])
}

function isSigned(head: string, body: string, signature: string, jwk: webcrypto.JsonWebKey): boolean {
  const key = { key: createPublicKey({ key: jwk, format: "jwk" }), dsaEncoding: "ieee-p1363" } as const
  return verify("sha256", Buffer.from(`${head}.${body}`), key, Buffer.from(signature, "base64url"))
}

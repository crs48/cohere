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
  /** Who may answer below it: nobody if it is empty. Left out, anybody may. Only the first post of a thread has it. */
  allow?: unknown[]
  /** Whoever is quoted in it does not want that. */
  detached?: boolean
  /** Everybody who listens has heard of it, but nobody gets to see it yet. */
  unseen?: boolean
}
interface Says extends Partial<Pick<FakePost, "labels" | "likes" | "hides" | "allow" | "unseen">> {
  /** The page that it links to, the way that Bluesky's own app does it for whoever comes from there. */
  link?: string
  /** The post that it answers, or the one that it quotes. */
  answers?: string
  quotes?: string
  at?: number
  /** Whatever else there is to be in the record. */
  record?: Record<string, unknown>
}

/** What a site says about itself in its document, as far as it matters here. Without more, it only signs people in. */
export interface FakeApp {
  keys: (webcrypto.JsonWebKey & { kid?: string })[]
  scope?: string
  grant_types?: string[]
  redirect_uris?: string[]
}

/** A yes that somebody has given to a site, and the tokens that it has for it right now. */
export interface FakeGrant {
  id: string
  client: string
  did: string
  /** The key that the site has to prove it holds with every request. */
  key: string
  scope: string
  access: string
  /** Works once. Null for a site that never asked to come back. */
  refresh: string | null
  /** When the access token runs out, in Unix milliseconds. */
  until: number
}

const POST = "app.bsky.feed.post"
const GATE = "app.bsky.feed.threadgate"
const LIKE = "app.bsky.feed.like"
const random = () => randomBytes(16).toString("base64url")
const sha256 = (text: string) => createHash("sha256").update(text).digest("base64url")
const decode = (part: string) => JSON.parse(Buffer.from(part, "base64url").toString())

/** Something the real one refuses as well. */
class Refused extends Error {
  readonly why: string
  readonly status: number
  /** What goes into WWW-Authenticate, where somebody's own server says what is wrong with a token. */
  readonly hint: string | null
  constructor(error: string, why = "", status = 400, hint: string | null = null) {
    super(error)
    this.why = why
    this.status = status
    this.hint = hint
  }
}
const demand = (fine: unknown, error: string, why?: string, status?: number): void => {
  if (!fine) throw new Refused(error, why, status)
}

/** Something that looks like the name Bluesky gives to what a record or a file says. Another text, another name. */
function nameOf(what: string | Buffer, kind: "bafyrei" | "bafkrei" = "bafyrei"): string {
  let bits = ""
  for (const byte of createHash("sha256").update(what).digest()) bits += byte.toString(2).padStart(8, "0")
  const letters = bits.match(/.{1,5}/g)!.map((five) => "abcdefghijklmnopqrstuvwxyz234567"[Number.parseInt(five, 2)])
  return kind + letters.join("").slice(0, 52)
}
const isName = (value: unknown): boolean => typeof value === "string" && /^baf[a-z2-7]{20,}$/.test(value)
/** What a test can have go wrong with a request: see `trouble`. */
type Trouble = number | "hang up" | undefined

const isText = (value: unknown): value is string => typeof value === "string"
const letters = new Intl.Segmenter()
/**
 * The name of a language as the real one wants it in a post: "en", "pt-BR", "zh-Hant-TW". A few names from before
 * that rule, which it takes as well, are left out here.
 */
const LANGUAGE = new RegExp(
  [
    // The language itself, perhaps with up to three other names for it, or one of the longer names that are set aside.
    "^(?:[a-z]{2,3}(?:-[a-z]{3}){0,3}|[a-z]{4,8})",
    // Then at most a script, a region and any number of variants.
    "(?:-[a-z]{4})?(?:-(?:[a-z]{2}|\\d{3}))?(?:-(?:[a-z\\d]{5,8}|\\d[a-z\\d]{3}))*",
    // And what others have added to all that, or keep to themselves.
    "(?:-[\\da-wy-z](?:-[a-z\\d]{2,8})+)*(?:-x(?:-[a-z\\d]{1,8})+)?$",
  ].join(""),
  "i",
)

/** Whether these permissions are enough to do that. They are spelled as Bluesky spells them. */
function allows(scope: string, need: { create: string } | { delete: string } | { upload: string }): boolean {
  const tokens = scope.split(" ")
  if (tokens.includes("transition:generic")) return true
  if ("upload" in need) {
    const kinds = [need.upload, `${need.upload.split("/")[0]}/*`, "*/*"]
    return tokens.some((token) => kinds.some((kind) => token === `blob:${kind}`))
  }
  const [action, kind] = "create" in need ? ["create", need.create] : ["delete", need.delete]
  return tokens.some((token) => {
    const [name, actions] = token.split("?") as [string, string?]
    if (name !== `repo:${kind}` && name !== "repo:*") return false
    return actions === undefined || new URLSearchParams(actions).getAll("action").includes(action)
  })
}

/**
 * One small server that plays all the parts of Bluesky: the directory of DIDs, the lookup of handles,
 * somebody's home, the page where they press "Authorize", and what anybody can ask about anybody. There
 * are no passwords, and on that page everybody can be anybody. The server uses it if BLUESKY_API leads there.
 */
export async function startBluesky(people: Somebody[] = [], port = 0) {
  type Request = { params: URLSearchParams; key: string }
  const requests = new Map<string, Request>()
  const codes = new Map<string, Request & { did: string; scope: string }>()
  const proofs = new Set<string>()
  /** The tokens to come back with that have been used, and for which yes. Whoever sends one again is a thief. */
  const spent = new Map<string, string>()
  const timers = new Set<NodeJS.Timeout>()
  const nonce = random()
  const fake = {
    url: "",
    people,
    /** What sites have said about themselves, by client_id. One on this computer says it in its name instead. */
    apps: new Map<string, FakeApp>(),
    /** Everything that somebody has posted, by its address. */
    posts: new Map<string, FakePost>(),
    /** What people like, by the address of each like. */
    likes: new Map<string, string>(),
    /** Those of them that a site has written for somebody, in order. */
    written: [] as FakePost[],
    /** The files that sites have uploaded for somebody, by their name. */
    blobs: new Map<string, { did: string; type: string; bytes: Buffer }>(),
    /** What has been said about that so far. Whoever begins to listen can ask for it. */
    heard: [] as { at: number; line: Buffer }[],
    /** Every yes that still holds. */
    grants: new Map<string, FakeGrant>(),
    /** What sites have asked people for, in order. */
    asked: [] as { client: string; scope: string; back: string; hint: string | null }[],
    /** For how many seconds an access token is good. */
    lifetime: 3600,
    /**
     * How many milliseconds it takes until a post that a site has written is shown and heard of. Its author's own
     * server has it at once. With Infinity it takes until `arrive` says so.
     */
    slow: 0,
    /** Lies to tell about who has answered, and for whom. */
    issuer: null as string | null,
    subject: null as string | null,
    /** Whatever it has been asked for, in order. */
    log: [] as string[],
    revoked: [] as string[],
    /**
     * Asked before each reply to what is in the log. It can take its time, and can return a status to fail with, or
     * "hang up" to end the connection without a reply, as it happens when something on the way gives up.
     */
    trouble: null as ((what: string) => Trouble | Promise<Trouble>) | null,

    /**
     * Presses a button on the page at this address, and returns the address that the browser is sent to. Whoever
     * says yes can allow `only` some of what was asked for, as a server does that does not know the rest.
     */
    decide(address: string, choice: string | "deny", only?: string): string {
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
        codes.set(code, { ...request, did: choice, scope: only ?? request.params.get("scope")! })
        back.searchParams.set("code", code)
      }
      return back.href
    },
    /** Every access token runs out now, long before the sites expect it. */
    expire(): void {
      for (const grant of fake.grants.values()) grant.until = 0
    },
    /** Somebody posts something. Returns its address. */
    post(did: string, text: string, { labels, likes, hides, allow, unseen, ...says }: Says = {}): string {
      const uri = `at://${did}/${POST}/3k${(++posted).toString(36).padStart(11, "0")}`
      const at = says.at ?? tick()
      const record = recordOf(text, { ...says, at })
      const post: FakePost = { uri, did, record, at, labels, likes, hides, allow, unseen }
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
    /** A post that a site has written gets to where everybody sees it and hears of it. */
    arrive(uri: string): void {
      const post = fake.posts.get(uri)
      if (!post?.unseen) return
      post.unseen = false
      tell("create", post)
    },
    /** The name that Bluesky has for what a post says right now. */
    cid: (uri: string): string => nameOf(JSON.stringify(fake.posts.get(uri)?.record ?? uri)),
    /** How many are listening to what is being posted. */
    get listeners() {
      return listeners.size
    },
    hangUp(): void {
      for (const listener of listeners) listener.destroy()
    },
    async close(): Promise<void> {
      for (const timer of timers) clearTimeout(timer)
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
    const answered = answers && { uri: answers, cid: fake.cid(answers) }
    return {
      $type: POST,
      text: label ? `${label}\n\n${text}` : text,
      createdAt: new Date(at).toISOString(),
      langs: ["en"],
      ...(link && {
        facets: [{ index, features: [{ $type: "app.bsky.richtext.facet#link", uri: link }] }],
        embed: { $type: "app.bsky.embed.external", external: { uri: link, title: "A question", description: "" } },
      }),
      ...(answered && { reply: { root: above ? above.root : answered, parent: answered } }),
      ...(quotes && { embed: { $type: "app.bsky.embed.record", record: { uri: quotes } } }),
      ...record,
    }
  }

  /**
   * Checks the proof that comes with every request of a site, and says which key made it. With a `token`, it is a
   * request to somebody's own server, which says no in another way, and wants the proof to be about that token.
   */
  function keyOf(req: IncomingMessage, token?: string): string {
    const refuse = (error: string): never => {
      throw token === undefined ? new Refused(error) : new Refused(error, "", 401, `DPoP error="${error}"`)
    }
    const [head, body, signature] = String(req.headers.dpop ?? "").split(".") as [string, string, string]
    if (!signature) refuse("invalid_dpop_proof")
    const { typ, alg, jwk } = decode(head)
    const claims = decode(body)
    if (claims.nonce !== nonce) refuse("use_dpop_nonce")
    const isProof = typ === "dpop+jwt" && alg === "ES256" && !jwk.d && isSigned(head, body, signature, jwk)
    // The proof is about the address without what comes after the question mark.
    const isForThis = claims.htm === req.method && claims.htu === fake.url + new URL(req.url!, fake.url).pathname
    const isNew = Math.abs(Date.now() / 1000 - claims.iat) < 60 && !proofs.has(claims.jti)
    if (!isProof || !isForThis || !isNew) refuse("invalid_dpop_proof")
    if (token !== undefined && claims.ath !== sha256(token)) refuse("invalid_dpop_proof")
    proofs.add(claims.jti)
    return sha256(JSON.stringify({ crv: jwk.crv, kty: jwk.kty, x: jwk.x, y: jwk.y }))
  }

  /** What a site may ask for, and how. Where a test has only said which keys it has, any way back will do. */
  function siteOf(id: string): { scope: string[]; grants: string[]; ways: string[] | null } {
    const app = fake.apps.get(id)
    if (app) {
      const { scope = "atproto", grant_types: grants = ["authorization_code"], redirect_uris: ways = null } = app
      return { scope: scope.split(" "), grants, ways }
    }
    // One that runs on somebody's own computer has no document, and says in its name what it is going to ask for.
    const said = new URL(id).searchParams
    const scope = (said.get("scope") ?? "atproto").split(" ")
    const ways = said.has("redirect_uri") ? said.getAll("redirect_uri") : ["http://127.0.0.1/", "http://[::1]/"]
    return { scope, grants: ["authorization_code", "refresh_token"], ways }
  }
  /** Where a site is on somebody's own computer, the port can be any. */
  const samePlace = (declared: string, asked: string, id: string): boolean => {
    if (fake.apps.has(id)) return declared === asked
    const plain = (address: string) => Object.assign(new URL(address), { port: "" }).href
    return URL.canParse(declared) && URL.canParse(asked) && plain(declared) === plain(asked)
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

  /** Whose token comes with a request to somebody's own server. One that has run out is as good as none. */
  function grantOf(req: IncomingMessage): FakeGrant {
    const [kind, token = ""] = String(req.headers.authorization ?? "").split(" ")
    demand(kind === "DPoP" && token, "AuthenticationRequired", "Authentication Required", 401)
    const key = keyOf(req, token)
    const grant = [...fake.grants.values()].find((each) => each.access === token)
    if (!grant || grant.key !== key || grant.until <= Date.now()) {
      const why = grant && grant.key === key ? "Token has expired" : "Invalid token"
      throw new Refused("invalid_token", why, 401, `DPoP error="invalid_token", error_description="${why}"`)
    }
    return grant
  }
  const need = (grant: FakeGrant, permission: Parameters<typeof allows>[1], written: string): void =>
    demand(allows(grant.scope, permission), "ScopeMissingError", `Missing required scope "${written}"`, 403)

  /** What is wrong with a post that a site wants to write, as its author's own server would say it. */
  function wrongWith(record: Record<string, unknown> | null, did: string): [error: string, why: string] | null {
    const no = (why: string): [string, string] => ["InvalidRequest", `Invalid ${POST} record: ${why}`]
    if (record?.$type !== POST) return no(`Record/$type must be ${POST}`)
    const { text, createdAt, langs, facets, reply, embed } = record
    if (!isText(text)) return no("Record must have the property text")
    // Half of a pair of characters is no text. Newer servers refuse it, and older ones store another sign in its place.
    if (!text.isWellFormed()) return no("Record/text must not contain a lone surrogate")
    if (Buffer.byteLength(text) > 3000 || [...letters.segment(text)].length > 300) return no("Record/text is too long")
    if (!isText(createdAt) || Number.isNaN(Date.parse(createdAt))) return no("Record/createdAt must be a datetime")
    if (langs !== undefined && !(Array.isArray(langs) && langs.length <= 3)) return no("Record/langs must be up to 3")
    for (const [at, lang] of ((langs ?? []) as unknown[]).entries())
      if (!isText(lang) || !LANGUAGE.test(lang))
        return no(`Record/langs/${at} must be a well-formed BCP 47 language tag`)
    if (facets !== undefined) {
      type Facet = { index?: { byteStart?: unknown; byteEnd?: unknown }; features?: { $type?: unknown }[] }
      const isPlace = (value: unknown) => Number.isInteger(value) && (value as number) >= 0
      const isFacet = ({ index, features }: Facet) =>
        isPlace(index?.byteStart) && isPlace(index?.byteEnd) && Array.isArray(features) && features.length > 0
      if (!Array.isArray(facets) || !facets.every((each) => each && isFacet(each)))
        return no("Record/facets must be places in the text, each with what it is")
      for (const { $type, uri } of facets.flatMap(
        (each: { features: { $type?: unknown; uri?: unknown }[] }) => each.features,
      ))
        if ($type === "app.bsky.richtext.facet#link" && !(isText(uri) && URL.canParse(uri)))
          return no("Record/facets/features/uri must be a uri")
    }
    if (reply !== undefined) {
      const { root, parent } = reply as {
        root?: { uri?: unknown; cid?: unknown }
        parent?: { uri?: unknown; cid?: unknown }
      }
      for (const [name, each] of Object.entries({ root, parent }))
        if (!isText(each?.uri) || !each.uri.startsWith("at://") || !isName(each.cid))
          return no(`Record/reply/${name} must have a uri and a cid`)
    }
    const { $type, external } = (embed ?? {}) as { $type?: unknown; external?: Record<string, unknown> }
    if (embed !== undefined && !isText($type)) return no("Record/embed must say what it is")
    if ($type === "app.bsky.embed.external") {
      if (!external || ![external.uri, external.title, external.description].every(isText))
        return no("Record/embed/external must have a uri, a title and a description")
      if (external.thumb !== undefined) {
        const thumb = external.thumb as {
          $type?: unknown
          ref?: { $link?: unknown }
          mimeType?: unknown
          size?: unknown
        }
        if (thumb?.$type !== "blob" || !isText(thumb.ref?.$link))
          return no("Record/embed/external/thumb must be a blob")
        const blob = fake.blobs.get(thumb.ref.$link)
        if (!blob || blob.did !== did) return ["BlobNotFound", `Could not find blob: ${thumb.ref.$link}`]
        if (blob.type !== thumb.mimeType) return ["InvalidMimeType", `Referenced Mimetype does not match stored blob`]
        if (blob.bytes.length !== thumb.size) return ["InvalidSize", "Referenced size does not match stored blob"]
        if (!blob.type.startsWith("image/")) return ["InvalidMimeType", "Wrong type of file. It is not an image"]
        if (blob.bytes.length > 1_000_000) return ["BlobTooLarge", "This file is too large. It is over 1000000 bytes"]
      }
    }
    return null
  }

  const find = (did: string | null) => fake.people.find((each) => each.did === did)
  const isHere = (did: string) => !find(did)?.gone
  const blocks = (one: string, other: string) => find(one)?.blocks?.includes(other)
  /** Bluesky makes up nothing about people it does not know, but a test need not describe everybody. */
  const profile = (did: string) => {
    const { handle = `${did.slice(-6)}.test`, name, avatar, labels = [], follows = [] } = find(did) ?? {}
    return { did, handle, displayName: name, avatar, labels, followsCount: follows.length }
  }

  function viewOf({ uri, did, record, at, labels = [], likes = 0, hides, allow, detached }: FakePost, who?: string) {
    type Embed = { $type: string; record?: { uri: string }; external?: { thumb?: { ref?: { $link?: string } } } }
    const embed = record.embed as (Embed & { [more: string]: unknown }) | undefined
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
    // Of a picture that came with a card, everybody else gets the address and not the file.
    const thumb = embed?.external?.thumb?.ref?.$link
    const card = thumb && { ...embed.external, thumb: `https://cdn.bsky.app/img/feed_thumbnail/plain/${did}/${thumb}` }
    // Who may answer, and which answers are hidden, is a record of its own next to the first post of a thread.
    const rules = { ...(allow && { allow }), ...(hides && { hiddenReplies: hides }) }
    const gate = { $type: GATE, post: uri, createdAt: record.createdAt, ...rules }
    const all = [...fake.posts.values()].map((post) => post.record)
    const hearts = [...fake.likes].filter(([, subject]) => subject === uri)
    const mine = who && hearts.find(([like]) => like.startsWith(`at://${who}/`))?.[0]
    return {
      ...{ uri, cid: nameOf(JSON.stringify(record)), author: profile(did), record, labels },
      likeCount: likes + hearts.length,
      replyCount: all.filter(({ reply }) => (reply as { parent?: { uri?: string } })?.parent?.uri === uri).length,
      quoteCount: all.filter(({ embed }) => (embed as { record?: { uri?: string } })?.record?.uri === uri).length,
      ...(who && { viewer: { like: mine } }),
      indexedAt: new Date(at).toISOString(),
      ...(embed && {
        embed: {
          ...embed,
          $type: `${embed.$type}#view`,
          ...(about && { record: about }),
          ...(card && { external: card }),
        },
      }),
      ...(!record.reply &&
        (allow || hides) && {
          threadgate: { uri: uri.replace(POST, GATE), cid: nameOf(JSON.stringify(gate)), record: gate, lists: [] },
        }),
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
      if (status === "hang up") req.socket.destroy()
      else if (status) json(status, { error: "InternalServerError", message: "Something is broken" })
      return status !== undefined
    }
    const parts: Buffer[] = []
    for await (const chunk of req) parts.push(chunk)
    const sent = Buffer.concat(parts)
    const text = sent.toString()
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
      // Somebody's own server passes this on, and Bluesky adds what they themselves like.
      const who = req.headers.authorization ? grantOf(req).did : undefined
      if (who) demand(method === "getPosts" && searchParams.getAll("uris").length <= 25, "InvalidRequest")
      return json(200, lookUp(method, searchParams, who))
    }

    switch (`${req.method} ${pathname}`) {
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
          // The real one does not list the fine-grained ones either: there is no end of them.
          scopes_supported: ["atproto", "transition:email", "transition:generic", "transition:chat.bsky"],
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
        demand(params.get("state"), "invalid_request")
        const [client, scope, back] = ["client_id", "scope", "redirect_uri"].map((name) => params.get(name) ?? "")
        const site = siteOf(client!)
        // Token by token, letter for letter: a site gets nothing that its own document does not ask for.
        const wanted = scope!.split(" ").filter(Boolean)
        demand(wanted.includes("atproto"), "invalid_scope", 'The "atproto" scope is required')
        for (const each of wanted)
          demand(site.scope.includes(each), "invalid_scope", `Scope "${each}" is not declared in the client metadata`)
        const isWayBack = !site.ways || site.ways.some((way) => samePlace(way, back!, client!))
        demand(isWayBack, "invalid_request", "Invalid redirect_uri")
        fake.asked.push({ client: client!, scope: scope!, back: back!, hint: params.get("login_hint") })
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
        const wanted = request.params.get("scope")!.split(" ")
        const more = wanted.filter((each) => each !== "atproto").map((each) => `<li><code>${each}</code></li>`)
        const asks = more.length > 0 ? `<p>This site wants to know who you are, and:</p><ul>${more.join("")}</ul>` : ""
        res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
          `<!doctype html><meta name="viewport" content="width=device-width"><title>Authorize</title>
          <h1>A fake Bluesky</h1>${asks}<form method="post">${button("deny", "Deny access")}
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
        const client = params.get("client_id") ?? ""
        const hasMore = siteOf(client).grants.includes("refresh_token")
        const tokens = ({ did, scope, access, refresh }: FakeGrant) => ({
          access_token: access,
          token_type: "DPoP",
          scope,
          expires_in: fake.lifetime,
          sub: fake.subject ?? did,
          ...(refresh && { refresh_token: refresh }),
        })
        const fresh = () => ({ access: `tok-${random()}`, until: Date.now() + fake.lifetime * 1000 })
        if (params.get("grant_type") === "refresh_token") {
          if (await note("refresh")) return
          const token = params.get("refresh_token") ?? ""
          // Each of them works once. Whoever comes with a used one has stolen it, or the site has lost track.
          const stolen = spent.get(token)
          if (stolen) fake.grants.delete(stolen)
          demand(!stolen, "invalid_grant", "Refresh token replayed")
          const grant = [...fake.grants.values()].find((each) => each.refresh === token)
          demand(grant && hasMore, "invalid_grant", "Invalid refresh token")
          demand(grant!.client === client && grant!.key === key, "invalid_grant", "This token belongs to another site")
          spent.set(token, grant!.id)
          Object.assign(grant!, fresh(), { refresh: `ref-${random()}` })
          return json(200, tokens(grant!))
        }
        if (await note("token")) return
        const code = codes.get(params.get("code") ?? "")
        codes.delete(params.get("code") ?? "")
        demand(params.get("grant_type") === "authorization_code" && code?.key === key, "invalid_grant")
        demand(sha256(params.get("code_verifier") ?? "") === code!.params.get("code_challenge"), "invalid_grant")
        for (const name of ["client_id", "redirect_uri"])
          demand(params.get(name) === code!.params.get(name), "invalid_grant")
        const { did, scope } = code!
        const refresh = hasMore ? `ref-${random()}` : null
        const grant: FakeGrant = { id: random(), client, did, key, scope, refresh, ...fresh() }
        fake.grants.set(grant.id, grant)
        return json(200, tokens(grant))
      }
      case "POST /oauth/revoke": {
        keyOf(req)
        if (await note("revoke")) return
        const token = params.get("token") ?? ""
        fake.revoked.push(token)
        // Either of its tokens will do, and one that has run out as well. The yes is over, and so are both of them.
        for (const grant of fake.grants.values())
          if (token && [grant.access, grant.refresh].includes(token)) fake.grants.delete(grant.id)
        return json(200, {})
      }

      // From here on it is somebody's own server, where sites write for them.
      case "POST /xrpc/com.atproto.repo.uploadBlob": {
        const grant = grantOf(req)
        const type = String(req.headers["content-type"] ?? "")
          .split(";")[0]!
          .trim()
        need(grant, { upload: type }, `blob:${type}`)
        if (await note("uploadBlob")) return
        const cid = nameOf(sent, "bafkrei")
        fake.blobs.set(cid, { did: grant.did, type, bytes: sent })
        return json(200, { blob: { $type: "blob", ref: { $link: cid }, mimeType: type, size: sent.length } })
      }
      case "POST /xrpc/com.atproto.repo.createRecord": {
        const grant = grantOf(req)
        const { repo, collection, rkey, record } = JSON.parse(text)
        need(grant, { create: collection }, `repo:${collection}?action=create`)
        demand(repo === grant.did, "AuthenticationRequired", "Authentication Required", 401)
        if (await note(collection === LIKE ? "createRecord like" : "createRecord")) return
        if (collection === LIKE) {
          demand(record?.$type === LIKE && fake.posts.has(record.subject?.uri), "InvalidRequest")
          const like = `at://${repo}/${collection}/${rkey ?? random()}`
          fake.likes.set(like, record.subject.uri)
          return json(200, { uri: like, cid: nameOf(text) })
        }
        const wrong = wrongWith(record, grant.did)
        if (wrong) throw new Refused(...wrong)
        demand(rkey === undefined || /^[2-7a-j][2-7a-z]{12}$/.test(rkey), "InvalidRequest", "Invalid record key")
        const uri = `at://${repo}/${collection}/${rkey ?? `3l${(++posted).toString(36).padStart(11, "2")}`}`
        // The real one writes no second record under a key that is taken, and says so like a failure of its own: its
        // tree of records throws there, and nothing on the way turns that into a refusal. That is read from its source
        // (packages/repo/src/mst/mst.ts of bluesky-social/atproto), and no real server was ever asked.
        demand(!fake.posts.has(uri), "InternalServerError", "Internal Server Error", 500)
        const post: FakePost = { uri, did: repo, record, at: tick(), unseen: fake.slow > 0 }
        fake.posts.set(uri, post)
        fake.written.push(post)
        if (!post.unseen) tell("create", post)
        else if (Number.isFinite(fake.slow)) {
          const timer = setTimeout(() => {
            timers.delete(timer)
            fake.arrive(uri)
          }, fake.slow).unref()
          timers.add(timer)
        }
        // The post is there now, whatever becomes of the reply.
        if (await note("created")) return
        return json(200, {
          uri,
          cid: fake.cid(uri),
          commit: { cid: nameOf(uri), rev: "3l" },
          validationStatus: "valid",
        })
      }
      case "POST /xrpc/com.atproto.repo.deleteRecord": {
        const grant = grantOf(req)
        const { repo, collection, rkey } = JSON.parse(text)
        need(grant, { delete: collection }, `repo:${collection}?action=delete`)
        demand(repo === grant.did, "AuthenticationRequired", "Authentication Required", 401)
        if (await note("deleteRecord")) return
        fake.likes.delete(`at://${repo}/${collection}/${rkey}`)
        return json(200, {})
      }
      case "GET /xrpc/com.atproto.repo.getRecord": {
        if (await note("getRecord")) return
        const { repo, collection, rkey } = Object.fromEntries(searchParams)
        const uri = `at://${repo}/${collection}/${rkey}`
        const post = fake.posts.get(uri)
        demand(post, "RecordNotFound", `Could not locate record: ${uri}`)
        return json(200, { uri, cid: fake.cid(uri), value: post!.record })
      }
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
      const hint = known && error.hint ? { "WWW-Authenticate": error.hint } : {}
      res.writeHead(known ? error.status : 500, { "Content-Type": "application/json", "DPoP-Nonce": nonce, ...hint })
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

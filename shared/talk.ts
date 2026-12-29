import type { Person } from "./protocol.ts"

/**
 * What people say about a question on Bluesky. A post is about a question if it links to its page, and so is whatever
 * answers or quotes such a post. Only where they are is kept here. What they say comes from Bluesky each time, so
 * whatever somebody deletes there is gone here as well.
 *
 *   GET  /api/talk/:question          the newest ones with the first replies to each, or older ones from `before` on
 *   GET  /api/talk/:question/thread   one of them with everything below it: ?post=<its address>
 *   POST /api/talk/:question/report   somebody should have a look at one of them
 *   POST /api/talk/:question/post     write one, or an answer to one, as a post of your own on Bluesky
 *
 * Anybody can read them, as they can on Bluesky. How many there are is in the tallies (see StatsRow in protocol.ts).
 * Writing one from here takes a yes of its own over at Bluesky: see Posting below.
 */
export interface Post {
  /** Its address on Bluesky: at://<who wrote it>/app.bsky.feed.post/<key> */
  uri: string
  by: Person
  /** They are here as well, so there is a page about them. */
  here?: true
  /** Unix milliseconds. */
  at: number
  /** The post that it answers, if it is an answer. That can be another answer in the same thread. */
  parent?: string
  words: Words
  /** What it is written in, such as "pt-BR", if it says so. */
  lang?: string
  /** Another page that comes with it. */
  link?: { url: string; title: string }
  /** What comes with it and is only to be seen on Bluesky. */
  media?: "picture" | "video"
  /** Another post that it is about, and who wrote that. */
  quotes?: { uri: string; name: string }
  likes: number
  /** You have reported it. */
  reported?: true
}

/** Some of it leads somewhere: that comes with the address. */
export type Words = (string | [text: string, url: string])[]

export interface Thread extends Post {
  /**
   * The first of them, in the order in which they were written. Each says which post it answers, so the page can
   * put it below that one. One whose `parent` is not among them belongs right below the post the thread begins with.
   */
  replies: Post[]
  /** How many more there are. */
  more: number
}

/**
 * One thread with as many of its answers as fit: so many at most, the oldest first. The rest is on Bluesky. That goes
 * for an answer that is written from here into a thread that is full as well: it is in the reply to writing it and
 * counted in `more`, and reading the thread again does not bring it. So a page keeps what it got back.
 */
export const MOST_ANSWERS = 200

export interface ThreadResponse {
  /** Null if it is gone, or not for whoever asks. */
  thread: Thread | null
  incomplete: boolean
  forMembers: boolean
}

export interface TalkResponse {
  /** The newest first. */
  threads: Thread[]
  /** If there are older ones: send this as `before` to get them. */
  next: string | null
  /** Bluesky did not say enough about some of them, so they are missing. */
  incomplete: boolean
  /** Some are only for people who are signed in, because whoever wrote them wants it that way. */
  forMembers: boolean
}

export interface ReportRequest {
  uri: string
}

/** Once so many people have reported one, nobody sees it until an owner has looked at it. */
export const ENOUGH_REPORTS = 3

// ---------------------------------------------------------------- writing one from here

/**
 * Whether somebody can write posts from here. Signing in does not allow that: it only says who somebody is. Whoever
 * wants to write here is sent to Bluesky once more, where they are asked whether Cohere may write posts for them, and
 * nothing else. That yes is kept on the server until they take it back, sign out everywhere or delete their account.
 *
 *   GET  /api/posting            where you are with that, visitors as well
 *   POST /api/posting/ask        where to go to say yes: Bluesky sends you back to /api/posting/callback
 *   POST /api/posting/stop       take it back
 *
 * After the way back, the page finds ?posting=<PostingNews> in its address.
 */
export interface PostingState {
  /**
   * "off": nobody can write from here, and the page links to Bluesky as it always has. "sign-in": whoever signs in
   * can. "ask": Bluesky has to ask you first. "ready": you can write.
   */
  state: "off" | "sign-in" | "ask" | "ready"
}

export interface PostingAskRequest {
  /** Which page to come back to, as a path on this site. */
  back: string
}

/** The address to go to now. Otherwise it is not on offer, or Bluesky does not answer. */
export type PostingAskReply = { url: string } | { problem: "off" | "unreachable" }

/**
 * "ready": it has worked. "cancelled": they said no. "other-account": they said yes with another account than the
 * one they are signed in with here, so nothing was kept. "failed": anything else, and nothing was kept either.
 */
export type PostingNews = "ready" | "cancelled" | "other-account" | "failed"

/** As long as Bluesky lets a post be: user-perceived characters, not bytes. */
export const MOST_LETTERS = 300

export interface WriteRequest {
  /**
   * Made up by the browser for this one post: 16 to 64 of A-Z a-z 0-9 _ and -. Whoever sends the same again, because
   * no reply came, gets the post that there already is, and no second one.
   */
  key: string
  /** What they wrote, and nothing else. The link to the question comes with it as a card, or as the post it answers. */
  text: string
  /** The post that it answers. Left out, it begins a new thread about the question. */
  parent?: string
  /** What it is written in, as the browser says: "en" or "pt-BR". */
  lang?: string
}

export type WriteReply =
  /** It is on Bluesky now. `root` is the post that its thread begins with, or null if it begins one itself. */
  | { post: Post; root: string | null }
  /**
   * Nothing was posted, with one exception: after "unreachable" nobody knows. From then on that text belongs to its
   * key. Send the same key again, whatever a reply in between says, and never offer the text for a post under a new
   * key: that could put the same words on Bluesky twice. `wait` is in seconds, with "slow-down".
   */
  | { problem: WriteProblem; wait?: number }

/**
 * "off": nobody can write from here (see PostingState).
 * "ask": Bluesky has to ask them first, or again: it was taken back, or it has run out.
 * "empty", "too-long": the text.
 * "gone": the post to answer is no longer there, or not for them.
 * "closed": only some people may answer in that thread, or one of the two blocks the other. Bluesky knows for sure.
 * "slow-down": too many in a short time.
 * "unreachable": Bluesky did not answer, or its answer got lost. The post may be there all the same. Sending the same
 *   key again is safe: it gets the post if there is one, and writes it if there is none.
 */
export type WriteProblem = "off" | "ask" | "empty" | "too-long" | "gone" | "closed" | "slow-down" | "unreachable"

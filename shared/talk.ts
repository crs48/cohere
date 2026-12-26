import type { Person } from "./protocol.ts"

/**
 * What people say about a question on Bluesky. A post is about a question if it links to its page, and so is whatever
 * answers or quotes such a post. Only where they are is kept here. What they say comes from Bluesky each time, so
 * whatever somebody deletes there is gone here as well.
 *
 *   GET  /api/talk/:question          the newest ones with the first replies to each, or those from `before` and earlier
 *   POST /api/talk/:question/report   somebody should have a look at one of them
 *
 * Anybody can read them, as they can on Bluesky. How many there are is in the tallies (see StatsRow in protocol.ts).
 */
export interface Post {
  /** Its address on Bluesky: at://<who wrote it>/app.bsky.feed.post/<key> */
  uri: string
  by: Person
  /** They are here as well, so there is a page about them. */
  here?: true
  /** Unix milliseconds. */
  at: number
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
  /** The first of them, in the order in which they were written. */
  replies: Post[]
  /** How many more there are. */
  more: number
}

export interface TalkResponse {
  /** The newest first. */
  threads: Thread[]
  /** If there are older ones: send this as `before` to get them. One of these may come along once more. */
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

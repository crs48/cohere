/**
 * What there is to know about a question, for whoever wants to think about it first.
 *
 *   GET /api/background       all of it, or everything that changed since the cursor the browser holds
 *   GET /api/background/:id   that of one question
 *
 * The starter questions have one, in seed/background. It is the same for everybody, whether they are signed in or not.
 * In its texts, "[2]" stands for the second of its links, which says the same.
 */
export interface Background {
  /** What one has to know to have an opinion on this. */
  about: string
  /** Where the idea comes from, or the argument about it. */
  origin: string
  /** What speaks for it, the way somebody would say it who agrees. */
  agree: string
  disagree: string
  /** What is known: numbers, evidence, and where things stand. */
  facts: string
  /** The most useful ones first. */
  links: Source[]
}

/** `read` explains something, and `opinion` says what its author thinks. */
export type SourceKind = "wiki" | "news" | "study" | "data" | "law" | "opinion" | "read" | "video" | "post"

export interface Source {
  kind: SourceKind
  title: string
  url: string
  /** Who says it: a newspaper, a university, or somebody's name. */
  from: string
  /** As much of it as is known: 2026, 2026-08 or 2026-08-02. */
  date?: string
}

export interface BackgroundsResponse {
  /** Identifies this copy of the database. When it changes, start over. */
  epoch: string
  /** Send it as `since` the next time. */
  cursor: number
  /** These are all there are, and not only those that are new. */
  reset: boolean
  /** Null if a question has none any more. */
  rows: [questionId: string, background: Background | null][]
}

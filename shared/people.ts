import type { Person } from "./protocol.ts"

/**
 * What the server says about the people here, to signed-in readers only.
 *
 *   GET /api/circle        what the people you follow and your followers say, as sums for each question
 *   GET /api/circle/:id    who in your network took each side of one question you answered
 *   GET /api/people        your network for quick search, or one page of the directory with who, order and offset
 *   GET /api/people/:did   one person, and what they said
 *
 * Nothing says when somebody answered, or that they passed, which is also how they can take an answer back.
 */

/** How many agree and disagree: first those whom you follow, and then your followers. Somebody can be both. */
export type CircleRow = [questionId: string, agree: number, disagree: number, agree: number, disagree: number]

export interface CircleResponse {
  /** Stands for the database and for who is around you. Send it along the next time. */
  epoch: string
  /** Send it as `since` the next time. It is 0 if something is about to change that only asking for everything shows. */
  cursor: number
  /**
   * These are all the rows there are, because you have asked for them, or because the epoch is another one now.
   * Otherwise only those of questions that somebody has agreed or disagreed with since. That an answer is gone
   * only shows in all of them. With a single person around you, it would say when that person has passed.
   */
  reset: boolean
  /** False while the server is still finding out whom you follow. */
  ready: boolean
  /** How many of them are here. */
  following: number
  followers: number
  rows: CircleRow[]
}

/** Somebody you follow or who follows you. A mutual appears once, with both flags set. */
export interface CircleAnswer extends Person {
  following: boolean
  follower: boolean
  choice: 1 | -1
}

export interface CircleAnswers {
  people: CircleAnswer[]
  next: number | null
}

/** With fewer questions in common, how much two people agree would say more about their answers than about them. */
export const ENOUGH = 10

export const GROUPS = ["everyone", "network", "mutuals", "following", "followers"] as const
export type Group = (typeof GROUPS)[number]
export const ORDERS = ["alike", "different", "answers", "newest"] as const
export type Order = (typeof ORDERS)[number]

/** Somebody else on Cohere, whether or not you know them. */
export interface Neighbor extends Person {
  /** You follow them. */
  following: boolean
  /** They follow you. */
  follower: boolean
  /** The questions on their profile, including those you have not answered. */
  answers: number
  /**
   * How many questions both of you have agreed or disagreed with, and how often you said the same. Both are 0 as
   * long as there are not ENOUGH of them. They can be a few minutes old.
   */
  both: number
  same: number
}

export interface PeopleResponse {
  ready: boolean
  people: Neighbor[]
  /** Where to continue, even if a block has left a page short or empty. */
  next: number | null
}

/** Anybody who is here. */
export interface Profile {
  person: Person
  following: boolean
  follower: boolean
  answers: [questionId: string, choice: 1 | -1][]
}

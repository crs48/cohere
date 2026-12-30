import type { Neighbor } from "../../shared/people.ts"
import type { Person } from "../../shared/protocol.ts"
import { match } from "./match.ts"

/** Where somebody's page is. A DID is full of colons, and an address may have those as they are. */
export const pageOf = (did: string): string => `/u/${encodeURIComponent(did).replaceAll("%3A", ":")}`

/** What somebody is called: by the name they have picked, or else by their handle. */
export const nameOf = ({ name, handle }: Person): string => name?.trim() || handle

/** Short enough for the middle of a sentence. Some names begin with a flag or a title, and those stay whole. */
export function firstNameOf(person: Person): string {
  const [first = "", second] = nameOf(person).split(/\s+/)
  return second !== undefined && /^\p{L}[\p{L}’'-]+$/u.test(first) ? first : nameOf(person)
}

/** How you know them. */
export function relationOf({ following, follower }: Pick<Neighbor, "following" | "follower">): string {
  if (following && follower) return "You follow each other"
  return following ? "You follow them" : follower ? "Follows you" : ""
}

export interface Matched extends Neighbor {
  /** Null as long as you have too little in common to say. */
  match: number | null
}

/** The command menu lists your closest matches first. */
export function arrangePeople(people: Neighbor[]): Matched[] {
  return people
    .map((person) => ({ ...person, match: match(person.both, person.same) }))
    .sort((a, b) => (b.match ?? -1) - (a.match ?? -1) || b.both - a.both || nameOf(a).localeCompare(nameOf(b)))
}

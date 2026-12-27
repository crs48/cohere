import { ENOUGH, type Tally } from "../../shared/numbers.ts"
import type { View } from "../sync/store.ts"

// The server writes the same numbers into the picture of a question, so they are where it can reach them.
export * from "../../shared/numbers.ts"

/** 1 if everybody who took a side took the same one, 0 for an even split, null if it is too soon to say. */
export function coherence({ agree, disagree }: Tally): number | null {
  const sides = agree + disagree
  return sides < ENOUGH ? null : Math.abs(agree - disagree) / sides
}

/** Whether you are on the side most people took. Null if you passed, it is a tie, or it is too soon to say. */
export function withMajority({ choice, agree, disagree }: Tally & Pick<View, "choice">): boolean | null {
  if (!choice || agree + disagree < ENOUGH || agree === disagree) return null
  return agree > disagree === (choice === 1)
}

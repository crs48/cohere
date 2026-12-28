import { randomInt } from "node:crypto"

/** The 32 letters and digits that Bluesky writes such a key with. In this order they sort the way the numbers do. */
const LETTERS = "234567abcdefghijklmnopqrstuvwxyz"

/** Tells this server apart from another one that makes a key in the very same instant. */
const whoIsCounting = randomInt(1024)
let last = 0

function write(value: number, length: number): string {
  let [written, rest] = ["", value]
  for (let i = 0; i < length; i++) {
    written = LETTERS[rest % 32] + written
    rest = Math.floor(rest / 32)
  }
  return written
}

/**
 * A key for a new record, of the kind that Bluesky's own apps make up for a post: when it was made, in millionths of
 * a second, and after that who counted. Whoever makes up the key knows the address of the post before it is written,
 * and can ask for it later if no reply came.
 */
export function newKey(now = Date.now()): string {
  // Never the same one twice, and never an earlier one, whatever the clock does.
  last = Math.max(now * 1000, last + 1)
  return write(last, 11) + write(whoIsCounting, 2)
}

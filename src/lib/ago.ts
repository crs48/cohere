import { useSyncExternalStore } from "react"

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

const past = new Intl.RelativeTimeFormat("en-US", { style: "narrow" })
const thisYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric" })
const anyYear = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", year: "numeric" })
const exact = new Intl.DateTimeFormat("en-US", { dateStyle: "medium", timeStyle: "short" })

/** How long ago something was, as long as that says more than its date. The clock of the server may be a little ahead. */
export function ago(at: number, now: number): string {
  const since = now - at
  if (since < MINUTE) return "just now"
  if (since < HOUR) return past.format(-Math.floor(since / MINUTE), "minute")
  if (since < DAY) return past.format(-Math.floor(since / HOUR), "hour")
  if (since < 7 * DAY) return past.format(-Math.floor(since / DAY), "day")
  return (new Date(at).getFullYear() === new Date(now).getFullYear() ? thisYear : anyYear).format(at)
}
export const when = (at: number): string => exact.format(at)

/** Nobody needs to know it any better than this, in milliseconds. */
const STEP = 20_000
const now = (): number => Math.floor(Date.now() / STEP) * STEP
function eachStep(callback: () => void): () => void {
  const timer = setInterval(callback, STEP / 4)
  return () => clearInterval(timer)
}
/** The time, for as long as somebody looks. */
export const useNow = (): number => useSyncExternalStore(eachStep, now)

import { setTimeout as sleep } from "node:timers/promises"
import { reasonOf } from "./reason.ts"
import { POST, type PostRecord } from "./record.ts"

/** In a whole minute, somebody always posts something. So a stream that says nothing for this long is broken. */
const SILENCE_MS = 60_000
/** What came in just before it broke off is heard once more. */
const OVERLAP_MS = 5_000
const LONGEST_WAIT_MS = 60_000

/** Something has become of a post on Bluesky. */
export interface Heard {
  uri: string
  did: string
  what: "create" | "update" | "delete"
  /** What it says now. */
  record: PostRecord | null
  /** Unix milliseconds. */
  at: number
}

export interface Listening {
  /** Where it can be heard. If one does not answer, it is the turn of the next. */
  streams: string[]
  /** From when on to listen. Without that, it begins now. In Unix milliseconds. */
  from: number | null
  hear: (post: Heard) => void
  log: (line: string) => void
  silenceMs?: number
  retryMs?: number
}

/**
 * Hears of every post on Bluesky as it is written, changed or deleted. They come one after the other, some of them
 * twice, and none is left out, unless nobody has listened for more than a day.
 */
export function listen({ streams, from, hear, log, silenceMs = SILENCE_MS, retryMs = 1_000 }: Listening) {
  const stop = new AbortController()
  let until = from
  let isLost = false

  /** Done when the connection is over, and says why it is. */
  function connect(stream: string): Promise<string> {
    return new Promise((done) => {
      const query = new URLSearchParams({ collections: POST, kinds: "commit" })
      if (until !== null) query.set("cursor", String(Math.max(0, until - OVERLAP_MS) * 1_000))
      const socket = new WebSocket(`${stream}/xrpc/network.bsky.jetstream.subscribeEvents?${query}`, ["xrpc.v1.json"])
      let latest = Date.now()
      const end = (why: string) => {
        clearInterval(watch)
        stop.signal.removeEventListener("abort", giveUp)
        // Nothing that it still has to say counts any more. The next one says it again.
        socket.onmessage = null
        socket.close()
        done(why)
      }
      const giveUp = () => end("it is no longer needed")
      stop.signal.addEventListener("abort", giveUp)
      const watch = setInterval(() => {
        if (Date.now() - latest > silenceMs) end("it has gone silent")
      }, silenceMs / 4)
      socket.onmessage = ({ data }) => {
        latest = Date.now()
        const post = read(data)
        if (!post) return
        if (isLost) log("Listening to Bluesky again.")
        isLost = false
        // Anybody can put anything into a post. Whatever that does, the next one has to be heard as well.
        try {
          hear(post)
        } catch (error) {
          log(`Could not make sense of a post on Bluesky: ${reasonOf(error)}`)
        }
        until = Math.max(until ?? 0, post.at)
      }
      // What went wrong is not in there, only that something did.
      socket.onerror = () => {}
      socket.onclose = ({ code, reason }) => end(`it was closed (${[code, reason].filter(Boolean).join(" ")})`)
    })
  }

  const work = (async () => {
    let wait = retryMs
    for (let turn = 0; !stop.signal.aborted; turn++) {
      const began = Date.now()
      const why = await connect(streams[turn % streams.length]!)
      if (stop.signal.aborted) return
      if (!isLost) log(`Cannot hear what is posted on Bluesky, and will try again: ${why}`)
      isLost = true
      // One that has gone well for a while was not in vain.
      if (Date.now() - began > LONGEST_WAIT_MS) wait = retryMs
      await sleep(wait, undefined, { signal: stop.signal }).catch(() => {})
      wait = Math.min(LONGEST_WAIT_MS, wait * 2)
    }
  })()

  return {
    /** Everything up to then has been heard. It is null as long as that is nothing. */
    get until() {
      return until
    },
    async close(): Promise<void> {
      stop.abort()
      await work
    },
  }
}

/** One message, if it is about a post. */
export function read(data: unknown): Heard | null {
  try {
    const { payload } = JSON.parse(String(data))
    const { did, rkey, operation: what, collection, record = null, time } = payload
    const at = Date.parse(time)
    if (collection !== POST || !["create", "update", "delete"].includes(what) || !(at > 0)) return null
    if (typeof did !== "string" || typeof rkey !== "string" || (what !== "delete" && !record)) return null
    return { uri: `at://${did}/${POST}/${rkey}`, did, what, record, at }
  } catch {
    return null
  }
}

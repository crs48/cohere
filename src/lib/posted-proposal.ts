const STORAGE = "cohere:posted-proposal"
const TEN_MINUTES = 10 * 60_000

interface Receipt {
  uri: string
  body: string
  refines?: string
  at: number
}

// A reload can come before the public copy. Keep the last confirmation in this tab only.
let latest: Receipt | null = null

function save(receipt: Receipt | null) {
  latest = receipt
  try {
    if (receipt) sessionStorage.setItem(STORAGE, JSON.stringify(receipt))
    else sessionStorage.removeItem(STORAGE)
  } catch {
    // The confirmation still works without storage until the page reloads.
  }
}

export function postedProposal(uri: string, body: string, refines?: string) {
  save({ uri, body, refines, at: Date.now() })
}

/** A link alone is never evidence that we posted anything for the person looking at it. */
export function recentProposal(uri: string | undefined, did: string | undefined): Receipt | null {
  if (!did || !uri?.startsWith(`at://${did}/app.bsky.feed.post/`)) return null
  try {
    const receipt: Receipt | null = latest ?? JSON.parse(sessionStorage.getItem(STORAGE) ?? "null")
    if (receipt?.uri === uri && typeof receipt.body === "string" && Date.now() - receipt.at < TEN_MINUTES) {
      return receipt
    }
  } catch {
    // No confirmation was kept.
  }
  return null
}

export function receivedProposal(receipt: Receipt) {
  if (!latest || latest.uri === receipt.uri) save(null)
}

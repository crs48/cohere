const BLUESKY = "https://bsky.app"

/**
 * Where somebody writes a post about a question. The link in it is how it finds its way back here, and Bluesky makes a
 * card with the question out of it. They begin to write below that.
 */
export const composerFor = (question: string): string =>
  `${BLUESKY}/intent/compose?text=${encodeURIComponent(`${location.origin}/q/${question}\n\n`)}`

export const profileOn = (did: string): string => `${BLUESKY}/profile/${encodeURIComponent(did).replaceAll("%3A", ":")}`

/** Where a post is, with everything that has been said below it. */
export function postOn(uri: string): string {
  const [did = "", , key = ""] = uri.replace("at://", "").split("/")
  return `${profileOn(did)}/post/${encodeURIComponent(key)}`
}

/** The site that an address leads to, as people know it. */
export function siteOf(url: string): string {
  try {
    return new URL(url).host.replace(/^www\./, "")
  } catch {
    return url
  }
}

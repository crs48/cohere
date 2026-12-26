/** What people write into their comments, and the addresses among it. */
export type Bit = string | { url: string; label: string }

const ADDRESS = /https?:\/\/[^\s<>"“”]+/gi
/** The end of a sentence is not a part of an address, and neither is a bracket that was opened before it. */
const AFTER = /[.,;:!?'’…*\])]$/
const LONG = 44

export function bits(text: string): Bit[] {
  const bits: Bit[] = []
  let done = 0
  for (const { 0: found, index } of text.matchAll(ADDRESS)) {
    const address = trim(found)
    const link = linkTo(address)
    if (!link) continue
    if (index > done) bits.push(text.slice(done, index))
    bits.push(link)
    done = index + address.length
  }
  if (done < text.length) bits.push(text.slice(done))
  return bits
}

function trim(address: string): string {
  let rest = address
  while (AFTER.test(rest) && !(rest.endsWith(")") && isBalanced(rest))) rest = rest.slice(0, -1)
  return rest
}
/** As in https://en.wikipedia.org/wiki/Coherence_(physics) */
const isBalanced = (address: string): boolean => address.split("(").length >= address.split(")").length

/** Says where it really leads: letters that only look like others come out in the way that browsers write them. */
function linkTo(address: string): Bit | null {
  try {
    const { href, host, pathname, search, username } = new URL(address)
    // What looks like the name of a site in front of an "@" is not where it leads.
    if (username) return null
    const path = pathname + search
    const label = host.replace(/^www\./, "") + (path === "/" ? "" : path)
    return { url: href, label: label.length > LONG ? `${label.slice(0, LONG - 1)}…` : label }
  } catch {
    return null
  }
}

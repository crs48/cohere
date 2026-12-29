/**
 * Finds the tags of a page in the time it takes to read the page once. A pattern like /<[^>]+>/ looks from every "<"
 * to the end of the page if no ">" follows, so a page of 3 MB that is nothing but "<a " would keep it busy for an
 * hour, and one page must not hold up a run. Each of these gives what the pattern beside it gives.
 */

/** A space in the place of every tag: /<[^>]+>/g. After the last ">", no tag ends. */
export function untagged(html: string): string {
  const closed = html.lastIndexOf(">") + 1
  return html.slice(0, closed).replace(/<[^>]+>/g, " ") + html.slice(closed)
}

/** Every tag of that name, like <meta property="og:title" content="...">: /<meta\b[^>]*>/gi. */
export const tagsNamed = (html: string, name: string): string[] =>
  html.slice(0, html.lastIndexOf(">") + 1).match(new RegExp(`<${name}\\b[^>]*>`, "gi")) ?? []

/**
 * What stands between the first tag that begins like `opener` and the next `closer`, as in
 * /<title[^>]*>([\s\S]*?)<\/title>/i. If the first one has no end, none after it has one either.
 */
export function inside(html: string, opener: RegExp, closer: RegExp): string | undefined {
  const tag = html.search(opener)
  const from = tag < 0 ? 0 : html.indexOf(">", tag) + 1
  if (from === 0) return undefined
  const rest = html.slice(from)
  const end = rest.search(closer)
  return end < 0 ? undefined : rest.slice(0, end)
}

/**
 * A space in the place of every part of those names, from <nav to </nav>: /<(nav|form)\b[\s\S]*?<\/\1>/gi.
 * A name that has no end left is not looked for again.
 */
export function without(html: string, names: string[]): string {
  const opener = new RegExp(`<(${names.join("|")})\\b`, "gi")
  const closers = new Map(names.map((name) => [name, new RegExp(`</${name}>`, "gi")]))
  const endless = new Set<string>()
  const kept: string[] = []
  let from = 0
  for (let found = opener.exec(html); found; found = opener.exec(html)) {
    const name = found[1]!.toLowerCase()
    const closer = closers.get(name)!
    closer.lastIndex = opener.lastIndex
    const end = endless.has(name) ? null : closer.exec(html)
    if (!end) endless.add(name)
    else {
      kept.push(html.slice(from, found.index))
      from = opener.lastIndex = closer.lastIndex
    }
  }
  return [...kept, html.slice(from)].join(" ")
}

/**
 * The first tag that has `word` in it as one of its own, as /<\w+\b[^>]*\sitemprop=["']datePublished["'][^>]*>/i
 * finds it. It is looked for from the word, and each stretch between two ">" only once. The word has no ">" in it.
 */
export function tagWith(html: string, word: RegExp): string {
  const [each, once] = [new RegExp(word.source, "gi"), new RegExp(word.source, "i")]
  let looked = 0
  for (const { index } of html.matchAll(each)) {
    if (index < looked) continue
    const end = html.indexOf(">", index)
    if (end < 0) return ""
    looked = end
    const stretch = html.slice(html.lastIndexOf(">", index) + 1, end + 1)
    const tag = stretch.search(/<\w/)
    if (tag >= 0 && once.test(stretch.slice(tag))) return stretch.slice(tag)
  }
  return ""
}

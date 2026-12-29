/** Is a name that a sentence says also on the page that it names? Nothing in here reads or writes anything. */

/** A text in which names can be compared: no accents, no capitals, and one kind of apostrophe. */
export const flat = (text: string): string =>
  text.normalize("NFKD").replace(/\p{M}/gu, "").replace(/[’‘]/g, "'").replace(/&amp;/g, "&").toLowerCase()

/** Other words for the same. A space at the end keeps "us" from being found in "use". */
const SAME: Record<string, string[]> = {
  britain: ["uk", "u.k.", "british", "united kingdom", "england", "gov.uk", "gb"],
  uk: ["united kingdom", "britain", "british", "gov.uk"],
  british: ["uk", "britain"],
  us: ["u.s.", "united states", "america", "usa"],
  "united states": ["u.s.", "us ", "america", "usa"],
  "united kingdom": ["uk", "u.k.", "britain", "british", "gov.uk"],
  america: ["u.s.", "united states"],
  american: ["u.s.", "united states", "us "],
  americans: ["u.s.", "american", "us adults", "united states"],
  eu: ["european union", "european commission", "europe"],
  "european union": ["eu ", "eu's", "european commission", "european parliament"],
  europe: ["european", "eu "],
  europeans: ["europe", "eu "],
  un: ["united nations", "u.n."],
  "united nations": ["un ", "u.n."],
  ai: ["artificial intelligence"],
  bc: ["bce", "b.c."],
  bce: ["bc", "b.c."],
  jesus: ["christ"],
  bible: ["biblical", "genesis", "leviticus", "deuteronomy", "exodus", "luke", "matthew"],
  congress: ["senate", "house of representatives", "congressional"],
  turkey: ["turkish", "turkiye"],
  vienna: ["wien"],
  new: ["nyc"],
  york: ["nyc"],
  city: ["nyc"],
  buddhists: ["buddhist", "buddhism"],
  muslims: ["muslim", "islam"],
  republicans: ["republican", "gop"],
  ...pairs("netherlands dutch england english germany german france french china chinese japan japanese"),
  ...pairs("india indian denmark danish sweden swedish switzerland swiss ireland irish canada canadian"),
  ...pairs("australia australian italy italian spain spanish greece greek athens athenian rome roman"),
  ...pairs("africa african asia asian norway norwegian finland finnish poland polish brazil brazilian"),
  ...pairs("mexico mexican russia russian israel israeli egypt egyptian"),
  ...pairs("dutch netherlands chinese china germans german romans roman greeks greek"),
  ...pairs("christians christian democrats democrat"),
}

/** "denmark danish" says that Danish will do where a sentence says Denmark. */
function pairs(words: string): Record<string, string[]> {
  const all = words.split(" ")
  return Object.fromEntries(all.flatMap((word, at) => (at % 2 === 0 ? [[word, [all[at + 1]!]]] : [])))
}

/** Words that begin with a capital letter in many sentences, and name nothing. */
const COMMON = new Set(
  (
    "a an the in on at by for from of to and but or yet so as if when while where what who how why some many most more " +
    "few other others both one two three four five six seven eight nine ten since until after before about under over " +
    "it its they their there this that these those he she his her we our you your i not no nor only even still also " +
    "then than critics supporters people studies research researchers experts scientists economists surveys polls " +
    "january february march april may june july august september october november december " +
    "monday tuesday wednesday thursday friday saturday sunday"
  ).split(" "),
)

/** Names of two words. A page that says "EU" has the European Union, and neither "European" nor "Union". */
const TWO_WORDS = Object.keys(SAME).filter((words) => words.includes(" "))

/** A word as a name: without the signs at its end, and then without its “'s”, as in “higher than Britain’s.” */
const name = (word: string): string =>
  flat(word)
    .replace(/[.'-]+$/, "")
    .replace(/'s$/, "")

/** The names in a sentence without its marks: every word with a capital letter that is not a common one. */
export function namesIn(sentence: string): string[] {
  const double = TWO_WORDS.filter((words) => flat(sentence).includes(words))
  const halves = double.flatMap((words) => words.split(" "))
  const capitals = [...sentence.matchAll(/[\p{Lu}][\p{L}’'.-]*/gu)].map(([word]) => name(word))
  // The word that a sentence begins with is mostly no name.
  const first = name(sentence.match(/^[“"]?([\p{L}’'.-]+)/u)?.[1] ?? "")
  const single = [...new Set(capitals)].filter((word) => word && !COMMON.has(word) && !halves.includes(word))
  return [...double, ...single.filter((word) => word !== first || word in SAME)]
}

const isLetter = (sign = ""): boolean => /\p{L}/u.test(sign)

/**
 * Whether a text has a word where a word begins: "us" is not in "houses". A word of up to three letters, and one
 * that is written with a space after it, has to end there as well, or "un" would be in "under". A number may
 * follow it, as in CO2.
 */
function has(text: string, word: string): boolean {
  const name = word.trim()
  // A single letter, like the C of 1.5°C, is on every page, and says nothing either way.
  if (name.length === 1) return text.includes(name)
  const isWhole = name.length <= 3 || name !== word
  for (let at = text.indexOf(name); at >= 0; at = text.indexOf(name, at + 1))
    if (!isLetter(text[at - 1]) && !(isWhole && isLetter(text[at + name.length]))) return true
  return false
}

/** Whether a page that has been through `flat` says a name, or another word for the same. */
export function says(page: string, word: string): boolean {
  return [word, ...(SAME[word] ?? [])].some((same) => has(page, same))
}

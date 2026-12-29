/** Is a number that a sentence says also on the page that it names? Nothing in here reads or writes anything. */

/** A text in which numbers can be compared: 1,200 and 1 200 are 1200, and every dash is the same dash. */
export const flat = (text: string): string =>
  text
    .toLowerCase()
    .replace(/[\u00a0\u202f\u2009]/g, " ")
    .replace(/(\d)[, ](?=\d{3}\b)/g, "$1")
    .replace(/[–—‑]/g, "-")

const WORDS: Record<string, string> = {
  2: "two|second|twice|both|double",
  3: "three|third|triple",
  4: "four|fourth",
  5: "five|fifth",
  6: "six|sixth",
  7: "seven|seventh",
  8: "eight|eighth",
  9: "nine|ninth",
  10: "ten|tenth",
  11: "eleven",
  12: "twelve",
  13: "thirteen",
  14: "fourteen",
  15: "fifteen",
  16: "sixteen",
  17: "seventeen",
  18: "eighteen",
  20: "twenty",
  30: "thirty",
  40: "forty",
  50: "fifty|half",
  100: "hundred",
}
const SIZES: [word: string, size: number][] = [
  ["million|m|mn", 1e6],
  ["billion|bn|b", 1e9],
  ["trillion|tn", 1e12],
  ["thousand|k", 1e3],
]

/** The numbers of a sentence, each of them once: "92.7", "2026". */
export const numbersIn = (sentence: string): string[] => [
  ...new Set([...flat(sentence).matchAll(/\d+(?:\.\d+)?/g)].map(([number]) => number)),
]

/** Whether a page that has been through `flat` says a number: in digits, as a word, or as 1.2 million for 1200000. */
export function says(page: string, number: string): boolean {
  const digits = number.replace(".", "\\.")
  if (new RegExp(`(^|[^\\d.])${digits}(?![\\d]|\\.\\d)`).test(page)) return true
  const word = WORDS[number]
  if (word && new RegExp(`\\b(${word})\\b`).test(page)) return true
  const value = Number(number)
  // "1.5" may be 1.5 million in the sentence, and 1,500,000 on the page. The digits before the last two zeros may be
  // zeros too. Written as “two zeros or more”, a long row of them would be shared out in every way there is.
  if (value < 1000 && new RegExp(`(^|[^\\d])${number.replace(".", "")}\\d*00(?!\\d)`).test(page)) return true
  // And 1200000 in the sentence may be 1.2 million on the page, or 1.23 million.
  return SIZES.some(([words, size]) => {
    const short = String(value / size).replace(".", "\\.")
    return value >= size && new RegExp(`(^|[^\\d.])${short}\\d* ?-?(${words})\\b`).test(page)
  })
}

/** The numbers on the page that come nearest to one that is not there, for whoever looks into it. */
export function near(page: string, number: string): string[] {
  const value = Number(number)
  const close = [...page.matchAll(/\d+(?:\.\d+)?/g)]
    .map(([found]) => found)
    .filter((found) => Math.abs(Number(found) - value) <= Math.max(0.6, value * 0.03))
  return [...new Set(close)].slice(0, 5)
}

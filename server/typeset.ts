import { readFileSync } from "node:fs"
import { fileURLToPath } from "node:url"
import { create, type Font } from "fontkit"

/**
 * Sets text for a picture: how wide it is, where its lines break, and the outlines of its letters. A picture made
 * of outlines looks the same wherever it is drawn, whatever fonts that computer has.
 */
export type Weight = 500 | 600
export interface Style {
  /** The size of the letters, in pixels. */
  size: number
  weight: Weight
  /** What to add after each letter, in parts of the size. */
  spacing?: number
}

/** The font of the site, in the parts that browsers fetch one by one. English only needs the first. */
const PARTS = ["latin", "latin-ext", "extra", "vietnamese", "cyrillic", "cyrillic-ext", "greek", "greek-ext"]
const loaded = new Map<Weight, Font[]>()

function fontsOf(weight: Weight): Font[] {
  let fonts = loaded.get(weight)
  if (!fonts) {
    fonts = PARTS.map((part) => {
      const file = import.meta.resolve(`@fontsource/inter/files/inter-${part}-${weight}-normal.woff2`)
      return create(readFileSync(fileURLToPath(file))) as Font
    })
    loaded.set(weight, fonts)
  }
  return fonts
}

interface Run {
  font: Font
  text: string
}

/** Stretches of the text that one part of the font has all the letters of. None if a letter is in no part. */
function runsOf(text: string, weight: Weight): Run[] | null {
  const runs: Run[] = []
  for (const letter of text) {
    const point = letter.codePointAt(0)!
    const last = runs.at(-1)
    if (last?.font.hasGlyphForCodePoint(point)) {
      last.text += letter
      continue
    }
    const font = fontsOf(weight).find((font) => font.hasGlyphForCodePoint(point))
    if (!font) return null
    runs.push({ font, text: letter })
  }
  return runs
}

/**
 * The font puts an accent over its letter only where it is told that the writing is Latin, also if the letter is
 * Greek or Cyrillic, as in a Russian word that shows where its stress is. All else it sets the same either way.
 */
const laidOut = (font: Font, text: string) => font.layout(text, undefined, "latn")

/**
 * Whether there is a letter for everything in it, and a place for every accent. There is no letter for most of the
 * world's scripts, nor for emoji. And an accent that stays a letter of its own has to be put over the letter before
 * it by the font, which has no place for one on some letters, the Russian я among them, and leaves it beside them.
 */
export function canSet(text: string): boolean {
  const runs = runsOf(text, 600)
  if (!runs) return false
  return runs.every(({ font, text: part }) => {
    if (!/\p{M}/u.test(part)) return true
    // An accent takes no room. If the font has also moved it nowhere, it has found no letter to stand on.
    const places = laidOut(font, part).positions
    return places.every(({ xAdvance, xOffset, yOffset }) => xAdvance > 0 || xOffset !== 0 || yOffset !== 0)
  })
}

/** How wide a text is, in parts of the size of its letters, and how many letters the font made of it. */
interface Measure {
  advance: number
  letters: number
}
/** The same words come again and again: in every size that is tried, and in every picture. */
const measured = new Map<string, Measure>()
const REMEMBER = 5_000

function measure(text: string, weight: Weight): Measure {
  const known = measured.get(`${weight} ${text}`)
  if (known) return known
  const measure = { advance: 0, letters: 0 }
  for (const { font, text: part } of runsOf(text, weight) ?? []) {
    const run = laidOut(font, part)
    measure.advance += run.advanceWidth / font.unitsPerEm
    // An accent that stays a letter of its own takes no room, so it gets none of the spacing either.
    measure.letters += run.positions.filter(({ xAdvance }) => xAdvance > 0).length
  }
  if (measured.size >= REMEMBER) measured.clear()
  measured.set(`${weight} ${text}`, measure)
  return measure
}

/** The width in parts of the size, with the spacing in it. */
function span(text: string, weight: Weight, spacing: number): number {
  const { advance, letters } = measure(text, weight)
  return advance + spacing * letters
}

export const widthOf = (text: string, { size, weight, spacing = 0 }: Style): number =>
  span(text, weight, spacing) * size

const LETTERS = { moveTo: "M", lineTo: "L", quadraticCurveTo: "Q", bezierCurveTo: "C", closePath: "Z" }
const short = (value: number): string => String(Math.round(value * 10) / 10)

/** The outlines of one line, as the `d` of an SVG path: from `x` on, standing on `y`. */
export function outline(text: string, x: number, y: number, { size, weight, spacing = 0 }: Style): string {
  let d = ""
  // What the spacing moved the pen by after the last letter. An accent belongs to that letter, not to the pen.
  let moved = 0
  for (const { font, text: part } of runsOf(text, weight) ?? []) {
    const scale = size / font.unitsPerEm
    const run = laidOut(font, part)
    run.glyphs.forEach((glyph, i) => {
      const { xAdvance, xOffset, yOffset } = run.positions[i]!
      const [left, base] = [x + xOffset * scale - (xAdvance > 0 ? 0 : moved), y - yOffset * scale]
      for (const { command, args } of glyph.path.commands) {
        // In a font up is up, in a picture it is down.
        const points = args.map((value, at) => short(at % 2 ? base - value * scale : left + value * scale))
        d += LETTERS[command] + points.join(" ")
      }
      if (xAdvance <= 0) return
      moved = spacing * size
      x += xAdvance * scale + moved
    })
  }
  return d
}

/**
 * Breaks a text into as few lines as it takes, and then makes those as even as they can be, as a headline is set.
 * A word that is wider than a line goes on in the next one.
 */
export function wrap(text: string, width: number, { size, weight, spacing = 0 }: Style): string[] {
  const room = width / size
  const words = text
    .split(/\s+/)
    .filter(Boolean)
    .flatMap((word) => (span(word, weight, spacing) > room ? chop(word, room, weight, spacing) : [word]))
  if (!words.length) return []
  const widths = words.map((word) => span(word, weight, spacing))
  const space = span(" ", weight, spacing)
  const within = (limit: number): string[][] => {
    const lines: string[][] = [[]]
    let used = 0
    words.forEach((word, i) => {
      const longer = used === 0 ? widths[i]! : used + space + widths[i]!
      const full = longer > limit && used > 0
      if (full) lines.push([])
      lines.at(-1)!.push(word)
      used = full ? widths[i]! : longer
    })
    return lines
  }
  const fewest = within(room).length
  let [tooNarrow, enough] = [Math.max(...widths) - 0.001, room]
  while (enough - tooNarrow > 0.02) {
    const between = (tooNarrow + enough) / 2
    if (within(between).length > fewest) tooNarrow = between
    else enough = between
  }
  return within(enough).map((line) => line.join(" "))
}

/** A little less than the line holds, because letters next to each other can come out wider than one by one. */
const CAREFUL = 0.98

function chop(word: string, room: number, weight: Weight, spacing: number): string[] {
  const parts: string[] = []
  let rest = [...word]
  while (rest.length) {
    // As many letters as their widths say, each as it is after the one before it, and fewer if together they are wider.
    let [keep, used] = [1, span(rest[0]!, weight, spacing)]
    while (keep < rest.length) {
      const wide = span(rest[keep - 1]! + rest[keep]!, weight, spacing) - span(rest[keep - 1]!, weight, spacing)
      if (used + wide > room * CAREFUL) break
      used += wide
      keep++
    }
    while (keep > 1 && span(rest.slice(0, keep).join(""), weight, spacing) > room) keep--
    parts.push(rest.slice(0, keep).join(""))
    rest = rest.slice(keep)
  }
  return parts
}

/** The text, or as much of it as fits, with an ellipsis that says there was more. */
export function fit(text: string, width: number, style: Style): string {
  if (widthOf(text, style) <= width) return text
  const letters = [...text]
  const cut = (keep: number) => `${letters.slice(0, keep).join("").trimEnd()}…`
  let [fits, tooMany] = [0, letters.length]
  while (tooMany - fits > 1) {
    const between = Math.floor((fits + tooMany) / 2)
    if (widthOf(cut(between), style) <= width) fits = between
    else tooMany = between
  }
  return cut(fits)
}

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

/** Whether there is a letter for everything in it. There is none for most of the world's scripts, nor for emoji. */
export const canSet = (text: string): boolean => runsOf(text, 600) !== null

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
    const run = font.layout(part)
    measure.advance += run.advanceWidth / font.unitsPerEm
    measure.letters += run.glyphs.length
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
  for (const { font, text: part } of runsOf(text, weight) ?? []) {
    const scale = size / font.unitsPerEm
    const run = font.layout(part)
    run.glyphs.forEach((glyph, i) => {
      const { xAdvance, xOffset, yOffset } = run.positions[i]!
      const [left, base] = [x + xOffset * scale, y - yOffset * scale]
      for (const { command, args } of glyph.path.commands) {
        // In a font up is up, in a picture it is down.
        const points = args.map((value, at) => short(at % 2 ? base - value * scale : left + value * scale))
        d += LETTERS[command] + points.join(" ")
      }
      x += (xAdvance / font.unitsPerEm + spacing) * size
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
  const parts = [""]
  let used = 0
  for (const letter of word) {
    const wide = span(letter, weight, spacing)
    if (used + wide > room * CAREFUL && parts.at(-1)) {
      parts.push("")
      used = 0
    }
    parts[parts.length - 1] += letter
    used += wide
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

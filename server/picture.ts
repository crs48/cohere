import { ENOUGH, percent, plural, shares } from "../shared/numbers.ts"
import { canSet, fit, outline, type Style, widthOf, wrap } from "./typeset.ts"

/**
 * The picture that stands for a question wherever its link is shared: what it says, where it belongs, and how
 * people answered. It looks like the site at night, as the picture of the site itself does (see scripts/images.ts).
 */
export interface Card {
  body: string
  /** Where it belongs: "Climate and nature", and in there "Oceans". */
  area: string | null
  topic: string | null
  agree: number
  pass: number
  disagree: number
}

/** The size that link previews are made for. */
export const [WIDTH, HEIGHT] = [1200, 630]
const EDGE = 84
/** The line that everything at the bottom stands on. */
const FLOOR = HEIGHT - 78

const [PAGE, INK, QUIET, BUTTON] = ["#101113", "#eeeff2", "#9096a0", "#2a2c31"]
const SIDES = [
  { side: "agree", word: "Agree", color: "#338ced", sign: "M4.9 9.4 7.7 12.2 13.1 6.3" },
  { side: "pass", word: "Pass", color: "#9096a0", sign: "M5 9H13" },
  { side: "disagree", word: "Disagree", color: "#ea6420", sign: "M5.7 5.7 12.3 12.3M12.3 5.7 5.7 12.3" },
] as const
/** The two waves of the logo, as they are in public/icon.svg. */
export const WAVES = ["M10 19.2c4.7-6.2 9.3-6.2 14 0s9.3 6.2 14 0", "M10 29.7c4.7-6.2 9.3-6.2 14 0s9.3 6.2 14 0"]

/** The question is as large as it can be. A long one gets smaller letters and more lines. */
const SIZES = [88, 76, 68, 60, 54, 48, 43, 39, 36, 32, 28, 24]
const LEADING = 1.17
/** Four lines of large type can sit a little closer together. Small type needs the full gap. */
const minLineHeight = (size: number): number => size * (size >= 60 ? 1.125 : LEADING)
/** Between the name of the site and what stands at the bottom. */
const [TOP, BOTTOM] = [146, FLOOR - 100 - 36]
/** How far below the middle of its line a letter stands, from the font’s ascent and descent. */
const BASELINE = (1984 - 494) / (2 * 2048)
/** Large letters want to be closer together than small ones. */
const tight = (size: number): number => (size >= 60 ? -0.042 : size >= 39 ? -0.035 : -0.025)

const NAME: Style = { size: 34, weight: 600, spacing: -0.03 }
const WHERE: Style = { size: 26, weight: 500, spacing: -0.01 }
const WORD: Style = { size: 34, weight: 500, spacing: -0.02 }
const NUMBER: Style = { ...WORD, weight: 600 }
const LABEL: Style = { size: 37, weight: 500, spacing: -0.02 }

const total = ({ agree, pass, disagree }: Card): number => agree + pass + disagree
/**
 * A percentage of a handful of answers says more about chance than about people. Until there are enough,
 * the picture asks instead of telling.
 */
const isCounted = (card: Card): boolean => total(card) >= ENOUGH

const round = (value: number): string => String(Math.round(value * 10) / 10)
const text = (words: string, x: number, y: number, style: Style, color: string): string =>
  `<path d="${outline(words, x, y, style)}" fill="${color}"/>`

/** The picture as SVG, with every letter drawn. Nothing if the font lacks a letter of the question. */
export function draw(card: Card): string | null {
  const body = card.body.trim()
  // More than two accents on one letter reach up into the name of the site, and nobody writes like that.
  if (!body || !canSet(body) || /\p{M}{3,}/u.test(body)) return null
  const parts = [
    `<rect width="${WIDTH}" height="${HEIGHT}" fill="${PAGE}"/>`,
    ...header(card),
    ...question(body),
    ...(isCounted(card) ? result(card) : invitation()),
  ]
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${WIDTH}" height="${HEIGHT}" viewBox="0 0 ${WIDTH} ${HEIGHT}">${parts.join("")}</svg>`
}

/** The same in words, for whoever cannot see the picture. */
export function describe(card: Card): string {
  const body = card.body.trim()
  // A Greek question ends in a semicolon, and after the end of a sentence its quotation marks may still close.
  const said = /[.?!…;][\s"'”’“»)]*$/.test(body) ? body : `${body}.`
  if (!isCounted(card)) return `${said} Agree, pass or disagree?`
  const { agree, pass, disagree } = shares({ ...card, total: total(card) })
  const answers = plural(total(card), "answer")
  return `${said} Of ${answers}, ${percent(agree)} agree, ${percent(pass)} pass and ${percent(disagree)} disagree.`
}

function header({ area, topic }: Card): string[] {
  const logo = 46
  const waves = WAVES.map((wave, i) => `<path d="${wave}" stroke="${i ? SIDES[2].color : SIDES[0].color}"/>`)
  const name = EDGE + logo + 14
  const parts = [
    `<g transform="translate(${EDGE} 66) scale(${logo / 32}) translate(-8 -12)" fill="none" stroke-width="4.6" stroke-linecap="round">${waves.join("")}</g>`,
    text("Cohere", name, 95, NAME, INK),
  ]
  // Both names if there is room for them and letters for them, and the nearer one if not.
  const room = WIDTH - EDGE - (name + widthOf("Cohere", NAME) + 48)
  const names = [area && topic && `${area} › ${topic}`, topic ?? area].filter((name) => name && canSet(name))
  const where = names.find((name) => widthOf(name!, WHERE) <= room) ?? names.at(-1)
  if (where) {
    const shown = fit(where, room, WHERE)
    parts.push(text(shown, WIDTH - EDGE - widthOf(shown, WHERE), 93, WHERE, QUIET))
  }
  return parts
}

/** The lines of the question, and the letters they are set in. */
export function setQuestion(body: string): { lines: string[]; style: Style } {
  const [width, height] = [WIDTH - 2 * EDGE, BOTTOM - TOP]
  let style: Style = { size: SIZES[0]!, weight: 600 }
  let lines: string[] = []
  const words = body.trim().split(/\s+/).join(" ")
  // The largest letters in which it fits with every word in one piece. Only a word that is too long for that in
  // any size is broken, and then the largest letters in which it fits at all.
  const fits = (whole: boolean): boolean =>
    SIZES.some((size) => {
      style = { size, weight: 600, spacing: tight(size) }
      lines = wrap(body, width, style)
      return lines.length * minLineHeight(size) <= height && (!whole || lines.join(" ") === words)
    })
  if (!fits(true)) fits(false)
  // Nobody writes a question that does not fit by now. If somebody does, the picture says that there is more.
  const most = Math.floor(height / minLineHeight(style.size))
  if (lines.length > most) lines = [...lines.slice(0, most - 1), fit(lines.slice(most - 1).join(" "), width, style)]
  return { lines, style }
}

function question(body: string): string[] {
  const { lines, style } = setQuestion(body)
  const line = Math.min(style.size * LEADING, (BOTTOM - TOP) / lines.length)
  const first = (TOP + BOTTOM - (lines.length - 1) * line) / 2 + BASELINE * style.size
  return lines.map((words, i) => text(words, EDGE, first + i * line, style, INK))
}

/** How people answered: a bar that is divided as they are, and the same in numbers. */
function result(card: Card): string[] {
  const [gap, tall, top] = [8, 24, FLOOR - 98]
  const share = shares({ ...card, total: total(card) })
  const parts: string[] = []

  // Whoever is there can be seen, however few they are. The others make room for them.
  const there = SIDES.filter(({ side }) => card[side] > 0)
  const room = WIDTH - 2 * EDGE - gap * (there.length - 1)
  const fair = there.map(({ side }) => (room * card[side]) / total(card))
  const spare = fair.reduce((sum, wide) => sum + Math.max(0, wide - tall), 0)
  const missing = fair.reduce((sum, wide) => sum + Math.max(0, tall - wide), 0)
  let x = EDGE
  there.forEach(({ color }, i) => {
    const wide = fair[i]! <= tall ? tall : fair[i]! - (missing * (fair[i]! - tall)) / spare
    parts.push(
      `<rect x="${round(x)}" y="${top}" width="${round(wide)}" height="${tall}" rx="${tall / 2}" fill="${color}"/>`,
    )
    x += wide + gap
  })

  x = EDGE
  for (const { side, word, color } of SIDES) {
    const number = percent(share[side])
    parts.push(`<circle cx="${round(x + 9)}" cy="${FLOOR - 12.5}" r="9" fill="${color}"/>`)
    parts.push(text(number, x + 30, FLOOR, NUMBER, INK))
    x += 30 + widthOf(number, NUMBER) + 10
    parts.push(text(word, x, FLOOR, WORD, QUIET))
    x += widthOf(word, WORD) + 44
  }
  const answers = plural(total(card), "answer")
  parts.push(text(answers, WIDTH - EDGE - widthOf(answers, WORD), FLOOR, WORD, QUIET))
  return parts
}

/** The three answers, as they wait on the site for whoever comes. */
function invitation(): string[] {
  const [gap, tall, sign] = [20, 100, 44]
  const wide = (WIDTH - 2 * EDGE - 2 * gap) / 3
  return SIDES.flatMap(({ word, color, sign: lines }, i) => {
    const [x, y] = [EDGE + i * (wide + gap), FLOOR - tall]
    const from = x + (wide - sign - 13 - widthOf(word, LABEL)) / 2
    return [
      `<rect x="${round(x)}" y="${y}" width="${round(wide)}" height="${tall}" rx="22" fill="${BUTTON}"/>`,
      `<rect x="${round(x + 1)}" y="${y + 1}" width="${round(wide - 2)}" height="${tall - 2}" rx="21" fill="none" stroke="#fff" stroke-opacity="0.08" stroke-width="2"/>`,
      `<g transform="translate(${round(from)} ${y + (tall - sign) / 2}) scale(${sign / 18})" fill="none" stroke="${color}" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="${lines}"/></g>`,
      text(word, from + sign + 13, y + tall / 2 + 13.5, LABEL, INK),
    ]
  })
}

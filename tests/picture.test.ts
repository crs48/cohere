import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import { test } from "node:test"
import { type Card, describe, draw, HEIGHT, setQuestion, WAVES, WIDTH } from "../server/picture.ts"
import { outline, type Style, widthOf } from "../server/typeset.ts"
import { root } from "./helpers.ts"

interface Area {
  name: string
  topics: { name: string; questions: { body: string; spicy?: boolean }[] }[]
}
const areas = JSON.parse(readFileSync(join(root, "seed/questions.json"), "utf8")) as Area[]
const seeded: Card[] = areas.flatMap((area) =>
  area.topics.flatMap((topic) =>
    topic.questions
      .filter(({ spicy }) => !spicy)
      .map(({ body }) => ({ body, area: area.name, topic: topic.name, agree: 0, pass: 0, disagree: 0 })),
  ),
)
const card = (body: string, [agree, pass, disagree]: number[] = [0, 0, 0]): Card => ({
  body,
  area: "Climate and nature",
  topic: "Oceans",
  agree: agree!,
  pass: pass!,
  disagree: disagree!,
})

const EDGE = 84
const [PAGE, INK, QUIET] = ["#101113", "#eeeff2", "#9096a0"]
const [AGREE, PASS, DISAGREE] = ["#338ced", "#9096a0", "#ea6420"]
/** What is where from top to bottom: the name of the site and the topic, the question, and the answers. */
const BANDS = { top: [60, 112], middle: [144, 418], bottom: [450, 566] } as const

interface Box {
  color: string
  left: number
  right: number
  top: number
  bottom: number
}
/** Where each piece of writing is in the picture: the smallest box around the outlines of its letters. */
function writingIn(svg: string): Box[] {
  return [...svg.matchAll(/<path d="(M[^"]*)" fill="(#\w+)"\/>/g)].map(([, d, color]) => {
    const numbers = d!.match(/-?\d+(\.\d+)?/g)!.map(Number)
    const [xs, ys] = [numbers.filter((_, i) => i % 2 === 0), numbers.filter((_, i) => i % 2 === 1)]
    return {
      color: color!,
      left: Math.min(...xs),
      right: Math.max(...xs),
      top: Math.min(...ys),
      bottom: Math.max(...ys),
    }
  })
}
const bandOf = ({ top, bottom }: Box) =>
  Object.entries(BANDS).find(([, [from, to]]) => top >= from && bottom <= to)?.[0] ?? `nowhere (${top} to ${bottom})`
const rects = (svg: string) =>
  [
    ...svg.matchAll(
      /<rect x="([\d.]+)" y="([\d.]+)" width="([\d.]+)" height="([\d.]+)" rx="([\d.]+)" fill="(#\w+)"\/>/g,
    ),
  ].map(([, x, y, width, height, , color]) => ({
    x: Number(x),
    y: Number(y),
    width: Number(width),
    height: Number(height),
    color,
  }))

/** Nothing sticks out, nothing runs into anything else, and everything is where it belongs. */
function assertTidy(svg: string, said: string): Box[] {
  const writing = writingIn(svg)
  for (const box of writing) {
    assert.ok(box.left >= EDGE - 4 && box.right <= WIDTH - EDGE + 2, `${said}: from ${box.left} to ${box.right}`)
    assert.notEqual(bandOf(box).split(" ")[0], "nowhere", `${said}: ${bandOf(box)}`)
  }
  for (const band of ["top", "bottom"]) {
    const row = writing.filter((box) => bandOf(box) === band).sort((a, b) => a.left - b.left)
    row.forEach((box, i) => {
      if (i) assert.ok(box.left - row[i - 1]!.right >= 8, `${said}: two pieces of writing run into each other`)
    })
  }
  return writing
}

test("every starter question with a preview fits in its picture, in large letters", () => {
  assert.equal(seeded.length, 1209)
  const sizes = new Map<number, number>()
  seeded.forEach((question, i) => {
    // Half of them with a result, half without.
    const svg = draw(i % 2 ? { ...question, agree: 40 + i, pass: i % 7, disagree: 3 * i } : question)
    assert.ok(svg, question.body)
    const writing = assertTidy(svg, question.body)
    const { lines, style } = setQuestion(question.body)
    assert.equal(lines.join(" "), question.body, "nothing is left out")
    assert.equal(writing.filter((box) => bandOf(box) === "middle").length, lines.length)
    sizes.set(style.size, (sizes.get(style.size) ?? 0) + 1)
  })
  assert.ok(Math.min(...sizes.keys()) >= 60, `the smallest letters are ${Math.min(...sizes.keys())} pixels`)
})

test("the longest question that anybody can ask fits too, whatever it is made of", () => {
  const sentence =
    "Strict AI rules hold a country back, and whoever writes them should have to say “why” in words that everybody, really everybody, understands."
  const longest = [
    sentence.slice(0, 140),
    "W".repeat(140),
    `${"W".repeat(16)} `.repeat(9).slice(0, 140).trim(),
    `${"@".repeat(23)} `.repeat(6).slice(0, 140).trim(),
    "Supercalifragilisticexpialidocious".repeat(5).slice(0, 140),
    "Wi ".repeat(47).trim(),
    "—".repeat(140),
    "‱".repeat(140),
    `${"Щ".repeat(70)} ${"Ω".repeat(69)}`,
    // Letters that push each other apart: a row of them is far wider than they are one by one.
    "ï".repeat(140),
    `Is this a word that is too wide for it? ${"ï".repeat(40)}`,
  ]
  for (const body of longest) {
    for (const answers of [
      [0, 0, 0],
      [700, 20, 300],
    ]) {
      const svg = draw(card(body, answers))
      assert.ok(svg, body)
      assertTidy(svg, body)
    }
    const { lines, style } = setQuestion(body)
    assert.equal(lines.join("").replaceAll(" ", ""), body.replaceAll(" ", ""), `nothing of it is left out: ${body}`)
    for (const line of lines) assert.ok(widthOf(line, style) <= WIDTH - 2 * EDGE, `${line} is too wide`)
  }
})

test("what even the smallest letters cannot hold ends by saying that there is more", () => {
  // The widest thing in the font, as often as a question is long. No more than nine lines of it fit.
  const arrows = "🡐".repeat(140)
  const { lines, style } = setQuestion(arrows)
  assert.equal(style.size, 24)
  assert.equal(lines.length, 9)
  assert.ok(lines.at(-1)!.endsWith("…") && arrows.startsWith(lines.join("").slice(0, -1)), lines.at(-1))
  for (const line of lines) assert.ok(widthOf(line, style) <= WIDTH - 2 * EDGE, `${line} is too wide`)
  assertTidy(draw(card(arrows, [700, 20, 300]))!, "arrows")
})

test("a line of the question is never wider than the picture has room for", () => {
  for (const { body } of seeded.filter((_, i) => i % 9 === 0)) {
    const { lines, style } = setQuestion(body)
    for (const line of lines) assert.ok(widthOf(line, style) <= WIDTH - 2 * EDGE, line)
    // As even as they can be: no line is alone with a single short word while another is full.
    if (lines.length > 1) {
      const widths = lines.map((line) => widthOf(line, style))
      assert.ok(Math.min(...widths) > Math.max(...widths) * 0.4, `${lines.join(" | ")}`)
    }
  }
})

test("with few answers the picture asks, and with enough of them it tells", () => {
  const body = "The open ocean belongs to all of humanity, not to whoever gets there first."
  const asking = draw(card(body, [2, 1, 1]))!
  assert.equal(rects(asking).filter(({ color }) => color === "#2a2c31").length, 3, "the three answers to choose from")
  assert.equal(asking, draw(card(body)), "what cannot be seen makes no difference")
  assert.equal(describe(card(body, [2, 1, 1])), `${body} Agree, pass or disagree?`)

  const telling = draw(card(body, [3, 1, 1]))!
  assert.equal(rects(telling).filter(({ color }) => color === "#2a2c31").length, 0)
  assert.deepEqual(
    rects(telling)
      .filter(({ height }) => height === 24)
      .map(({ color }) => color),
    [AGREE, PASS, DISAGREE],
  )
  assert.equal(describe(card(body, [3, 1, 1])), `${body} Of 5 answers, 60% agree, 20% pass and 20% disagree.`)
  assert.notEqual(telling, draw(card(body, [4, 1, 1])), "one more answer is one more in the picture")
})

test("the numbers are those of the site: they add up, and nobody is rounded away", () => {
  const body = "Children should learn to swim at school"
  assert.equal(describe(card(body, [498, 1, 2])), `${body}. Of 501 answers, >99% agree, <1% pass and <1% disagree.`)
  assert.equal(describe(card(body, [1, 1, 1])), `${body}. Agree, pass or disagree?`)
  assert.equal(describe(card(body, [1, 1, 4])), `${body}. Of 6 answers, 17% agree, 17% pass and 66% disagree.`)
  assert.equal(
    describe(card("Is it?", [12_345, 0, 0])),
    "Is it? Of 12.3K answers, 100% agree, 0% pass and 0% disagree.",
  )
  assert.equal(describe(card("He said “no.”", [0, 0, 0])), "He said “no.” Agree, pass or disagree?")
  for (const body of [
    "Είναι η δημοκρατία σε κίνδυνο;",
    "Er sagte: „Das reicht.“",
    "Elle a dit : « Ça suffit ! »",
    "She said 'no more taxes.'",
  ])
    assert.equal(describe(card(body)), `${body} Agree, pass or disagree?`)
})

test("the bar is divided as the answers are, and nobody is too few to be seen", () => {
  const bar = (answers: number[]) =>
    rects(draw(card("Zoos do more good than harm.", answers))!).filter((r) => r.height === 24)
  const even = bar([50, 25, 25])
  assert.deepEqual(
    even.map(({ color }) => color),
    [AGREE, PASS, DISAGREE],
  )
  assert.ok(Math.abs(even[0]!.width - 2 * even[1]!.width) < 1 && Math.abs(even[1]!.width - even[2]!.width) < 1)
  for (const answers of [
    [50, 25, 25],
    [99_998, 1, 1],
    [1, 99_998, 1],
    [1, 1, 3],
    [5, 0, 0],
    [0, 3, 3],
    [1, 0, 99],
  ]) {
    const parts = bar(answers)
    assert.equal(parts.length, answers.filter(Boolean).length, "nobody there, nothing to see")
    assert.equal(parts[0]!.x, EDGE)
    const end = parts.at(-1)!.x + parts.at(-1)!.width
    assert.ok(Math.abs(end - (WIDTH - EDGE)) < 0.3, `${answers} ends at ${end}`)
    parts.forEach((part, i) => {
      assert.ok(part.width >= 24, `${answers}: ${part.width} wide`)
      if (i) assert.ok(Math.abs(part.x - (parts[i - 1]!.x + parts[i - 1]!.width) - 8) < 0.3)
    })
  }
})

test("however the answers fall, the numbers under the bar have room next to each other", () => {
  const falls = [
    [99_998, 1, 1],
    [1, 99_998, 1],
    [333_333, 333_333, 333_334],
    [888_800, 0, 0],
    [8_888, 88, 888],
    [1, 2, 2],
    [9_999_999, 9_999_999, 9_999_999],
  ]
  for (const answers of falls) assertTidy(draw(card("Zoos do more good than harm.", answers))!, String(answers))
})

test("a long word stays in one piece if smaller letters have room for it", () => {
  for (const body of [
    "Geschwindigkeitsbegrenzung auf Autobahnen: ja.",
    "Self-determination/independence referendums should be binding.",
    "Высокопревосходительство — смешное слово.",
  ]) {
    const { lines, style } = setQuestion(body)
    assert.equal(lines.join(" "), body, "no word is torn")
    assert.ok(style.size >= 60, `${style.size} is still large: ${body}`)
    for (const line of lines) assert.ok(widthOf(line, style) <= WIDTH - 2 * EDGE, line)
  }
  // A word that no size has room for goes on in the next line.
  assert.ok(setQuestion("W".repeat(140)).lines.length > 1)
})

/** Where the outlines of a text have their corners. */
const cornersOf = (d: string): [number, number][] =>
  [...d.matchAll(/[MLQC]([^MLQCZ]*)/g)].flatMap(([, numbers]) => {
    const values = numbers!.split(" ").map(Number)
    return values.flatMap((x, at) => (at % 2 ? [] : [[x, values[at + 1]!] as [number, number]]))
  })

test("an accent that stays a letter of its own stands over its letter and takes no room", () => {
  // Where the stress is in a Russian word. There is no ready-made letter for it, so the accent follows its vowel.
  const stressed = "а\u0301м"
  const plain: Style = { size: 100, weight: 600 }
  const tight: Style = { ...plain, spacing: -0.05 }
  // Small letters end below 59 of 100, so whatever is higher is the accent.
  const accentIn = (style: Style): number => {
    const across = cornersOf(outline(stressed, 0, 0, style)).flatMap(([x, y]) => (y < -59 ? [x] : []))
    assert.ok(across.length > 0, "there is an accent")
    return (Math.min(...across) + Math.max(...across)) / 2
  }
  assert.ok(Math.abs(accentIn(plain) - widthOf("а", plain) / 2) < 10, `over its letter: ${accentIn(plain)}`)
  assert.ok(Math.abs(accentIn(tight) - accentIn(plain)) < 0.2, "the spacing after a letter does not move its accent")
  assert.ok(Math.abs(widthOf("а\u0301", tight) - widthOf("а", tight)) < 0.01, "and it is no wider with it")

  // Two on one letter are written in some languages. A tower of them would reach the name of the site.
  assert.ok(draw(card("A\u0300\u0301ll the open ocean belongs to everybody.")))
  assert.equal(draw(card("A\u0301\u0301\u0301ll the open ocean belongs to everybody.")), null)

  // On some letters the font has no place for an accent, and would leave it beside them. The я is one.
  assert.ok(draw(card("Демокра\u0301тии нужен спор.")), "an accent that finds its letter is drawn")
  assert.equal(
    draw(card("Моя\u0301 земля — моя свобода.")),
    null,
    "one that does not leaves it to the picture of the site",
  )
})

test("a question in letters that the font lacks gets no picture of its own", () => {
  for (const body of ["Pineapple belongs on pizza 🍍", "海は誰のものでもない。", "هل هذا سؤال؟", "A\u200dB joined"])
    assert.equal(draw(card(body)), null, body)
  for (const body of [
    "Η δημοκρατία χρειάζεται διαφωνία.",
    "Демократии нужен спор.",
    "Đồng ý hay không?",
    "Zażółć gęślą jaźń — “naïve” café, 50 % → 60 %",
  ])
    assertTidy(draw(card(body))!, body)
  // The name of a topic is only said if it can be written.
  const unnamed = draw({ ...card("Zoos do more good than harm."), area: null, topic: "動物" })!
  assert.equal(writingIn(unnamed).filter((box) => bandOf(box) === "top").length, 1, "only the name of the site")
})

test("a long name of a topic never runs into the name of the site", () => {
  const long = "A topic with a name that is as long as a name can be, sixty."
  assert.equal(long.length, 60)
  for (const [area, topic] of [
    [long, long],
    [null, long],
    ["Area", long],
    [long, "Oceans"],
    [null, null],
    ["W".repeat(60), "W".repeat(60)],
  ]) {
    const svg = draw({ ...card("Zoos do more good than harm."), area: area!, topic: topic! })!
    const top = assertTidy(svg, `${area} › ${topic}`).filter((box) => bandOf(box) === "top")
    assert.equal(top.length, area || topic ? 2 : 1)
    if (top.length === 2) assert.ok(top[1]!.left - top[0]!.right >= 40, "room between the two")
  }
})

test("a name that the font cannot write is left out, and the question still has its picture", () => {
  const where = (area: string | null, topic: string | null) => {
    const svg = draw({ ...card("Zoos do more good than harm."), area, topic })!
    return assertTidy(svg, `${area} › ${topic}`).filter((box) => bandOf(box) === "top").length - 1
  }
  const alone = draw({ ...card("Zoos do more good than harm."), area: null, topic: "Oceans" })!
  assert.equal(where("Nature", "Oceans 🌊"), 0)
  assert.equal(where(null, "海"), 0)
  assert.equal(where("自然", null), 0)
  assert.equal(where("Nature 🌿", "Oceans"), 1)
  assert.equal(draw({ ...card("Zoos do more good than harm."), area: "Nature 🌿", topic: "Oceans" }), alone)
})

test("the picture is the size that link previews are made for, in the colours of the site at night", () => {
  const svg = draw(card("Zoos do more good than harm.", [3, 1, 1]))!
  assert.deepEqual([WIDTH, HEIGHT], [1200, 630])
  assert.match(svg, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" width="1200" height="630" viewBox="0 0 1200 630">/)
  assert.match(svg, new RegExp(`<rect width="1200" height="630" fill="${PAGE}"/>`))
  const colours = new Set(writingIn(svg).map(({ color }) => color))
  assert.deepEqual([...colours].sort(), [QUIET, INK].sort())
  // The script that draws the picture of the site and the styles of the site name the same colours.
  const styles = readFileSync(join(root, "scripts/images.ts"), "utf8")
  for (const colour of [PAGE, INK, QUIET, AGREE, DISAGREE, "#2a2c31"]) assert.ok(styles.includes(colour), colour)
})

test("the logo in the picture is the logo of the site", () => {
  const icon = readFileSync(join(root, "public/icon.svg"), "utf8")
  assert.deepEqual(
    [...icon.matchAll(/<path d="([^"]+)"/g)].map(([, wave]) => wave),
    WAVES,
  )
})

test("the same question gives the same picture every time", () => {
  const question = card("Nuclear power is safe enough to rely on.", [181, 25, 110])
  assert.equal(draw(question), draw({ ...question }))
  assert.notEqual(draw(question), draw({ ...question, topic: "Energy" }))
  assert.notEqual(draw(question), draw({ ...question, body: "Nuclear power is safe enough to rely on!" }))
})

/**
 * The tools for whoever writes what there is to know about a statement. seed/background/README.md says how that is
 * done, and what the rules are. Without a command, this says what it can do:  node scripts/background.ts
 */
import { examineAll } from "./background/facts.ts"
import { openAll } from "./background/links.ts"
import { read } from "./background/read.ts"
import { check, LENGTHS } from "./background/rules.ts"
import { fileOf, pick, readSeed, type Statement } from "./background/seed.ts"

const HELP = `What there is to know about a statement. How to research and write it: seed/background/README.md

  node scripts/background.ts <command>

  todo [topic...] [--json]    Which statements have no background yet, by area and topic, and how many have one.
  check [id or topic...]      The rules that need no network. Says "ok" or what is wrong with each text, and
                              "(look)" for what only a person can judge. All texts, if you name none.
  links [id or topic...]      Opens every link, and compares it with what the text says about it. Needs the network.
  facts [id or topic...]      Is every number and every name of a sentence on the page that its mark names?
                              Needs the network. Prints the sentences that a person has to look at.
  read <address> [word...]    The passages of a page that have those words, or how the page begins.
  show <id or topic...>       The texts as plain words, to read them.

An id is that of a statement (oceans-1), of a topic (oceans) or of an area (climate), as in seed/questions.json.
Put an address in 'single quotation marks', because the shell trips over ? and (.
The commands that need the network ask a few sites at a time, and never one site twice at once. What comes back is
kept for a day in node_modules/.cache/background, so that no page is asked for again and again.`

const say = (line: string): void => console.log(line)

function report(id: string, wrong: string[], look: string[]): void {
  say(wrong.length === 0 ? `${id}: ok` : `${id}: ${wrong.length} to put right`)
  for (const problem of wrong) say(`  - ${problem}`)
  for (const question of look) say(`  (look) ${question}`)
}

function todo(names: string[], asJson: boolean): boolean {
  const chosen = pick(readSeed().statements, names)
  const missing = chosen.filter(({ background }) => !background)
  const topics = [...new Set(missing.map(({ topic }) => topic))].map((topic) => {
    const { area } = missing.find((statement) => statement.topic === topic)!
    const open = missing.filter((statement) => statement.topic === topic).map(({ id, body }) => ({ id, body }))
    const { id, name, description } = topic
    return {
      area: area.name,
      id,
      name,
      description,
      file: fileOf(topic),
      statements: topic.questions.length,
      missing: open,
    }
  })
  const totals = { statements: chosen.length, written: chosen.length - missing.length, missing: missing.length }
  if (asJson) say(JSON.stringify({ ...totals, topics }, null, 2))
  else {
    for (const [at, topic] of topics.entries()) {
      if (topic.area !== topics[at - 1]?.area) say(`\n${topic.area}`)
      say(`\n  ${topic.id}: ${topic.name}. ${topic.missing.length} of ${topic.statements} to write, into ${topic.file}`)
      say(`  (${topic.description})`)
      for (const { id, body } of topic.missing) say(`    ${id}  ${body}`)
    }
    say(`\n${totals.written} of ${totals.statements} statements have a background, and ${totals.missing} do not.`)
  }
  return true
}

/** Those that have a background. Whoever asks for one by its id is told if it has none. */
function written(names: string[]): { texts: Statement[]; isComplete: boolean } {
  const { statements, misplaced } = readSeed()
  for (const problem of misplaced) say(problem)
  const chosen = pick(statements, names)
  const none = chosen.filter(({ id, background }) => !background && names.includes(id))
  for (const { id } of none) say(`${id}: it has no background yet`)
  return { texts: chosen.filter(({ background }) => background), isComplete: misplaced.length + none.length === 0 }
}

function checkAll(names: string[]): boolean {
  const { texts, isComplete } = written(names)
  const verdicts = texts.map(({ id, background }) => ({ id, ...check(background) }))
  for (const { id, wrong, look } of verdicts) report(id, wrong, look)
  const bad = verdicts.filter(({ wrong }) => wrong.length > 0).length
  say(`${texts.length} texts: ${bad === 0 ? "all of them ok" : `${bad} with something to put right`}.`)
  return isComplete && bad === 0
}

/** The pages are only worth asking for once a text keeps the rules that need no network. */
function ready(names: string[]): { texts: Statement[]; isComplete: boolean } {
  const { texts, isComplete } = written(names)
  const unfinished = texts.filter(({ background }) => check(background).wrong.length > 0)
  for (const { id } of unfinished) say(`${id}: put right what "check ${id}" says first`)
  return {
    texts: texts.filter((text) => !unfinished.includes(text)),
    isComplete: isComplete && unfinished.length === 0,
  }
}

function show(names: string[]): boolean {
  if (names.length === 0) throw new Error("Which ones? Name a statement or a topic by its id.")
  for (const { id, body, background } of pick(readSeed().statements, names)) {
    say(`## ${id}: ${body}`)
    if (!background) say("It has no background yet.")
    for (const name of background ? Object.keys(LENGTHS) : [])
      say(`${name.toUpperCase()}: ${background?.[name as keyof typeof LENGTHS]}`)
    for (const [at, { kind, title, from, date, url }] of (background?.links ?? []).entries())
      say(`  [${at + 1}] ${kind} | ${title} | ${from} | ${date ?? ""} | ${url}`)
    say("")
  }
  return true
}

const [command = "help", ...rest] = process.argv.slice(2)
const names = rest.filter((word) => !word.startsWith("--"))
const COMMANDS: Record<string, () => boolean | Promise<boolean>> = {
  todo: () => todo(names, rest.includes("--json")),
  check: () => checkAll(names),
  async links() {
    const { texts, isComplete } = ready(names)
    return (await openAll(texts, say)) && isComplete
  },
  async facts() {
    const { texts, isComplete } = ready(names)
    await examineAll(texts, say)
    return isComplete
  },
  async read() {
    if (names.length === 0) throw new Error("Which page? Give its address, in 'single quotation marks'.")
    await read(names[0]!, names.slice(1), say)
    return true
  },
  show: () => show(names),
}

try {
  const run = COMMANDS[command]
  if (!run) say(HELP)
  // Whatever was wrong has been said. The number is for a program that wants to know.
  process.exitCode = run && (await run()) ? 0 : 1
  if (!run && ["help", "--help", "-h"].includes(command)) process.exitCode = 0
} catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
}

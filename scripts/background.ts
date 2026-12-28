/**
 * The tools for whoever writes what there is to know about a statement. seed/background/README.md says how that is
 * done, and what the rules are. Without a command, this says what it can do:  node scripts/background.ts
 */
import { examineAll } from "./background/facts.ts"
import { openAll, tooMany } from "./background/links.ts"
import { read } from "./background/read.ts"
import { check, summed } from "./background/rules.ts"
import { fileOf, pick, readSeed, type Statement, type Untidy } from "./background/seed.ts"
import { shown } from "./background/show.ts"
import { listed, todo } from "./background/todo.ts"
import { prepare } from "./background/web.ts"
import { seen } from "./background/words.ts"

const HELP = `What there is to know about a statement. How to research and write it: seed/background/README.md

  node scripts/background.ts <command>

  todo [topic...] [--json]    Which statements have no background yet, by area and topic, and how many have one.
  check [id or topic...]      The rules that need no network. Says "ok" or what is wrong with each text, and
                              "(look)" for what only a person can judge. All texts, if you name none.
  links <id or topic...>      Opens every link, and compares it with what the text says about it. Needs the network.
  facts <id or topic...>      Is every number and every name of a sentence on the page that its mark names?
                              Needs the network. Prints the sentences that a person has to look at.
                              With --passages, every sentence, and where its pages have those numbers and names.
                              Both want to be told which texts. For all texts there are, say --all.
  read <address> [word...]    The passages of a page that have those words, or how the page begins.
  show <id or topic...>       The texts as plain words, to read them, and how long each of them is.

An id is that of a statement (oceans-1), of a topic (oceans) or of an area (climate), as in seed/questions.json.
Put an address in 'single quotation marks', because the shell trips over ? and (.
The commands that need the network ask a few sites at a time, and never one site twice at once. What comes back is
kept for a day in node_modules/.cache/background, so that no page is asked for again and again.
A program can go by the exit code: it is 1 if something has to be put right, and 0 if not.
"npm run background <command>" does the same, but npm keeps --json, --passages and --all for itself.`

/** Much of what is said comes from other people's pages, and goes to somebody's screen. */
const say = (line: string): void => console.log(seen(line))

function report(id: string, wrong: string[], look: string[]): void {
  say(wrong.length === 0 ? `${id}: ok` : `${id}: ${wrong.length} to put right`)
  for (const problem of wrong) say(`  - ${problem}`)
  for (const question of look) say(`  (look) ${question}`)
}

function listTodo(names: string[], asJson: boolean): boolean {
  const { statements } = readSeed()
  const missing = todo(statements, pick(statements, names))
  for (const line of asJson ? [JSON.stringify(missing, null, 2)] : listed(missing)) say(line)
  return true
}

/** Those that have a background. Whoever asks for one by its id is told if it has none. */
function written(names: string[]): { texts: Statement[]; other: string[]; untidy: Untidy[] } {
  const { statements, misplaced, untidy } = readSeed()
  const chosen = pick(statements, names)
  const none = chosen.filter(({ id, background }) => !background && names.includes(id))
  // What is wrong with the files, and what has no text at all. No text is to blame for either.
  const other = [...misplaced, ...none.map(({ id }) => `${id}: it has no background yet`)]
  for (const problem of other) say(problem)
  const texts = chosen.filter(({ background }) => background)
  const files = texts.map(({ topic }) => fileOf(topic))
  return { texts, other, untidy: untidy.filter(({ file }) => files.includes(file)) }
}

const TIDY =
  "the fields in the order of the example in the guide, and laid out as JSON.stringify(texts, null, 2) does it, " +
  "with every sign as itself and not as an escape like \\u2019, and a line break at the end"

function checkAll(names: string[]): boolean {
  const { texts, other, untidy } = written(names)
  const verdicts = texts.map(({ id, background }) => ({ id, ...check(background) }))
  for (const { id, wrong, look } of verdicts) report(id, wrong, look)
  for (const { file, where } of untidy) say(`(look) ${file} is not written like the other files, ${where}: ${TIDY}`)
  const bad = verdicts.filter(({ wrong }) => wrong.length > 0).length
  for (const line of summed(texts.length, bad, other)) say(line)
  return other.length + bad === 0
}

/**
 * The texts whose pages are to be asked for. That is only worth it once a text keeps the rules that need no
 * network. And nobody asks every site there is by leaving out a word: all of them have to be asked for by name.
 */
function ready(names: string[], isAll: boolean): { texts: Statement[]; isComplete: boolean } {
  if (names.length === 0 && !isAll) throw new Error(tooMany(command, readSeed().statements))
  const { texts, other } = written(names)
  const unfinished = texts.filter(({ background }) => check(background).wrong.length > 0)
  for (const { id } of unfinished) say(`${id}: put right what "check ${id}" says first`)
  return {
    texts: texts.filter((text) => !unfinished.includes(text)),
    isComplete: other.length + unfinished.length === 0,
  }
}

function show(names: string[]): boolean {
  if (names.length === 0) throw new Error("Which ones? Name a statement or a topic by its id.")
  for (const statement of pick(readSeed().statements, names)) for (const line of shown(statement)) say(line)
  return true
}

const [command = "help", ...rest] = process.argv.slice(2)
const names = rest.filter((word) => !word.startsWith("--"))
const COMMANDS: Record<string, () => boolean | Promise<boolean>> = {
  todo: () => listTodo(names, rest.includes("--json")),
  check: () => checkAll(names),
  async links() {
    const { texts, isComplete } = ready(names, rest.includes("--all"))
    await prepare()
    return (await openAll(texts, say)) && isComplete
  },
  async facts() {
    const { texts, isComplete } = ready(names, rest.includes("--all"))
    await prepare()
    await examineAll(texts, say, rest.includes("--passages"))
    return isComplete
  },
  async read() {
    if (names.length === 0) throw new Error("Which page? Give its address, in 'single quotation marks'.")
    await prepare()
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

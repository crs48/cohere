/**
 * The tools for whoever writes what there is to know about a statement. seed/background/README.md says how that is
 * done, and what the rules are. Without a command, this says what it can do:  node scripts/background.ts
 */
import { type Command, checked, chosen, isCommand, noSuch, typed } from "./background/commands.ts"
import { examineAll } from "./background/facts.ts"
import { openAll } from "./background/links.ts"
import { read } from "./background/read.ts"
import { pick, readSeed, type Statement } from "./background/seed.ts"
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
The commands that need the network ask a few sites at a time, each at most once a second unless a site sent them
there. Most answers are kept for a day in node_modules/.cache/background, so no page is asked for again and again.
A program can go by the exit code: it is 1 if something has to be put right, and 0 if not.
"npm run background <command>" does the same, but npm keeps --json, --passages and --all for itself.`

/** Much of what is said comes from other people's pages, and goes to somebody's screen. */
const say = (line: string): void => console.log(seen(line))

function listTodo(names: string[], asJson: boolean): boolean {
  const { statements } = readSeed()
  const missing = todo(statements, pick(statements, names))
  for (const line of asJson ? [JSON.stringify(missing, null, 2)] : listed(missing)) say(line)
  return true
}

function checkAll(names: string[]): boolean {
  const { lines, isFine } = checked(readSeed(), names)
  for (const line of lines) say(line)
  return isFine
}

/** The texts whose pages are to be asked for, after what there is to say about the others. */
function ready(command: Command, names: string[], options: string[]): { texts: Statement[]; isComplete: boolean } {
  const { said, ...found } = chosen(command, names, options, readSeed())
  for (const line of said) say(line)
  return found
}

function show(names: string[]): boolean {
  if (names.length === 0) throw new Error("Which ones? Name a statement or a topic by its id.")
  for (const statement of pick(readSeed().statements, names)) for (const line of shown(statement)) say(line)
  return true
}

const COMMANDS: Record<Command, (names: string[], options: string[]) => boolean | Promise<boolean>> = {
  todo: (names, options) => listTodo(names, options.includes("--json")),
  check: checkAll,
  async links(names, options) {
    const { texts, isComplete } = ready("links", names, options)
    await prepare()
    return (await openAll(texts, say)) && isComplete
  },
  async facts(names, options) {
    const { texts, isComplete } = ready("facts", names, options)
    await prepare()
    await examineAll(texts, say, options.includes("--passages"))
    return isComplete
  },
  async read(names) {
    if (names.length === 0) throw new Error("Which page? Give its address, in 'single quotation marks'.")
    await prepare()
    await read(names[0]!, names.slice(1), say)
    return true
  },
  show,
}

try {
  const { command, names, options } = typed(process.argv.slice(2))
  const run = isCommand(command) ? COMMANDS[command] : undefined
  const unknown = noSuch(command)
  if (!run) for (const line of [...unknown, HELP]) say(line)
  // Whatever was wrong has been said. The number is for a program that wants to know. To ask for the help is right.
  process.exitCode = (run ? await run(names, options) : unknown.length === 0) ? 0 : 1
} catch (error) {
  console.error((error as Error).message)
  process.exitCode = 1
}

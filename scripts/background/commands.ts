/**
 * What the commands make of the words that somebody typed, before they begin: which of them is meant, which texts it
 * goes through, and what `check` says of those. Nothing in here prints or asks a site, so that a test can reach it
 * without starting the program.
 */
import { tooMany } from "./links.ts"
import { check, summed } from "./rules.ts"
import { type Seed, type Statement, written } from "./seed.ts"

/** The commands, and the options that each of them knows. */
const OPTIONS = {
  todo: ["--json"],
  check: [],
  links: ["--all"],
  facts: ["--passages", "--all"],
  read: [],
  show: [],
}
export type Command = keyof typeof OPTIONS

/** Whether there is such a command. A word like “constructor” is none, whatever an object has under that name. */
export const isCommand = (word: string): word is Command => Object.hasOwn(OPTIONS, word)

const FOR_HELP = ["help", "--help", "-h"]

export interface Typed {
  /** The first word. Whether there is such a command is for whoever runs it to say. */
  command: string
  /** The ids of texts, or an address and the words to find on its page. */
  names: string[]
  options: string[]
}

/**
 * The words in their roles. It throws for an option that the command does not have. Left out without a word, a slip
 * of the hand would run the command without it, and a program that asked for JSON would get a list for people.
 */
export function typed(words: string[]): Typed {
  const [command = "help", ...rest] = words
  const options = rest.filter((word) => word.startsWith("--"))
  if (options.includes("--help")) return { command: "help", names: [], options: [] }
  // Of a command that there is not, the command is what to say, and not its options.
  const known: string[] = isCommand(command) ? OPTIONS[command] : options
  const unknown = options.find((option) => !known.includes(option))
  if (unknown)
    throw new Error(
      `There is no option "${unknown}" for "${command}". It has ${known.length > 0 ? known.join(" and ") : "none"}.`,
    )
  return { command, names: rest.filter((word) => !word.startsWith("--")), options }
}

/** What to say above the help to whoever typed a command that there is not. Nothing to whoever asked for the help. */
export function noSuch(command: string): string[] {
  if (FOR_HELP.includes(command)) return []
  const order = command.startsWith("-") ? " The command comes first, and its options after it." : ""
  return [`There is no command "${command}".${order}`, ""]
}

export interface Chosen {
  /** The texts whose pages are to be asked for. */
  texts: Statement[]
  /** What there is to say before the first page is asked for: what has no text, and what is not ready for it. */
  said: string[]
  /** Whether all that was named is among the texts. */
  isComplete: boolean
}

/**
 * The texts that `links` or `facts` goes through. That is only worth it once a text keeps the rules that need no
 * network. And nobody asks every site there is by leaving out a word: all of them have to be asked for by name, so
 * it throws if there is neither a name nor --all.
 */
export function chosen(command: string, names: string[], options: string[], seed: Seed): Chosen {
  if (names.length === 0 && !options.includes("--all")) throw new Error(tooMany(command, seed.statements, options))
  const { texts, other } = written(seed, names)
  const unfinished = texts.filter(({ background }) => check(background).wrong.length > 0)
  return {
    texts: texts.filter((text) => !unfinished.includes(text)),
    said: [...other, ...unfinished.map(({ id }) => `${id}: put right what "check ${id}" says first`)],
    isComplete: other.length + unfinished.length === 0,
  }
}

const TIDY =
  "the fields in the order of the example in the guide, and laid out as JSON.stringify(texts, null, 2) does it, " +
  "with every sign as itself and not as an escape like \\u2019, and a line break at the end"

/**
 * All that `check` says of the texts that are named, and whether nothing has to be put right. A file that is only
 * written differently, or a "(look)" line, is nothing to put right. A text that was named and is not there is.
 */
export function checked(seed: Seed, names: string[]): { lines: string[]; isFine: boolean } {
  const { texts, other, untidy } = written(seed, names)
  const verdicts = texts.map(({ id, background }) => ({ id, ...check(background) }))
  const bad = verdicts.filter(({ wrong }) => wrong.length > 0).length
  const each = verdicts.flatMap(({ id, wrong, look }) => [
    wrong.length === 0 ? `${id}: ok` : `${id}: ${wrong.length} to put right`,
    ...wrong.map((problem) => `  - ${problem}`),
    ...look.map((question) => `  (look) ${question}`),
  ])
  const layout = untidy.map(
    ({ file, where }) => `(look) ${file} is not written like the other files, ${where}: ${TIDY}`,
  )
  return {
    lines: [...other, ...each, ...layout, ...summed(texts.length, bad, other)],
    isFine: other.length + bad === 0,
  }
}

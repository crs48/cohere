/** What is in seed/: the statements, and the background that some of them have. */
import { readdirSync, readFileSync } from "node:fs"
import { join } from "node:path"
import type { Background } from "../../shared/background.ts"

export const ROOT = join(import.meta.dirname, "..", "..")

export interface Topic {
  id: string
  name: string
  description: string
  questions: { id: string; body: string }[]
}

export interface Area {
  id: string
  name: string
  topics: Topic[]
}

/** What the rest of the code calls a question. */
export interface Statement {
  id: string
  body: string
  topic: Topic
  area: Area
  /** None until somebody has written it. It is whatever the file says, and only the rules tell whether that is one. */
  background?: Background
}

export interface Seed {
  statements: Statement[]
  /** What is wrong with the files themselves, and not with a text in them. */
  misplaced: string[]
  /** The files that are not written like the others. That harms nobody, so it is only something to look at. */
  untidy: Untidy[]
}

export interface Untidy {
  file: string
  /** Where it begins to be written differently, for whoever looks for what it is: "from line 4 on". */
  where: string
}

/** The file that the backgrounds of a topic are in. It goes by the topic, which is not always how an id begins. */
export const fileOf = (topic: Topic): string => `seed/background/${topic.id}.json`

export interface Written {
  /** Those of the named statements that have a background. */
  texts: Statement[]
  /** What is wrong with the files, and what was named and has no text at all. No text is to blame for either. */
  other: string[]
  /** Of the files that are not written like the others, those that these texts are in. */
  untidy: Untidy[]
}

/** What there is of the statements that somebody names. Whoever asks for one by its id is told if it has none. */
export function written({ statements, misplaced, untidy }: Seed, names: string[]): Written {
  const chosen = pick(statements, names)
  const none = chosen.filter(({ id, background }) => !background && names.includes(id))
  const texts = chosen.filter(({ background }) => background)
  const files = texts.map(({ topic }) => fileOf(topic))
  return {
    texts,
    other: [...misplaced, ...none.map(({ id }) => `${id}: it has no background yet`)],
    untidy: untidy.filter(({ file }) => files.includes(file)),
  }
}

export function readSeed(root: string = ROOT): Seed {
  const areas = readJson(root, "seed/questions.json") as Area[]
  const written = new Map<string, Record<string, Background>>()
  const untidy: Untidy[] = []
  for (const name of readdirSync(join(root, "seed", "background")).sort()) {
    if (!name.endsWith(".json")) continue
    const file = `seed/background/${name}`
    const texts = readJson(root, file)
    written.set(name.slice(0, -5), texts)
    const [is, tidy] = [readFileSync(join(root, file), "utf8"), asWritten(texts)]
    if (is !== tidy) untidy.push({ file, where: firstOther(is, tidy) })
  }
  const misplaced: string[] = []
  const statements = areas.flatMap((area) =>
    area.topics.flatMap((topic) => {
      const texts = written.get(topic.id) ?? {}
      written.delete(topic.id)
      misplaced.push(...outOfPlace(topic, Object.keys(texts)))
      return topic.questions.map(({ id, body }) => ({ id, body, topic, area, background: texts[id] }))
    }),
  )
  for (const name of written.keys()) misplaced.push(`seed/background/${name}.json is not called like a topic`)
  return { statements, misplaced, untidy }
}

function readJson(root: string, file: string) {
  try {
    return JSON.parse(readFileSync(join(root, file), "utf8"))
  } catch (error) {
    throw new Error(`${file} cannot be read: ${(error as Error).message}`)
  }
}

/** The fields of a background and of a link, in the order of the example in the guide. */
const ORDER = ["about", "origin", "agree", "disagree", "facts", "links", "kind", "title", "url", "from", "date"]
const place = (field: string): number => (ORDER.includes(field) ? ORDER.indexOf(field) : ORDER.length)

/**
 * A file as all of them were written so far: the fields in that order, two spaces for each step, and a line break
 * at the end. If everybody keeps to it, a change to one text shows as a change to that text alone.
 */
function asWritten(texts: unknown): string {
  const inOrder = (_: string, value: unknown) =>
    typeof value === "object" && value && !Array.isArray(value)
      ? Object.fromEntries(Object.entries(value).sort(([one], [other]) => place(one) - place(other)))
      : value
  return `${JSON.stringify(texts, inOrder, 2)}\n`
}

/** Where a file begins to differ from how it should be written. What differs may be as small as one sign. */
function firstOther(is: string, tidy: string): string {
  const [mine, theirs] = [is.split("\n"), tidy.split("\n")]
  const line = mine.findIndex((each, at) => each !== theirs[at])
  // A line break too few or too many is no line that anybody could point at.
  const isAtEnd = line < 0 || (line === mine.length - 1 && mine[line] === "")
  return isAtEnd ? "at its end" : `from line ${line + 1} on`
}

/** Every text is under the topic of its statement, and in the order of the statements, so that it is easy to find. */
function outOfPlace(topic: Topic, written: string[]): string[] {
  const ids = topic.questions.map(({ id }) => id)
  const strangers = written.filter((id) => !ids.includes(id))
  const known = written.filter((id) => ids.includes(id))
  const isInOrder = known.join() === ids.filter((id) => known.includes(id)).join()
  return [
    ...strangers.map((id) => `${fileOf(topic)}: ${id} is no statement of the topic ${topic.id} in seed/questions.json`),
    ...(isInOrder ? [] : [`${fileOf(topic)}: keep the statements in the order of seed/questions.json`]),
  ]
}

/** The statements that somebody names: one by its id, or all of a topic or an area. All of them if nobody names any. */
export function pick(statements: Statement[], names: string[]): Statement[] {
  if (names.length === 0) return statements
  const picked = new Set<Statement>()
  for (const name of names) {
    const found = statements.filter(({ id, topic, area }) => [id, topic.id, area.id].includes(name))
    if (found.length === 0) throw new Error(`There is no statement, topic or area with the id "${name}". See: todo`)
    for (const statement of found) picked.add(statement)
  }
  return [...picked]
}

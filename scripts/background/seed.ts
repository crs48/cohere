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
}

/** The file that the backgrounds of a topic are in. It goes by the topic, which is not always how an id begins. */
export const fileOf = (topic: Topic): string => `seed/background/${topic.id}.json`

export function readSeed(root: string = ROOT): Seed {
  const areas = readJson(root, "seed/questions.json") as Area[]
  const written = new Map<string, Record<string, Background>>()
  for (const file of readdirSync(join(root, "seed", "background")).sort())
    if (file.endsWith(".json")) written.set(file.slice(0, -5), readJson(root, `seed/background/${file}`))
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
  return { statements, misplaced }
}

function readJson(root: string, file: string) {
  try {
    return JSON.parse(readFileSync(join(root, file), "utf8"))
  } catch (error) {
    throw new Error(`${file} cannot be read: ${(error as Error).message}`)
  }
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

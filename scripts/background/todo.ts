/** Which statements have no background yet, for whoever looks for one to write. Nothing in here reads or writes. */
import { fileOf, type Statement } from "./seed.ts"
import { counted } from "./words.ts"

export interface Todo {
  /** How many were asked about, how many of those have a background, and how many have none. */
  statements: number
  written: number
  missing: number
  /** The topics that have something to write, in the order of seed/questions.json. */
  topics: {
    area: string
    id: string
    name: string
    description: string
    file: string
    /** How many statements the topic has, and how many of them have no background, asked about or not. */
    statements: number
    unwritten: number
    /** Those that were asked about and have none. */
    missing: { id: string; body: string }[]
  }[]
}

/** What is missing among `chosen`. `all` are the statements of the whole site: a topic is counted as a whole. */
export function todo(all: Statement[], chosen: Statement[]): Todo {
  const missing = chosen.filter(({ background }) => !background)
  const topics = [...new Set(missing.map(({ topic }) => topic))].map((topic) => {
    const { area } = missing.find((statement) => statement.topic === topic)!
    const { id, name, description } = topic
    return {
      area: area.name,
      id,
      name,
      description,
      file: fileOf(topic),
      statements: topic.questions.length,
      unwritten: all.filter((statement) => statement.topic === topic && !statement.background).length,
      missing: missing.filter((statement) => statement.topic === topic).map(({ id, body }) => ({ id, body })),
    }
  })
  return { statements: chosen.length, written: chosen.length - missing.length, missing: missing.length, topics }
}

/** The same for a person to read: by area and topic, and how many there are at the end. */
export function listed({ statements, written, missing, topics }: Todo): string[] {
  const lines = topics.flatMap((topic, at) => [
    ...(topic.area === topics[at - 1]?.area ? [] : [`\n${topic.area}`]),
    `\n  ${topic.id}: ${topic.name}. ${topic.unwritten} of ${topic.statements} to write, into ${topic.file}`,
    `  (${topic.description})`,
    ...topic.missing.map(({ id, body }) => `    ${id}  ${body}`),
  ])
  const [have, doNot] = [statements === 1 ? "has" : "have", missing === 1 ? "does" : "do"]
  const sum = `${written} of ${counted(statements, "statement")} ${have} a background, and ${missing} ${doNot} not.`
  return [...lines, `\n${sum}`]
}

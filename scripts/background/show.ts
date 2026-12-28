/** A background as plain words, for whoever reads it once more. Nothing in here reads or writes anything. */
import type { Source } from "../../shared/background.ts"
import { FEWEST_LINKS, LENGTHS, MOST_LINKS } from "./rules.ts"
import type { Statement } from "./seed.ts"
import { bare, counted } from "./words.ts"

/** How long a text is without its marks, and how long it should be. Whoever shortens one wants to know how far. */
function text(name: keyof typeof LENGTHS, said: unknown): string {
  const [least, most] = LENGTHS[name]
  const length = typeof said === "string" ? counted(bare(said).length, "character") : ""
  const room = length ? `${length}, should have ${least} to ${most}` : "missing"
  return `${name.toUpperCase()} (${room}): ${typeof said === "string" ? said : ""}`.trimEnd()
}

/** It is whatever somebody wrote into a file, so a link may be anything. */
function link(source: unknown, at: number): string {
  if (typeof source !== "object" || !source) return `  [${at + 1}] ${JSON.stringify(source)}`
  const { kind, title, from, date, url } = source as Partial<Source>
  return `  [${at + 1}] ${kind} | ${title} | ${from} | ${date ?? ""} | ${url}`
}

export function shown({ id, body, background }: Statement): string[] {
  if (!background) return [`## ${id}: ${body}`, "It has no background yet.", ""]
  const links: unknown[] = Array.isArray(background.links) ? background.links : []
  return [
    `## ${id}: ${body}`,
    ...(Object.keys(LENGTHS) as (keyof typeof LENGTHS)[]).map((name) => text(name, background[name])),
    `LINKS (${links.length}, should have ${FEWEST_LINKS} to ${MOST_LINKS}):`,
    ...links.map(link),
    "",
  ]
}

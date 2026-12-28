import { readdir, readFile } from "node:fs/promises"
import { join } from "node:path"
import { setTimeout as sleep } from "node:timers/promises"
import { ASKED } from "../shared/ask.ts"
import type { Background } from "../shared/background.ts"
import type { Sql } from "./db.ts"

const LOCK = 7_264_015 // any fixed number: it keeps two starting servers from migrating at once
/**
 * With 300 requests a second, the files that are here needed a second try in one start of three. One that changes
 * four tables, one after the other, can need 16. If it takes all of them first, it hardly ever needs a second one:
 * `lock table topics, questions, users, question_stats, votes in access exclusive mode;`
 */
const MOST_TRIES = 20

interface SeedArea {
  id: string
  name: string
  description: string
  topics: {
    id: string
    name: string
    description: string
    questions: { id: string; body: string; spicy?: boolean }[]
  }[]
}

/** Bring the database up to date. Safe to run on every start, from several servers at once. */
export async function migrate(sql: Sql, root: string): Promise<{ applied: string[] }> {
  const connection = await sql.reserve()
  try {
    // Waiting for another server to finish its migration may take longer than an ordinary query is allowed.
    await connection`set statement_timeout = 0`
    await connection`select pg_advisory_lock(${LOCK})`
    await connection`create table if not exists schema_migrations (
      name text primary key, applied_at timestamptz not null default now())`
    const done = new Set((await connection<{ name: string }[]>`select name from schema_migrations`).map((r) => r.name))

    const applied: string[] = []
    const directory = join(root, "migrations")
    const files = (await readdir(directory)).filter((f) => f.endsWith(".sql")).sort()
    for (const file of files) {
      if (done.has(file)) continue
      const text = await readFile(join(directory, file), "utf8")
      for (let attempt = 1; ; attempt++) {
        await connection`begin`
        try {
          await connection.unsafe(text)
          await connection`insert into schema_migrations (name) values (${file})`
          await connection`commit`
          break
        } catch (error) {
          await connection`rollback`
          // The server from before is still answering people. If one of them and this wait for each other, Postgres
          // stops one of the two. Nothing has happened yet, so let the others finish, and begin again.
          if (!isDeadlock(error) || attempt >= MOST_TRIES)
            throw new Error(`Migration ${file} failed: ${(error as Error).message}`, { cause: error })
          console.log(`Migration ${file} was in the way of a request, and begins again.`)
          await sleep(200 + Math.random() * 300)
        }
      }
      applied.push(file)
    }
    // Rows that were copied here from another Postgres carry the numbers of its transactions. If
    // this one has not come that far yet, every browser would be sent them again and again.
    const stamped = await connection<{ name: string }[]>`
      select table_name as name from information_schema.columns
      where table_schema = 'public' and column_name = 'changed_xid' order by 1`
    for (const { name } of stamped) {
      await connection`
        update ${connection(name)} set changed_xid = pg_current_xact_id() where changed_xid > pg_current_xact_id()`
    }
    return { applied }
  } finally {
    await connection`select pg_advisory_unlock(${LOCK})`.catch(() => {})
    await connection`reset statement_timeout`.catch(() => {})
    connection.release()
  }
}

const isDeadlock = (error: unknown) => (error as { code?: string }).code === "40P01"

/**
 * Load the starter questions from seed/questions.json, and what there is to know about them from seed/background.
 *
 * Edit that file and deploy to add a question or fix its wording: ids tie each question to
 * its votes, so they survive a rewrite. Unchanged rows are left alone, and whatever you have
 * hidden or deleted in the database stays that way.
 */
export async function seed(sql: Sql, root: string): Promise<void> {
  const areas = JSON.parse(await readFile(join(root, "seed", "questions.json"), "utf8")) as SeedArea[]
  const allTopics = areas.flatMap((area, i) => [
    { id: area.id, parent_id: null as string | null, name: area.name, description: area.description, position: i },
    ...area.topics.map((topic, j) => ({
      id: topic.id,
      parent_id: area.id,
      name: topic.name,
      description: topic.description,
      position: j,
    })),
  ])
  const allQuestions = areas.flatMap((a) => a.topics.flatMap((t) => t.questions.map((q) => ({ ...q, topic_id: t.id }))))
  const backgrounds = await readBackgrounds(root)

  await sql.begin(async (tx) => {
    await tx`select pg_advisory_xact_lock(${LOCK})`
    const removed = await tx<{ kind: string; id: string }[]>`select kind, id from removed`
    const gone = new Set(removed.map(({ kind, id }) => `${kind} ${id}`))
    const topics = allTopics.filter((t) => !gone.has(`topic ${t.id}`) && !gone.has(`topic ${t.parent_id}`))
    const here = new Set(topics.map((topic) => topic.id))
    const questions = allQuestions.filter((q) => !gone.has(`question ${q.id}`) && here.has(q.topic_id))
    await tx`
      insert into topics (id, parent_id, name, description, position)
      select id, parent_id, name, description, position
      from jsonb_to_recordset(${JSON.stringify(topics)}::text::jsonb)
        as t (id text, parent_id text, name text, description text, position int)
      on conflict (id) do update
        set parent_id = excluded.parent_id, name = excluded.name,
            description = excluded.description, position = excluded.position
        where (topics.parent_id, topics.name, topics.description, topics.position)
          is distinct from (excluded.parent_id, excluded.name, excluded.description, excluded.position)`
    await tx`
      with starters as (
        select q.id, q.topic_id, q.body, coalesce(q.spicy, false) as spicy, other.id as existing
        from jsonb_to_recordset(${JSON.stringify(questions)}::text::jsonb)
          as q (id text, topic_id text, body text, spicy boolean)
        left join questions other
          on other.fingerprint = fingerprint(q.body) and other.id <> q.id and other.status = 'live'
      ), marked as (
        -- If somebody asked it first, keep their words, topic and votes. Only the pepper follows the starter.
        update questions v set spicy = s.spicy from starters s
        where v.id = s.existing and starts_with(v.id, ${ASKED}) and v.spicy is distinct from s.spicy
      )
      insert into questions (id, topic_id, body, spicy)
      select id, topic_id, body, spicy from starters where existing is null
      on conflict (id) do update
        set topic_id = excluded.topic_id, body = excluded.body, spicy = excluded.spicy
        where (questions.topic_id, questions.body, questions.spicy)
          is distinct from (excluded.topic_id, excluded.body, excluded.spicy)`
    await tx`
      insert into backgrounds (question_id, body)
      select b.id, b.body from jsonb_to_recordset(${JSON.stringify(backgrounds)}::text::jsonb) as b (id text, body jsonb)
      join questions q on q.id = b.id
      on conflict (question_id) do update set body = excluded.body
        where backgrounds.body is distinct from excluded.body`
    // Whatever you have written about somebody's question in the database stays.
    await tx`
      update backgrounds set body = null
      where body is not null and question_id = any(${allQuestions.map((q) => q.id)}::text[])
        and question_id <> all(${backgrounds.map((b) => b.id)}::text[])`
  })
}

/** One file for each topic, with the ids of its questions. */
async function readBackgrounds(root: string): Promise<{ id: string; body: Background }[]> {
  const directory = join(root, "seed", "background")
  const files = await readdir(directory).catch((error) => {
    if (error.code === "ENOENT") return []
    throw error
  })
  const texts = await Promise.all(
    files.filter((f) => f.endsWith(".json")).map((file) => readFile(join(directory, file), "utf8")),
  )
  return texts.flatMap((text) =>
    Object.entries(JSON.parse(text) as Record<string, Background>).map(([id, body]) => ({ id, body })),
  )
}

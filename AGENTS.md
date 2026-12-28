# For agents who work in this repository

Cohere is a website where people say whether they agree with a statement, pass on it or disagree: https://cohere.fyi. The [README](README.md) says how it works and how to run it. This is what an agent has to know on top of that.

## What is live

`main` is the live site. Whatever is merged there is deployed as soon as GitHub's tests have passed, and everybody sees it. So:

- Work on a branch and open a pull request. The owner merges, and nobody else.
- Never sign in, answer, ask, post or change anything on the live site or on Bluesky. The tests and `npm run demo` have a made-up Bluesky of their own, in `tests/bluesky.ts`.
- The repository is public. No secrets go into it, and no private details of anybody.

## Set it up and check your work

You need Node 22.18 or newer. Run `npm install` once. Then, before a pull request:

| Command                           | What it does                                                  | What it needs                                  |
| --------------------------------- | ------------------------------------------------------------- | ---------------------------------------------- |
| `npm run lint`                    | Style and common mistakes. `npm run format` fixes what it can |                                                |
| `npm run typecheck`               | Types                                                         |                                                |
| `npm test`                        | Every test of the server, the sync engine and the seed data   | The database: `docker compose up -d --wait db` |
| `node --test tests/rules.test.ts` | Only the rules for the statements and their backgrounds       |                                                |
| `npm run build` and `npm run e2e` | The site in real browsers, for anything that people see       | Once: `npx playwright install chromium webkit` |

GitHub runs all of them on every pull request.

## How the code is written

- Small files, each about one thing. Comments are whole sentences in plain English, and say why and not what.
- The server is TypeScript that Node runs as it is. There is no build step for it, so no JSX and no enums there.
- No semicolons, double quotes, lines of up to 120 characters. `npm run format` does that for you.
- A test is named with a sentence that says what holds, like “a text has to fit on the card”.
- The words on the site are plain and short. Look at how the pages next to yours say things.

## Where things are

- `server/` is the server, `src/` the website, `shared/` what both of them use, and `migrations/` the database, in order.
- `seed/questions.json` has the statements, and `seed/background/` what there is to know about each of them.
- `tests/` are tests against a real Postgres, and `e2e/` tries the same site in browsers.
- `scripts/` are tools for the people and agents who look after it.

## The background of a statement

Many statements have no background yet: what it is about, where the idea comes from, the best reasons on both sides, what is known, and where to read more. [seed/background/README.md](seed/background/README.md) says how one is researched, written and checked, and `npm run background todo` says which ones are missing.

import { once } from "node:events"
import { createServer } from "node:http"
import { type AddressInfo, connect } from "node:net"
import { type Browser, type BrowserContext, expect, type Locator, type Page } from "@playwright/test"
import postgres from "postgres"
import { HOME_HEADER } from "../shared/protocol.ts"
import type { Somebody } from "../tests/bluesky.ts"
import { handleOf, newDid } from "../tests/helpers.ts"
import {
  test as base,
  button,
  choose,
  idsOf,
  installed,
  look,
  newDatabase,
  press,
  pull,
  question,
  rows,
  startServer,
  stopUnfinished,
} from "./helpers.ts"

interface Moving {
  /** The address that the site has at first. After the move it still leads there, as another of its names. */
  old: string
  /** The address that the site moves to. */
  own: string
  /** The site moves: its server stops, and starts again with the new address and the old one as another name. */
  move: () => Promise<void>
  /** What the server keeps. */
  sql: postgres.Sql
}

/** Whether this computer answers under that name. In a container it may have no IPv6 at all. */
const answersAt = (host: string, port: number): Promise<boolean> =>
  new Promise((done) => {
    const socket = connect({ host, port, timeout: 2_000 })
    const say = (answers: boolean) => () => {
      socket.destroy()
      done(answers)
    }
    socket.once("connect", say(true)).once("error", say(false)).once("timeout", say(false))
  })

let isSaid = false
/**
 * Leaves a story out that cannot be tried on this computer. On GitHub a story that was left out looks like one that
 * passed, and what the tests print is all that is kept of a run without failures. So there it is said once to
 * whoever looks at the run, in the way that GitHub shows as a warning.
 */
function leaveOut(why: string): void {
  if (process.env.CI && !isSaid) console.log(`::warning title=The move was not tried in a browser::${why}`)
  isSaid = true
  test.skip(true, why)
}

const test = base.extend<{ moving: Moving; ann: Somebody }>({
  /**
   * A site for each test, because it moves in the middle of one, and a page has to be open before that: afterwards
   * the old address sends every browser on that it does not know. A server on one's own computer can only move to
   * 127.0.0.1, where Bluesky sends people back to. So it starts out as [::1], which is the same computer and the
   * same port, but another site to a browser.
   */
  moving: async ({ bluesky }, use) => {
    const database = await newDatabase()
    const sql = postgres(database.url, { max: 2 })
    let server: Awaited<ReturnType<typeof startServer>> | undefined
    try {
      const settings = { DATABASE_URL: database.url, BLUESKY_API: bluesky.url }
      server = await startServer(settings)
      const { port } = server
      const [own, old] = [`http://127.0.0.1:${port}`, `http://[::1]:${port}`]
      if (!(await answersAt("::1", Number(port)))) leaveOut(`this computer does not answer at ${old}, the old address`)
      const move = async () => {
        await server?.stop()
        server = await startServer({ ...settings, PORT: port, PUBLIC_URL: own, OTHER_URLS: old })
      }
      await use({ old, own, move, sql })
    } finally {
      // The time of a test can run out while the server comes back, and then nothing here has its name yet.
      await stopUnfinished()
      await server?.stop()
      await sql.end()
      await database.drop()
    }
  },
  baseURL: ({ moving }, use) => use(moving.old),
  /** Has an account at Bluesky, and none here. */
  ann: async ({ bluesky }, use) => {
    const did = newDid()
    const ann = { did, handle: handleOf(did) }
    bluesky.people.push(ann)
    await use(ann)
  },
})

test.use({ visitor: true })
// A page waits for ten seconds, the server starts twice, and somebody goes to Bluesky and back.
test.describe.configure({ timeout: 120_000 })

const MOVED = "Cohere has moved to this address, and everything you said is here. Sign in once more to go on."

/** What the site has to say, at the bottom of the screen. */
const message = (page: Page, text: string): Locator => page.getByRole("status").filter({ hasText: text })

/**
 * Somebody has a page open before the site moves, and their browser has its copy of the app, as it has moments after
 * a first visit. The server must not stop in the middle of handing that out: the browser would call it an error.
 *
 * The page that somebody comes back to from Bluesky is then out of that copy. One that the server sends has the
 * questions with it, and saves them a moment later. If what they said has arrived by then, the browser's copy takes
 * it for something that is still to be sent, and the page stays where it is until it is opened again.
 */
async function open(page: Page, path: string): Promise<void> {
  await page.goto(path)
  await installed(page)
}

/**
 * Under somebody's eyes a page only leaves in its first ten seconds. On a slow computer those can be over before the
 * server has everything, and then they look at something else, as everybody does sooner or later.
 */
const lookAway = (page: Page, { old }: Moving): Promise<void> =>
  page.evaluate((old) => {
    if (location.origin !== old || document.hidden || performance.now() < 10_000) return
    Object.defineProperty(document, "hidden", { value: true, configurable: true })
    document.dispatchEvent(new Event("visibilitychange"))
  }, old)

/** They look at the page again. */
const lookBack = (page: Page): Promise<void> =>
  page.evaluate(() => {
    Reflect.deleteProperty(document, "hidden")
    document.dispatchEvent(new Event("visibilitychange"))
  })

/** The page goes to the site's own address by itself. */
async function movedOn(page: Page, moving: Moving, to: string): Promise<void> {
  await expect(async () => {
    await lookAway(page, moving)
    expect(page.url()).toBe(to)
  }).toPass({ timeout: 30_000 })
}

test("a page that is open under the old address goes to the same one at the site’s own, and says nothing", async ({
  page,
  moving,
}) => {
  const path = "/q/privacy-4"
  await open(page, path)
  const title = page.getByRole("heading", { level: 1 })
  const words = await title.innerText()
  // Every answer of the server says where the site lives now, and the page asks again once the server is back.
  const hears = page.waitForResponse((answer) => HOME_HEADER.toLowerCase() in answer.headers())
  await Promise.all([hears, moving.move()])

  await movedOn(page, moving, moving.own + path)
  await expect(title).toHaveText(words)
  // Nobody was signed in, so there is nothing to sign in for once more.
  await expect(message(page, MOVED)).toBeHidden()
})

/**
 * Whether a page of this browser can read at such an address what a server has put into its cookies. The WebKit of
 * these tests on a Mac sends them from [::1] and shows the page none of them.
 */
async function readsCookies(browser: Browser, host: string): Promise<boolean> {
  const headers = { "Content-Type": "text/html", "Set-Cookie": "who=somebody; Path=/; SameSite=Lax" }
  const server = createServer((_, answer) => answer.writeHead(200, headers).end()).listen(0)
  await once(server, "listening")
  const page = await browser.newPage()
  try {
    await page.goto(`http://${host}:${(server.address() as AddressInfo).port}`)
    return (await page.evaluate(() => document.cookie)) === "who=somebody"
  } finally {
    await page.close()
    server.close()
  }
}

const LIST = "/t/privacy?show=all"
const FORM = "/ask?topic=social-media-rules"
const WORDS = "Every town should have a public bath."

/**
 * The server takes its time with what a page sends to this path: none of it goes out before the story says `goOn`.
 * That keeps a page in a state that lasts a moment otherwise, for as long as a story looks at it, on a fast computer
 * and on a slow one. Playwright's own way of holding a request does not see what an iPhone sends through the copy of
 * the app.
 */
async function hold(context: BrowserContext, path: string): Promise<void> {
  await context.addInitScript((path) => {
    const { fetch } = window
    let goOn = () => {}
    const letGo = new Promise<void>((done) => {
      goOn = done
    })
    const slowly = async (to: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      if (String(to) !== path) return fetch(to, init)
      Object.assign(window, { isHeld: true })
      await letGo
      // The page may have run out of patience by now, which is not what the story is about. It is sent all the same.
      return fetch(to, { ...init, signal: undefined })
    }
    Object.assign(window, { fetch: slowly, goOn })
  }, path)
}
/** Waits until the page has something for that path, and waits for the server. */
const held = (page: Page) => page.waitForFunction(() => "isHeld" in window)
/** The same for what a page only sends once it may go, which can take until nobody looks at it. */
async function heldOnceItMayGo(page: Page, moving: Moving): Promise<void> {
  await expect(async () => {
    await lookAway(page, moving)
    expect(await page.evaluate(() => "isHeld" in window)).toBe(true)
  }).toPass({ timeout: 30_000 })
}
const goOn = (page: Page): Promise<void> => page.evaluate(() => (window as unknown as { goOn: () => void }).goOn())

/** What somebody has answered, as the server has it. */
const answersOf = ({ sql }: Moving, { did }: Somebody) =>
  sql`select question_id, choice from votes join users on users.id = user_id where did = ${did} order by 1`.values()
/** What somebody has asked, and what has become of it. */
const askedBy = ({ sql }: Moving, { did }: Somebody) =>
  sql`select body, status from questions join users on users.id = author_id where did = ${did}`.values()
/** The browsers that the server knows as theirs. */
const sessionsOf = ({ sql }: Moving, { did }: Somebody) =>
  sql`select from sessions join users on users.id = user_id where did = ${did}`

test.describe("whoever signs in under the old address", () => {
  test.beforeEach(async ({ browser, context, moving, ann }) => {
    // A cookie is how a page learns who is signed in. Without it nobody is, whatever Bluesky has said.
    if (await readsCookies(browser, new URL(moving.old).hostname)) return
    // Where a page cannot read it, the story reads it out to the page. The browser still keeps the cookies and sends
    // them, so signing in and out is the real thing. The page that somebody comes back to has their number in its
    // address, and the cookie is who they are at Bluesky and that number.
    await context.addInitScript(
      ({ old, did }) => {
        const number = new URLSearchParams(location.search).get("signin") ?? ""
        if (location.origin !== old || !/^\d+$/.test(number)) return
        const cookie = `cohere_who=${encodeURIComponent(`${did}#${number}`)}`
        Object.defineProperty(document, "cookie", { configurable: true, get: () => cookie })
      },
      { old: moving.old, did: ann.did },
    )
  })

  /** What comes up when something takes an account. */
  const sheet = (page: Page): Locator => page.getByRole("dialog", { name: /^Sign in to / })
  /** The button that every page has for visitors, and only for them. */
  const entrance = (page: Page): Locator => page.getByRole("button", { name: "Sign in", exact: true })

  /** Goes from the sheet to Bluesky with a handle that they type in, and says yes there. */
  async function signIn(page: Page, handle: string): Promise<void> {
    await expect(sheet(page)).toBeVisible()
    await look(page)
    await press(sheet(page).getByRole("button", { name: "Type your handle" }))
    await sheet(page).getByLabel("Your Bluesky handle").fill(handle)
    await page.keyboard.press("Enter")
    await page.getByRole("button", { name: `Authorize as ${handle}` }).click()
  }

  /**
   * Somebody reads a list under the old address, the site moves, and then they agree with a question there and sign
   * in for it. Says which question it was.
   */
  async function agreeThere(page: Page, moving: Moving, { handle }: Somebody): Promise<string> {
    await open(page, LIST)
    // One further down, because the first one is in view in any case.
    const id = (await idsOf(rows(page)))[5]!
    // Whoever has been reading for more than ten seconds keeps their page while they look at it.
    await page.waitForFunction(() => performance.now() >= 10_000)
    await moving.move()
    await choose(question(page, id), "Agree")
    await signIn(page, handle)
    return id
  }

  test("an answer that waits for them to sign in keeps the page there, also while they look elsewhere", async ({
    page,
    moving,
    ann,
  }) => {
    await open(page, LIST)
    const id = (await idsOf(rows(page)))[5]!
    await page.waitForFunction(() => performance.now() >= 10_000)
    const hears = page.waitForResponse((answer) => HOME_HEADER.toLowerCase() in answer.headers())
    await Promise.all([hears, moving.move()])
    await choose(question(page, id), "Agree")
    await expect(sheet(page)).toBeVisible()

    // They look for their handle somewhere else. What they tapped is in this page's memory and nowhere else, so the
    // page stays. One that may go looks once a second whether it still may.
    await lookAway(page, moving)
    await page.waitForTimeout(2_500)
    expect(new URL(page.url()).origin).toBe(moving.old)
    await lookBack(page)

    await signIn(page, ann.handle)
    await expect.poll(() => answersOf(moving, ann), { timeout: 20_000 }).toEqual([[id, 1]])
  })

  /** The page at the site's own address says what has happened, and what to do about it. */
  async function expectTold(page: Page): Promise<void> {
    await expect(message(page, MOVED)).toBeVisible()
    await expect(message(page, MOVED).getByRole("button", { name: "Sign in" })).toBeVisible()
  }

  /**
   * Under the old address nobody is signed in any more: the server knows no browser of theirs, and sends this one on.
   */
  async function expectSignedOut(page: Page, moving: Moving, somebody: Somebody): Promise<void> {
    expect(await sessionsOf(moving, somebody)).toHaveLength(0)
    const answer = await page.request.get(`${moving.old}/t/privacy`, { maxRedirects: 0 })
    expect([answer.status(), answer.headers().location]).toEqual([308, `${moving.own}/t/privacy`])
  }

  test("an answer that they tapped there before is theirs, and only then the page moves on", async ({
    page,
    moving,
    ann,
  }) => {
    const id = await agreeThere(page, moving, ann)
    // It lands a moment after they are back. The page has to wait for that, because it signs out before it goes.
    await expect.poll(() => answersOf(moving, ann), { timeout: 20_000 }).toEqual([[id, 1]])

    await movedOn(page, moving, moving.own + LIST)
    await expectTold(page)
    await expectSignedOut(page, moving, ann)
  })

  test("a question that they wrote there is sent in, and they come to the front page, not to one that is gone", async ({
    page,
    moving,
    ann,
  }) => {
    await open(page, FORM)
    await page.getByLabel("Your question").fill(WORDS)
    // What is half written would stay behind, so this page stays with it, however new it is.
    await moving.move()

    await press(page.getByRole("button", { name: "Send it in" }))
    await signIn(page, ann.handle)
    await expect.poll(() => askedBy(moving, ann), { timeout: 20_000 }).toEqual([[WORDS, "review"]])

    // The page of a question that waits is only there for whoever asked it, and at the new address that is nobody yet.
    await movedOn(page, moving, `${moving.own}/`)
    await expectTold(page)
    await expect(page.getByRole("heading", { name: "This question isn’t here" })).toBeHidden()
    await expectSignedOut(page, moving, ann)
  })

  test("another tab that moves on meanwhile does not sign them out, and what they wrote is still sent in", async ({
    page,
    context,
    moving,
    ann,
  }) => {
    const other = await context.newPage()
    await open(other, "/t/privacy")
    await open(page, FORM)
    await page.getByLabel("Your question").fill(WORDS)
    // Whoever has been reading the other tab for more than ten seconds keeps it while they look at it.
    await other.waitForFunction(() => performance.now() >= 10_000)
    const hears = other.waitForResponse((answer) => HOME_HEADER.toLowerCase() in answer.headers())
    await Promise.all([hears, moving.move()])

    // They sign in because they want to. What is half written keeps this page where it is, and it is theirs now.
    await press(entrance(page))
    await signIn(page, ann.handle)
    await expect(message(page, `Signed in as @${ann.handle}`)).toBeVisible()
    await expect(page.getByLabel("Your question")).toHaveValue(WORDS)

    // The other tab was open before that, and belongs to nobody. It is not for that one to sign anybody out.
    await movedOn(other, moving, `${moving.own}/t/privacy`)
    await expect(message(other, MOVED)).toBeHidden()
    expect(await sessionsOf(moving, ann)).toHaveLength(1)

    await press(page.getByRole("button", { name: "Send it in" }))
    await expect.poll(() => askedBy(moving, ann), { timeout: 20_000 }).toEqual([[WORDS, "review"]])
    // Their own tab signs them out when it goes.
    await movedOn(page, moving, `${moving.own}/`)
    await expectTold(page)
    await expectSignedOut(page, moving, ann)
  })

  /** Moves the page up by so much: with a finger where there is one, and with the wheel of a mouse elsewhere. */
  async function scroll(page: Page, by: number, hasFinger: boolean): Promise<void> {
    if (!hasFinger) return page.mouse.wheel(0, by)
    const chrome = await page.context().newCDPSession(page)
    const { width, height } = page.viewportSize()!
    const finger = (type: "touchStart" | "touchMove" | "touchEnd", up?: number) => {
      const touchPoints = up === undefined ? [] : [{ x: width / 2, y: height * 0.7 - up }]
      return chrome.send("Input.dispatchTouchEvent", { type, touchPoints })
    }
    await finger("touchStart", 0)
    for (let step = 1; step <= 10; step++) await finger("touchMove", (by * step) / 10)
    await finger("touchEnd")
  }

  test("a page that has begun to leave takes no more answers, and can still be scrolled", async ({
    page,
    context,
    moving,
    ann,
    isMobile,
    browserName,
  }) => {
    // Signing out is the first thing a page does that leaves, and this one gets no further for now.
    await hold(context, "/api/signout")
    const id = await agreeThere(page, moving, ann)
    await expect.poll(() => answersOf(moving, ann), { timeout: 20_000 }).toEqual([[id, 1]])
    await heldOnceItMayGo(page, moving)
    const row = question(page, id)
    await expect(button(row, "Agree")).toHaveAttribute("aria-pressed", "true")

    // In a moment nobody is signed in here. Another answer would look as if it counted, and be lost.
    await press(button(row, "Disagree"))
    await expect(button(row, "Agree")).toHaveAttribute("aria-pressed", "true")
    // Looking around says nothing. Only Chrome can be sent a finger that moves.
    if (browserName === "chromium") {
      const from = await page.evaluate(() => scrollY)
      await scroll(page, 150, isMobile)
      await expect.poll(() => page.evaluate(() => scrollY)).toBeGreaterThan(from)
    }

    await goOn(page)
    await movedOn(page, moving, moving.own + LIST)
    await expectTold(page)
    expect(await answersOf(moving, ann)).toEqual([[id, 1]])
    await expectSignedOut(page, moving, ann)
  })

  test("an answer that a finger is still pulling aside counts as well, and only then the page moves on", async ({
    page,
    context,
    moving,
    ann,
    isMobile,
  }) => {
    test.skip(!isMobile, "it takes a finger")
    // The server is slow to take the first answer, so the page is still there when the finger comes down.
    await hold(context, "/api/push")
    const first = await agreeThere(page, moving, ann)
    await held(page)
    const second = (await idsOf(rows(page)))[6]!
    await question(page, second).scrollIntoViewIfNeeded()

    await pull(question(page, second), 140, {
      async meanwhile() {
        await goOn(page)
        await expect.poll(() => answersOf(moving, ann), { timeout: 20_000 }).toEqual([[first, 1]])
        // Now the server has everything. A page that may go looks once a second whether it still may.
        await lookAway(page, moving)
        await page.waitForTimeout(2_500)
      },
    })
    const both = [first, second].sort().map((id) => [id, 1])
    await expect.poll(() => answersOf(moving, ann), { timeout: 20_000 }).toEqual(both)

    await movedOn(page, moving, moving.own + LIST)
    await expectTold(page)
    await expectSignedOut(page, moving, ann)
  })
})

import { expect, type Locator, type Page } from "@playwright/test"
import type { FakePost } from "../tests/bluesky.ts"
import { handleOf, newDid } from "../tests/helpers.ts"
import {
  allowPosting,
  choose,
  enter,
  idsOf,
  look,
  pageOf,
  postingGoesOff,
  postingOff,
  press,
  question,
  reach,
  rows,
  somebody,
  still,
  stopPosting,
  test,
  translate,
  write,
} from "./helpers.ts"

// What people say about a question on Bluesky, and what they write about it from here. Each test keeps to a question of
// its own. All the tests of a worker share one made-up Bluesky, so each of them also keeps to people of its own.

const talk = (page: Page): Locator => page.getByRole("region", { name: /on Bluesky$/i })
const title = (page: Page): Locator => talk(page).getByRole("heading", { level: 2 })
const post = (page: Page, text: string | RegExp): Locator => talk(page).getByRole("article").filter({ hasText: text })
const threads = (page: Page): Locator => talk(page).locator(".thread")
const continueOnBluesky = (page: Page): Locator => talk(page).getByRole("link", { name: "Continue on Bluesky" })
const message = (page: Page, text: string): Locator => page.getByRole("status").filter({ hasText: text })
/** Where something is on Bluesky. */
const profileOn = (did: string) => `https://bsky.app/profile/${did}`
const postOn = (uri: string) => `${profileOn(uri.split("/")[2]!)}/post/${uri.split("/").at(-1)}`
/** Where somebody writes a post about a question over there, with what they have written here so far. */
const composerFor = (id: string, written = "") =>
  `https://bsky.app/intent/compose?text=${encodeURIComponent(written ? `${written}\n\n${pageOf(id)}` : `${pageOf(id)}\n\n`)}`

/** Where somebody writes a post about the question, the button that sends it, and the way to write it elsewhere. */
const field = (page: Page): Locator => talk(page).getByRole("textbox", { name: "Say something about this question" })
const send = (page: Page): Locator => talk(page).getByRole("button", { name: "Post", exact: true })
/** The same field while something is in front of it, when only what is in front can be found by what it is. */
const fieldBehind = (page: Page): Locator => page.locator("#talk textarea.talk-begin")
const instead = (page: Page): Locator => talk(page).getByRole("link", { name: "Write it on Bluesky instead" })
/** The same for an answer: the button on a post, the field that it opens below that post, and what sends it. */
const toAnswer = (page: Page, text: string | RegExp): Locator =>
  post(page, text).getByRole("button", { name: /^Reply to / })
const answerField = (page: Page, name: string): Locator =>
  talk(page).getByRole("textbox", { name: `Reply to ${name}`, exact: true })
const answerFields = (page: Page): Locator => talk(page).getByRole("textbox", { name: /^Reply to / })
const sendAnswer = (page: Page): Locator => talk(page).getByRole("button", { name: "Reply", exact: true })
const cancel = (page: Page): Locator => talk(page).getByRole("button", { name: "Cancel", exact: true })
/** What went wrong with what somebody wrote, below their field. */
const problem = (page: Page, text: string): Locator => talk(page).getByRole("alert").filter({ hasText: text })
/** How much room is left, beside the button. Nothing, until that is little. */
const counter = (page: Page): Locator => talk(page).locator("p", { has: page.locator(".tabular-nums") })
/** What the page says to whoever listens to it. */
const spoken = (page: Page): Locator => page.locator("p[aria-live=polite]")
/** Cohere says what Bluesky is about to ask. */
const asks = (page: Page): Locator => page.getByRole("alertdialog", { name: "Let Cohere post for you?" })
/** What they can press over there. */
const deny = (page: Page): Locator => page.getByRole("button", { name: "Deny access" })

/** What the site has written on Bluesky for somebody, in order. */
const writtenBy = (bluesky: { written: FakePost[] }, did: string): FakePost[] =>
  bluesky.written.filter((each) => each.did === did)
const saidBy = (bluesky: { written: FakePost[] }, did: string): string[] =>
  writtenBy(bluesky, did).map(({ record }) => record.text)

/** Says yes to something, but reads it first. */
async function confirm(page: Page, name: string): Promise<void> {
  const yes = page.getByRole("alertdialog").getByRole("button", { name })
  await expect(yes).toBeVisible()
  await look(page)
  await press(yes)
}

/** Goes on from what Cohere says about it to where Bluesky asks. */
async function goToBluesky(page: Page): Promise<void> {
  await confirm(page, "Continue at Bluesky")
  await expect(deny(page)).toBeVisible()
}

/** And says yes there, as the one that Bluesky expects. */
async function allow(page: Page, did: string): Promise<void> {
  await goToBluesky(page)
  await page.getByRole("button", { name: `Authorize as ${handleOf(did)}` }).click()
}

/** From now on the page opens nothing in another tab. Returns what tells where it would have gone. */
async function opened(page: Page): Promise<() => Promise<string[]>> {
  await page.evaluate(() => {
    const opened: string[] = []
    Object.assign(window, { opened, open: (to: string) => void opened.push(String(to)) })
  })
  return () => page.evaluate(() => (window as unknown as { opened: string[] }).opened)
}

/** Keeps everything that the heading says from now on. Returns what tells all of it, in order. */
async function headings(page: Page): Promise<() => Promise<string[]>> {
  await title(page).evaluate((heading) => {
    const seen = [heading.textContent]
    Object.assign(window, { seen })
    const note = () => seen.at(-1) !== heading.textContent && seen.push(heading.textContent)
    new MutationObserver(note).observe(heading, { characterData: true, childList: true, subtree: true })
  })
  return () => page.evaluate(() => (window as unknown as { seen: string[] }).seen)
}

/**
 * From the next page on, a note is kept of what stands where a post is begun, from the moment that it comes up: the
 * field, or the way to Bluesky. Returns what tells all that has stood there, in order.
 */
async function beginnings(page: Page): Promise<() => Promise<string[]>> {
  await page.addInitScript(() => {
    const begun: string[] = []
    Object.assign(window, { begun })
    new MutationObserver(() => {
      const kind = document.querySelector("#talk .talk-begin")?.tagName
      if (kind && begun.at(-1) !== kind) begun.push(kind)
    }).observe(document, { childList: true, subtree: true })
  })
  return () => page.evaluate(() => (window as unknown as { begun: string[] }).begun)
}

/**
 * From the next page on, the page has to wait this long for whatever it asks of the server at such a path, so that
 * there is time to see what it shows meanwhile. It is held up where the page asks, like `postingOff`. Returns what
 * tells which of these it has asked for, in order.
 */
async function holdUp(page: Page, path: RegExp, ms: number): Promise<() => Promise<string[]>> {
  await page.addInitScript(
    ({ source, ms }) => {
      const { fetch } = window
      const heldUp: string[] = []
      Object.assign(window, { heldUp })
      window.fetch = async (to, init) => {
        const { pathname } = new URL(to instanceof Request ? to.url : String(to), location.href)
        if (!new RegExp(source).test(pathname)) return fetch(to, init)
        heldUp.push(pathname)
        await new Promise((done) => setTimeout(done, ms))
        return fetch(to, init)
      }
    },
    { source: path.source, ms },
  )
  return () => page.evaluate(() => (window as unknown as { heldUp: string[] }).heldUp)
}

/** How far in a post is: 0 where a thread begins, 1 for an answer to that, and so on. */
const depthOf = (post: Locator): Promise<number> =>
  post.evaluate((it) => {
    let depth = 0
    for (let at = it.parentElement; at && !at.matches(".thread"); at = at.parentElement) if (at.matches("ol")) depth++
    return depth
  })
const leftOf = async (post: Locator): Promise<number> => (await post.boundingBox())!.x

/** Whatever of these is cut off by the edge of the screen. */
const cutOff = (within: Locator): Promise<string[]> =>
  within.evaluate((it) =>
    [...it.querySelectorAll("button, a, time, li, p, h2, textarea")]
      .filter((each) => {
        const { left, right, width } = each.getBoundingClientRect()
        return width > 0 && (left < -1 || right > innerWidth + 1)
      })
      .map((each) => each.outerHTML.slice(0, 90)),
  )
const tooWide = (page: Page): Promise<number> => page.evaluate(() => document.documentElement.scrollWidth - innerWidth)

test("Talk about it opens the field while Cohere is still checking posting permission", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "wildlife-1"
  const me = await enter(context)
  await allowPosting(me)
  const begun = await beginnings(page)
  const asked = await holdUp(page, /^\/api\/posting$/, 1_500)
  const text = "Even in a small reserve."
  await page.goto(`/q/${id}`)
  await press(page.locator("#question").getByRole("button", { name: "Talk about it" }))
  await expect(field(page)).toBeFocused()
  await field(page).fill(text)
  expect(await asked()).toContain("/api/posting")
  await expect(continueOnBluesky(page)).toHaveCount(0)
  await expect(field(page)).toHaveValue(text)
  expect(await begun()).toEqual(["TEXTAREA"])
  expect(saidBy(bluesky, me.did)).toEqual([])
  await press(send(page))
  await expect(post(page, text)).toBeVisible()
  expect(saidBy(bluesky, me.did)).toEqual([text])
})

test("Post checks again after a failed permission lookup and keeps the draft through another failure", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "wildlife-16"
  const me = await enter(context)
  await allowPosting(me)
  const begun = await beginnings(page)
  // As in postingOff, answer where the page asks so it works even with a service worker on an iPhone.
  await page.addInitScript(() => {
    const { fetch } = window
    window.fetch = async (to, init) => {
      const { pathname } = new URL(to instanceof Request ? to.url : String(to), location.href)
      if (pathname === "/api/posting") return new Response(null, { status: 503 })
      return fetch(to, init)
    }
    window.addEventListener(
      "restore-posting",
      () => {
        window.fetch = fetch
      },
      { once: true },
    )
  })
  await page.goto(`/q/${id}`)
  const text = "Where they can roam."
  await field(page).fill(text)
  await press(send(page))
  await expect(problem(page, "Couldn’t check posting permission. Try again.")).toBeVisible()
  await expect(field(page)).toHaveValue(text)
  await expect(continueOnBluesky(page)).toHaveCount(0)
  expect(await begun()).toEqual(["TEXTAREA"])
  expect(saidBy(bluesky, me.did)).toEqual([])

  await page.evaluate(() => window.dispatchEvent(new Event("restore-posting")))
  await press(send(page))
  await expect(post(page, text)).toBeVisible()
  await expect(field(page)).toHaveValue("")
  expect(saidBy(bluesky, me.did)).toEqual([text])
})

test("the first post takes a yes at Bluesky, and then it is on the page at once", async ({
  page,
  context,
  browser,
  bluesky,
}) => {
  const id = "energy-6"
  const me = await enter(context)
  const visitor = await browser.newPage()
  await visitor.goto(`/q/${id}`)
  await page.goto(`/q/${id}`)
  await expect(title(page)).toHaveText("On Bluesky")
  await expect(talk(page)).toContainText(
    "Nobody has yet. It becomes a post of yours on Bluesky, with this question attached.",
  )
  await expect(field(page)).toHaveAttribute("placeholder", "What do you think?")
  // The key of a phone's keyboard says what it does here, which is a new line.
  await expect(field(page)).toHaveAttribute("enterkeyhint", "enter")
  await expect(send(page)).toBeDisabled()
  const text = "I have thought about this for years.\n\nIt never gets easier."
  await field(page).fill(text)
  // Whoever would rather write it over there takes along what they have so far.
  await expect(instead(page)).toHaveAttribute("href", composerFor(id, text))
  await expect(instead(page)).toHaveAttribute("target", "_blank")
  await expect(instead(page)).toHaveAttribute("rel", "nofollow ugc noopener noreferrer")

  // Cohere says what Bluesky is about to ask, and what that does not allow.
  await press(send(page))
  await expect(asks(page)).toContainText(
    "Bluesky asks you once whether Cohere may write posts for you. That is all it allows: Cohere can’t read your " +
      "messages, follow anybody, or change or delete anything. You can take it back at any time under You.",
  )
  await expect(asks(page).getByRole("link", { name: "Write it on Bluesky instead" })).toHaveAttribute(
    "href",
    composerFor(id, text),
  )
  const begun = await beginnings(page)
  await allow(page, me.did)
  await expect(page).toHaveURL(`/q/${id}#talk`)
  await expect(message(page, "Bluesky said yes. You can post from here now.")).toBeVisible()
  // Their words are where they left them, and nothing has been sent: a post is theirs to send.
  await expect(field(page)).toHaveValue(text)
  await expect(field(page)).toBeFocused()
  await expect(title(page)).toHaveText("On Bluesky")
  expect(writtenBy(bluesky, me.did)).toEqual([])
  // The field was there from the first moment. Nobody saw the way to Bluesky turn into it.
  expect(await begun()).toEqual(["TEXTAREA"])

  const elsewhere = await opened(page)
  await press(send(page))
  const mine = post(page, "I have thought about this for years.")
  await expect(mine).toContainText("just now")
  await expect(mine).toContainText("It never gets easier.")
  await expect(title(page)).toHaveText("1 post on Bluesky")
  await expect(field(page)).toHaveValue("")
  await expect(field(page)).toBeFocused()
  await expect(talk(page)).not.toContainText("Nobody has yet.")

  // On Bluesky it is a post of theirs like any other: their words and nothing else, with the question as its card.
  const [written, ...others] = writtenBy(bluesky, me.did)
  expect(others).toEqual([])
  expect(written!.record.text).toBe(text)
  expect(written!.record.langs).toEqual([await page.evaluate(() => navigator.language)])
  expect(written!.record.reply).toBeUndefined()
  const question = await page.getByRole("heading", { level: 1 }).innerText()
  expect(written!.record.embed).toMatchObject({
    $type: "app.bsky.embed.external",
    external: { uri: pageOf(id), title: question },
  })
  await press(message(page, "Posted. It’s on Bluesky as well.").getByRole("button", { name: "Open" }))
  expect(await elsewhere()).toEqual([postOn(written!.uri)])
  // It is theirs to delete as well, over there: Cohere was not given the right to.
  await expect(mine.getByRole("link", { name: "Delete on Bluesky" })).toHaveAttribute("href", postOn(written!.uri))
  await expect(mine.getByRole("button", { name: "Report" })).toHaveCount(0)

  // Nobody has to load the page again to see it, and nobody has to sign in.
  await expect(title(visitor)).toHaveText("1 post on Bluesky")
  await expect(post(visitor, "I have thought about this for years.")).toContainText("just now")
  // By now the server lists it as well, and it is still there once.
  await expect(threads(page)).toHaveCount(1)
  await expect(title(page)).toHaveText("1 post on Bluesky")
  await visitor.close()
})

test("after that a post goes out without another question, with the button or with the keys", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "energy-7"
  const me = await enter(context)
  await allowPosting(me)
  await page.goto(`/q/${id}`)
  await expect(title(page)).toHaveText("On Bluesky")
  const said = await headings(page)
  await field(page).fill("One thing first.")
  await press(send(page))
  await expect(post(page, "One thing first.")).toContainText("just now")
  await expect(field(page)).toHaveValue("")
  await expect(field(page)).toBeFocused()

  // Enter makes a new line, and nothing goes out.
  await page.keyboard.type("And another")
  await page.keyboard.press("Enter")
  await page.keyboard.type("on a line of its own.")
  await expect(field(page)).toHaveValue("And another\non a line of its own.")
  await expect(threads(page)).toHaveCount(1)
  await page.keyboard.press("Control+Enter")
  await expect(post(page, "And another")).toContainText("on a line of its own.")
  await expect(field(page)).toHaveValue("")
  await expect(field(page)).toBeFocused()
  await page.keyboard.type("And a third, with the other key.")
  await page.keyboard.press("Meta+Enter")
  // The newest is at the top.
  await expect(threads(page)).toHaveText([/And a third/, /And another/, /One thing first/])
  await expect(field(page)).toHaveValue("")
  await expect(field(page)).toBeFocused()
  await expect(asks(page)).toHaveCount(0)
  expect(saidBy(bluesky, me.did)).toEqual([
    "One thing first.",
    "And another\non a line of its own.",
    "And a third, with the other key.",
  ])

  // Somebody else posts while they are still in the field, and it does not take them out of it.
  await page.keyboard.type("And a fou")
  somebody().say("Not everybody agrees.", id)
  await expect(post(page, "Not everybody agrees.")).toBeVisible()
  await page.keyboard.type("rth.")
  await expect(field(page)).toHaveValue("And a fourth.")
  await expect(field(page)).toBeFocused()
  // The heading has counted each of them once: at once, or when the server did, and never twice.
  await expect(title(page)).toHaveText("4 posts on Bluesky")
  expect(await said()).toEqual([
    "On Bluesky",
    "1 post on Bluesky",
    "2 posts on Bluesky",
    "3 posts on Bluesky",
    "4 posts on Bluesky",
  ])
})

test("while a post is on its way the button says so, and it is not sent a second time", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "wildlife-8"
  const me = await enter(context)
  await allowPosting(me)
  const sent = await holdUp(page, /^\/api\/talk\/[^/]+\/post$/, 1_500)
  await page.goto(`/q/${id}`)
  const text = "Give it a moment."
  await field(page).fill(text)
  await page.keyboard.press("Control+Enter")
  const busy = talk(page).getByRole("button", { name: "Posting…" })
  await expect(busy).toBeDisabled()
  // Until the post is there, what they wrote is too. The keys do not send what the button would not.
  await expect(field(page)).toHaveValue(text)
  await page.keyboard.press("Control+Enter")
  await expect(post(page, text)).toContainText("just now")
  await expect(busy).toHaveCount(0)
  await expect(send(page)).toBeDisabled()
  await expect(field(page)).toHaveValue("")
  await expect(field(page)).toBeFocused()
  expect(await sent()).toEqual([`/api/talk/${id}/post`])
  expect(saidBy(bluesky, me.did)).toEqual([text])
  await expect(threads(page)).toHaveCount(1)
})

test("an answer lands below the post that it answers, and an answer to that a step further in", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "energy-8"
  const me = await enter(context)
  await allowPosting(me)
  const [ann, bob] = [somebody({ name: "Ann Archer" }), somebody({ name: "Bob" })]
  const top = ann.say("Who has an answer to this?", id)
  bob.reply("Not me.", top)
  await page.goto(`/q/${id}`)
  await expect(title(page)).toHaveText("2 posts on Bluesky")

  // The field comes up right below the post, before what others have said to it, and the cursor is in it.
  await press(toAnswer(page, "Who has an answer to this?"))
  await expect(toAnswer(page, "Who has an answer to this?")).toHaveAttribute("aria-expanded", "true")
  await expect(answerField(page, "Ann")).toBeFocused()
  await expect(answerField(page, "Ann")).toHaveAttribute("placeholder", "Reply to Ann")
  await expect(talk(page)).toContainText("It becomes a reply of yours on Bluesky.")
  await still(page)
  const [above, box, below] = await Promise.all(
    [post(page, "Who has an answer to this?"), answerField(page, "Ann"), post(page, "Not me.")].map(
      async (each) => (await each.boundingBox())!,
    ),
  )
  expect(box!.y).toBeGreaterThanOrEqual(above!.y + above!.height)
  expect(box!.y + box!.height).toBeLessThanOrEqual(below!.y)

  await answerField(page, "Ann").fill("I might.")
  await look(page)
  await press(sendAnswer(page))
  // It is there, the field has gone, and whoever uses the keys goes on from their own answer.
  const first = post(page, "I might.")
  await expect(first).toContainText("just now")
  await expect(answerFields(page)).toHaveCount(0)
  await expect(first).toBeFocused()
  await expect(message(page, "Posted. It’s on Bluesky as well.")).toBeVisible()
  await expect(title(page)).toHaveText("3 posts on Bluesky")
  expect(await depthOf(first)).toBe(1)
  // Below the post that it answers, after what was said to that before.
  await expect(threads(page).getByRole("list", { name: "Replies" }).locator("> li")).toHaveText([
    /Not me\./,
    /I might\./,
  ])

  // An answer to that answer is a step further in, and so is one to that. After that there are no more steps.
  const steps = ["Or I might not.", "It depends.", "On what, though?"]
  for (const [at, text] of steps.entries()) {
    const before = [...["I might."], ...steps][at]!
    await look(page)
    await press(toAnswer(page, before))
    await expect(answerFields(page)).toBeFocused()
    await answerFields(page).fill(text)
    await look(page)
    await press(sendAnswer(page))
    await expect(post(page, text)).toBeFocused()
    // It is all there to see once it has come to its place, and nothing at the edges of the screen is over it.
    await still(page)
    await expect(post(page, text)).toBeInViewport({ ratio: 1 })
  }
  const [second, third, fourth] = steps.map((text) => post(page, text)) as [Locator, Locator, Locator]
  expect(await Promise.all([second, third, fourth].map(depthOf))).toEqual([2, 3, 3])
  const places = await Promise.all([post(page, "Who has an answer"), first, second, third, fourth].map(leftOf))
  expect(places[1]!).toBeGreaterThan(places[0]!)
  expect(places[2]!).toBeGreaterThan(places[1]!)
  expect(places[3]!).toBeGreaterThan(places[2]!)
  expect(places[4]!).toBe(places[3]!)
  await expect(title(page)).toHaveText("6 posts on Bluesky")
  await expect(threads(page)).toHaveCount(1)
  await expect(talk(page).getByRole("article")).toHaveCount(6)

  // On Bluesky each of them answers the right post, in the thread that Ann began.
  const mine = writtenBy(bluesky, me.did)
  expect(mine.map(({ record }) => record.text)).toEqual(["I might.", ...steps])
  const parents = mine.map(({ record }) => record.reply as { root: { uri: string }; parent: { uri: string } })
  expect(parents.map(({ root }) => root.uri)).toEqual([top, top, top, top])
  expect(parents.map(({ parent }) => parent.uri)).toEqual([top, mine[0]!.uri, mine[1]!.uri, mine[2]!.uri])
  // An answer needs no card: it is in a thread that has one.
  expect(mine.map(({ record }) => record.embed)).toEqual([undefined, undefined, undefined, undefined])
  // Their own are theirs to delete over there, and what others wrote can be reported.
  await expect(first.getByRole("link", { name: "Delete on Bluesky" })).toHaveAttribute("href", postOn(mine[0]!.uri))
  await expect(post(page, "Not me.").getByRole("button", { name: "Report" })).toHaveCount(1)
})

test("whoever says no at Bluesky keeps their words, and nothing is posted", async ({ page, context, bluesky }) => {
  const id = "energy-9"
  const me = await enter(context)
  await page.goto(`/q/${id}`)
  const text = "Let me think about that first."
  await field(page).fill(text)
  await press(send(page))
  // What comes up has the focus, and gives it back to where it was.
  await expect(asks(page).getByRole("button", { name: "Continue at Bluesky" })).toBeFocused()
  await page.keyboard.press("Escape")
  await expect(asks(page)).toHaveCount(0)
  await expect(field(page)).toBeFocused()
  await look(page)
  await press(send(page))
  await confirm(page, "Not now")
  await expect(asks(page)).toHaveCount(0)
  await expect(field(page)).toBeFocused()
  await expect(field(page)).toHaveValue(text)

  await look(page)
  await press(send(page))
  await goToBluesky(page)
  await deny(page).click()
  await expect(page).toHaveURL(`/q/${id}#talk`)
  await expect(message(page, "You said no at Bluesky, so nothing has changed.")).toBeVisible()
  await expect(field(page)).toHaveValue(text)
  await expect(field(page)).toBeFocused()
  await expect(title(page)).toHaveText("On Bluesky")
  expect(writtenBy(bluesky, me.did)).toEqual([])
  // The next time they are asked again.
  await press(send(page))
  await expect(asks(page)).toBeVisible()
})

test("a yes from another account, or one that does not allow enough, is not kept", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "energy-10"
  const me = await enter(context)
  const other = somebody()
  await page.goto(`/q/${id}`)
  const text = "Mine, and nobody else’s."
  await field(page).fill(text)
  await press(send(page))
  await goToBluesky(page)
  // Over there they are somebody else.
  await page.goto(bluesky.decide(page.url(), other.did))
  await expect(page).toHaveURL(`/q/${id}#talk`)
  const wrong = message(
    page,
    "That was another Bluesky account than the one you’re signed in with here. Nothing was kept.",
  )
  await expect(wrong).toBeVisible()
  await expect(field(page)).toHaveValue(text)
  await expect(field(page)).toBeFocused()

  await press(wrong.getByRole("button", { name: "Try again" }))
  await goToBluesky(page)
  // This time it is them, but what they allow there is not what it takes.
  await page.goto(bluesky.decide(page.url(), me.did, "atproto"))
  await expect(page).toHaveURL(`/q/${id}#talk`)
  const failed = message(page, "That didn’t work, and nothing was kept.")
  await expect(failed.getByRole("button", { name: "Try again" })).toBeVisible()
  await expect(field(page)).toHaveValue(text)

  // Neither of them can post from here now.
  await press(send(page))
  await expect(asks(page)).toBeVisible()
  expect(bluesky.written.filter(({ did }) => did === me.did || did === other.did)).toEqual([])
  await page.keyboard.press("Escape")
  await page.goto("/you")
  await expect(
    page.getByText("The first time you write a post here, Bluesky asks whether Cohere may post for you."),
  ).toBeVisible()
})

test("while Bluesky doesn’t answer whoever wants to say yes, they hear of it and can try again", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "wildlife-9"
  const me = await enter(context)
  await holdUp(page, /^\/api\/posting\/ask$/, 1_500)
  await page.goto(`/q/${id}`)
  const text = "May I?"
  await field(page).fill(text)
  await press(send(page))
  const go = asks(page).getByRole("button", { name: "Continue at Bluesky" })
  await expect(go).toBeVisible()
  await look(page)
  try {
    bluesky.trouble = (what) => (what.startsWith("par") ? 500 : undefined)
    await press(go)
    // Asking takes a moment, and for so long the button says where it is going.
    await expect(asks(page).getByRole("button", { name: "Going to Bluesky…" })).toBeDisabled()
    await expect(asks(page).getByRole("alert")).toHaveText("Bluesky isn’t answering. Try again in a moment.")
  } finally {
    bluesky.trouble = null
  }
  // They are still where they were, with what they wrote behind it, and the next try leads to Bluesky.
  await expect(fieldBehind(page)).toHaveValue(text)
  await expect(go).toBeEnabled()
  await press(go)
  await expect(deny(page)).toBeVisible()
  expect(writtenBy(bluesky, me.did)).toEqual([])
})

test("whoever asks Bluesky over and over has to wait a while, and hears of it", async ({ page, context, bluesky }) => {
  const id = "wildlife-12"
  await enter(context)
  const asked = await holdUp(page, /^\/api\/posting\/ask$/, 0)
  await page.goto(`/q/${id}`)
  const text = "Let me in."
  await field(page).fill(text)
  await press(send(page))
  const go = asks(page).getByRole("button", { name: "Continue at Bluesky" })
  await expect(go).toBeVisible()
  await look(page)
  const said = asks(page).getByRole("alert")
  try {
    bluesky.trouble = (what) => (what.startsWith("par") ? 500 : undefined)
    // Ten times in ten minutes is what the site passes on for one person.
    for (let tries = 1; tries <= 10; tries++) {
      await press(go)
      await expect.poll(async () => (await asked()).length).toBe(tries)
      await expect(go).toBeEnabled()
      await expect(said).toHaveText("Bluesky isn’t answering. Try again in a moment.")
    }
    await press(go)
    await expect(said).toHaveText("That’s a lot of tries in a row. Wait a few minutes, then try again.")
  } finally {
    bluesky.trouble = null
  }
  await expect(go).toBeEnabled()
  await expect(fieldBehind(page)).toHaveValue(text)
})

test("a counter says how much room is left once that is little, and a family counts as one", async ({ page }) => {
  const id = "energy-12"
  await page.goto(`/q/${id}`)
  await field(page).fill("a".repeat(259))
  await expect(send(page)).toBeEnabled()
  await expect(counter(page)).toHaveCount(0)
  await field(page).fill("a".repeat(260))
  await expect(counter(page)).toHaveText("40 characters left")
  await expect(counter(page).locator(".sr-only")).toHaveText("characters")
  await expect(spoken(page)).toHaveText("40 characters left")
  const calm = await counter(page).evaluate((it) => getComputedStyle(it).color)

  // To a computer this family is seven things. To whoever reads it, it is one.
  const family = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}\u200D\u{1F466}"
  await field(page).fill("a".repeat(299) + family)
  await expect(counter(page)).toHaveText("0 characters left")
  await expect(send(page)).toBeEnabled()
  await expect(field(page)).not.toHaveAttribute("aria-invalid")

  await field(page).fill(`${"a".repeat(300)}${family}${family}`)
  await expect(counter(page)).toHaveText("2 characters too many")
  await expect(spoken(page)).toHaveText("2 characters too many")
  await expect(counter(page)).toHaveAttribute("data-wrong")
  expect(await counter(page).evaluate((it) => getComputedStyle(it).color)).not.toBe(calm)
  await expect(field(page)).toHaveAttribute("aria-invalid", "true")
  await expect(send(page)).toBeDisabled()
  // The keys do not send what the button would not.
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(asks(page)).toHaveCount(0)

  // Spaces and empty lines are nothing to post.
  await field(page).fill("  \n\n ")
  await expect(send(page)).toBeDisabled()
  await expect(counter(page)).toHaveCount(0)
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(asks(page)).toHaveCount(0)
})

test("a field is two lines high, grows with what is written up to eight, and scrolls from there", async ({ page }) => {
  const id = "wildlife-7"
  somebody({ name: "Ann" }).say("How much is there to say about this?", id)
  await page.goto(`/q/${id}`)
  /** How many lines of text a field has room for, and whether there is more in it than that. */
  const shows = (it: Locator) => () =>
    it.evaluate((each) => {
      const { lineHeight, paddingTop, paddingBottom } = getComputedStyle(each)
      const room = each.clientHeight - Number.parseFloat(paddingTop) - Number.parseFloat(paddingBottom)
      const lines = Math.round((room / Number.parseFloat(lineHeight)) * 10) / 10
      return { lines, scrolls: each.scrollHeight > each.clientHeight + 1 }
    })
  const lines = (count: number) => Array.from({ length: count }, (_, at) => `Line ${at + 1}`).join("\n")
  const first = shows(field(page))
  await expect.poll(first).toEqual({ lines: 2, scrolls: false })
  await field(page).fill("One line.")
  await expect.poll(first).toEqual({ lines: 2, scrolls: false })
  await field(page).fill(lines(5))
  await expect.poll(first).toEqual({ lines: 5, scrolls: false })
  await field(page).fill(lines(8))
  await expect.poll(first).toEqual({ lines: 8, scrolls: false })
  await field(page).fill(lines(12))
  await expect.poll(first).toEqual({ lines: 8, scrolls: true })
  // What is taken out gives the room back.
  await field(page).fill(lines(3))
  await expect.poll(first).toEqual({ lines: 3, scrolls: false })

  // The field for an answer does the same. Nothing is in front of the buttons below it while it grows.
  await press(toAnswer(page, "How much is there to say about this?"))
  const answer = shows(answerField(page, "Ann"))
  await expect.poll(answer).toEqual({ lines: 2, scrolls: false })
  await answerField(page, "Ann").fill(lines(12))
  await expect.poll(answer).toEqual({ lines: 8, scrolls: true })
  const isInFront = (it: Locator) => () =>
    it.evaluate((each) => {
      const { left, top, width, height } = each.getBoundingClientRect()
      const there = document.elementFromPoint(left + width / 2, top + height / 2)
      return there !== null && each.contains(there)
    })
  await expect(sendAnswer(page)).toBeInViewport({ ratio: 1 })
  await expect.poll(isInFront(sendAnswer(page))).toBe(true)
  await expect.poll(isInFront(cancel(page))).toBe(true)
})

test("a post that goes while somebody answers it stays until they have heard of it", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "justice-5"
  const me = await enter(context)
  await allowPosting(me)
  const first = somebody({ name: "Ann" }).say("I will take this back in a minute.", id)
  await page.goto(`/q/${id}`)
  await press(toAnswer(page, "I will take this back"))
  const text = "Please don’t, I was about to agree."
  await answerField(page, "Ann").fill(text)

  bluesky.remove(first)
  await expect(title(page)).toHaveText("On Bluesky")
  // Once this one is here, the page has asked for the list again, and the one that has gone was not in it.
  somebody().say("Something else entirely.", id)
  await expect(post(page, "Something else entirely.")).toBeVisible()
  await expect(title(page)).toHaveText("1 post on Bluesky")
  await expect(post(page, "I will take this back")).toBeVisible()
  await expect(answerField(page, "Ann")).toHaveValue(text)
  await expect(answerField(page, "Ann")).toBeFocused()

  await press(sendAnswer(page))
  await expect(problem(page, "That post isn’t there any more.")).toBeVisible()
  await expect(answerField(page, "Ann")).toHaveValue(text)
  expect(writtenBy(bluesky, me.did)).toEqual([])
  // When they give up, it goes.
  await look(page)
  await press(cancel(page))
  await expect(threads(page)).toHaveText([/Something else entirely\./])
})

test("an answer to a thread that is closed to them is not sent, and they hear why", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "justice-6"
  const me = await enter(context)
  await allowPosting(me)
  somebody({ name: "Ann" }).say("Only for my friends.", id, { allow: [] })
  await page.goto(`/q/${id}`)
  await press(toAnswer(page, "Only for my friends."))
  await answerField(page, "Ann").fill("I would like to be one.")
  await look(page)
  await press(sendAnswer(page))
  await expect(
    problem(page, "Replies to this post are limited on Bluesky, so yours can’t be posted from here."),
  ).toBeVisible()
  await expect(answerField(page, "Ann")).toHaveValue("I would like to be one.")
  await expect(sendAnswer(page)).toBeEnabled()
  await expect(title(page)).toHaveText("1 post on Bluesky")
  expect(writtenBy(bluesky, me.did)).toEqual([])
  // What they write next has nothing wrong with it yet.
  await answerField(page, "Ann").pressSequentially("?")
  await expect(talk(page).getByRole("alert").filter({ hasText: /./ })).toHaveCount(0)
})

test("whoever posts a lot in a short time has to wait, and hears for how long", async ({ page, context, bluesky }) => {
  const id = "justice-7"
  const me = await enter(context)
  await allowPosting(me)
  await page.goto(`/q/${id}`)
  for (let n = 1; n <= 5; n++) expect(await write(me, id, `Number ${n} of mine.`)).toHaveProperty("post")
  await expect(title(page)).toHaveText("5 posts on Bluesky")
  await field(page).fill("And a sixth.")
  await press(send(page))
  await expect(problem(page, "That’s a lot of posts in a short time. Try again in a minute.")).toBeVisible()
  await expect(field(page)).toHaveValue("And a sixth.")
  await expect(field(page)).toBeFocused()
  await expect(title(page)).toHaveText("5 posts on Bluesky")
  expect(writtenBy(bluesky, me.did)).toHaveLength(5)
})

test("while Bluesky doesn’t answer, sending again is safe: there is one post, and never two", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "justice-8"
  const me = await enter(context)
  await allowPosting(me)
  await page.goto(`/q/${id}`)
  const sorry = "Bluesky isn’t answering. Your text is still here, and sending it again is safe."
  /** Bluesky takes the post, and its answer never arrives. */
  const loseAnswer = (what: string) => (what === "created" ? 500 : undefined)
  try {
    bluesky.trouble = loseAnswer
    await field(page).fill("Did that go through?")
    await press(send(page))
    await expect(problem(page, sorry)).toBeVisible()
    await expect(field(page)).toHaveValue("Did that go through?")
    await expect(field(page)).toBeFocused()
    expect(saidBy(bluesky, me.did)).toEqual(["Did that go through?"])

    bluesky.trouble = null
    await look(page)
    await press(send(page))
    await expect(message(page, "Posted. It’s on Bluesky as well.")).toBeVisible()
    await expect(field(page)).toHaveValue("")
    await expect(problem(page, sorry)).toHaveCount(0)
    await expect(post(page, "Did that go through?")).toHaveCount(1)
    expect(saidBy(bluesky, me.did)).toEqual(["Did that go through?"])

    // Whoever changes their words before they send them again hears that the first ones are out, and keeps the new.
    bluesky.trouble = loseAnswer
    await field(page).fill("And this?")
    await look(page)
    await press(send(page))
    await expect(problem(page, sorry)).toBeVisible()
    bluesky.trouble = null
    await field(page).fill("And this, said better?")
    await look(page)
    await press(send(page))
    await expect(
      message(page, "Your first try had gone through. It’s posted as it was then, and what you changed is still here."),
    ).toBeVisible()
    await expect(field(page)).toHaveValue("And this, said better?")
    await expect(post(page, "And this?")).toHaveCount(1)
    await expect(post(page, "And this, said better?")).toHaveCount(0)
    // And that is a post of its own when they send it.
    await look(page)
    await press(send(page))
    await expect(post(page, "And this, said better?")).toHaveCount(1)
    await expect(field(page)).toHaveValue("")
  } finally {
    bluesky.trouble = null
  }
  expect(saidBy(bluesky, me.did)).toEqual(["Did that go through?", "And this?", "And this, said better?"])
  await expect(title(page)).toHaveText("3 posts on Bluesky")
  await expect(threads(page)).toHaveCount(3)
})

test("without a connection a post stays where it is, and goes out when they send it again", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "energy-13"
  const me = await enter(context)
  await allowPosting(me)
  await page.goto(`/q/${id}`)
  await field(page).fill("Written on a train.")
  await context.setOffline(true)
  await press(send(page))
  await expect(problem(page, "You’re offline. Your text is still here.")).toBeVisible()
  await expect(field(page)).toHaveValue("Written on a train.")
  await expect(field(page)).toBeFocused()
  await expect(send(page)).toBeEnabled()

  // It is never kept to go out later by itself.
  await context.setOffline(false)
  await page.evaluate(() => dispatchEvent(new Event("online")))
  await page.waitForTimeout(2_000)
  expect(writtenBy(bluesky, me.did)).toEqual([])
  await expect(field(page)).toHaveValue("Written on a train.")
  await press(send(page))
  await expect(post(page, "Written on a train.")).toContainText("just now")
  await expect(problem(page, "You’re offline.")).toHaveCount(0)
  expect(saidBy(bluesky, me.did)).toEqual(["Written on a train."])
})

test("whoever has taken their yes back elsewhere is asked again, and keeps what they wrote", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "food-farming-4"
  const me = await enter(context)
  await allowPosting(me)
  await page.goto(`/q/${id}`)
  await field(page).fill("One more thing.")
  // In another browser, so this page has not heard of it.
  await stopPosting(me)
  await press(send(page))
  await expect(asks(page)).toBeVisible()
  await expect(fieldBehind(page)).toHaveValue("One more thing.")
  expect(writtenBy(bluesky, me.did)).toEqual([])
  await allow(page, me.did)
  await expect(message(page, "Bluesky said yes. You can post from here now.")).toBeVisible()
  await expect(field(page)).toHaveValue("One more thing.")
  await expect(field(page)).toBeFocused()
  await press(send(page))
  await expect(post(page, "One more thing.")).toContainText("just now")
  expect(saidBy(bluesky, me.did)).toEqual(["One more thing."])
})

test("where posting is switched off while somebody writes, they hear of it and take their words to Bluesky", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "food-farming-14"
  const me = await enter(context)
  await allowPosting(me)
  await postingGoesOff(page)
  await page.goto(`/q/${id}`)
  const text = "Is anybody still there?"
  await field(page).fill(text)
  const elsewhere = await opened(page)
  await press(send(page))
  const notice = message(page, "You can’t post from here right now.")
  await expect(notice).toBeVisible()
  await expect(continueOnBluesky(page)).toHaveAttribute("href", composerFor(id, text))
  await expect(send(page)).toHaveCount(0)
  await expect(field(page)).toHaveValue(text)
  await expect(field(page)).toBeFocused()
  expect(await elsewhere()).toEqual([])
  await press(notice.getByRole("button", { name: "Write it on Bluesky" }))
  expect(await elsewhere()).toEqual([composerFor(id, text)])
  expect(writtenBy(bluesky, me.did)).toEqual([])
})

test("where posting is switched off before somebody has said yes, they hear of it in the same way", async ({
  page,
}) => {
  const id = "wildlife-15"
  await postingGoesOff(page, "ask")
  await page.goto(`/q/${id}`)
  const text = "Too late?"
  await field(page).fill(text)
  const elsewhere = await opened(page)
  await press(send(page))
  await confirm(page, "Continue at Bluesky")
  const notice = message(page, "You can’t post from here right now.")
  await expect(notice).toBeVisible()
  await expect(asks(page)).toHaveCount(0)
  await expect(continueOnBluesky(page)).toHaveAttribute("href", composerFor(id, text))
  await expect(send(page)).toHaveCount(0)
  await expect(field(page)).toHaveValue(text)
  await expect(field(page)).toBeFocused()
  expect(await elsewhere()).toEqual([])
  await press(notice.getByRole("button", { name: "Write it on Bluesky" }))
  expect(await elsewhere()).toEqual([composerFor(id, text)])
})

test("an address that claims a yes which Bluesky never gave does not say that they can post", async ({ page }) => {
  const id = "wildlife-6"
  await page.goto(`/q/${id}?posting=ready`)
  await expect(message(page, "That didn’t work, and nothing was kept.")).toBeVisible()
  await expect(message(page, "Bluesky said yes.")).toHaveCount(0)
  await expect(page).toHaveURL(`/q/${id}#talk`)
  await expect(field(page)).toBeFocused()
  // It is still Bluesky that has to be asked.
  await field(page).fill("Can I?")
  await press(send(page))
  await expect(asks(page)).toBeVisible()
})

test("an answer that had to wait for a yes is open again when they are back, wherever its post is", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "food-farming-12"
  const me = await enter(context)
  const [ann, bob] = [somebody({ name: "Ann" }), somebody({ name: "Bob" })]
  const top = ann.say("Is anybody new here?", id)
  const replies = [1, 2, 3, 4, 5, 6].map((n) => bob.reply(`Not me, ${n}`, top))
  await page.goto(`/q/${id}`)
  // The post that they answer is not among the first of its thread, so the page has to ask for it when they are back.
  await press(talk(page).getByRole("button", { name: "Show 2 more replies" }))
  await press(toAnswer(page, "Not me, 6"))
  await answerField(page, "Bob").fill("I am.")
  await look(page)
  await press(sendAnswer(page))
  // An answer can only be written where its post is, so that is where the other way leads.
  await expect(asks(page).getByRole("link", { name: "Write it on Bluesky instead" })).toHaveAttribute(
    "href",
    postOn(replies[5]!),
  )
  await allow(page, me.did)
  await expect(message(page, "Bluesky said yes. You can post from here now.")).toBeVisible()
  await expect(answerField(page, "Bob")).toHaveValue("I am.")
  await expect(answerField(page, "Bob")).toBeFocused()
  await expect(answerField(page, "Bob")).toBeInViewport()
  await expect(toAnswer(page, "Not me, 6")).toHaveAttribute("aria-expanded", "true")
  expect(writtenBy(bluesky, me.did)).toEqual([])
  await press(sendAnswer(page))
  await expect(post(page, "I am.")).toBeFocused()
  expect(await depthOf(post(page, "I am."))).toBe(2)
  const [written] = writtenBy(bluesky, me.did)
  expect(written!.record.reply).toMatchObject({ root: { uri: top }, parent: { uri: replies[5]! } })
})

test("a long thread opens in place, and stays as it is while others go on writing", async ({ page }) => {
  const id = "energy-3"
  const [ann, bob] = [somebody({ name: "Ann" }), somebody({ name: "Bob" })]
  const top = ann.say("Who else?", id)
  for (let n = 1; n <= 6; n++) bob.reply(`Me, ${n}`, top)
  await page.goto(`/q/${id}#talk`)
  await expect(title(page)).toHaveText("7 posts on Bluesky")
  const answers = threads(page).filter({ hasText: "Who else?" }).getByRole("listitem")
  await expect(answers).toHaveText([/Me, 1/, /Me, 2/, /Me, 3/, /Me, 4/])
  const more = talk(page).getByRole("button", { name: "Show 2 more replies" })
  await press(more)
  await expect(answers).toHaveText([/Me, 1/, /Me, 2/, /Me, 3/, /Me, 4/, /Me, 5/, /Me, 6/])
  await expect(more).toHaveCount(0)
  await expect(talk(page).getByRole("link", { name: /more repl(y|ies) on Bluesky/ })).toHaveCount(0)
  // The button has gone, and whoever uses the keys goes on from the first of what has come.
  await expect(post(page, "Me, 5")).toBeFocused()

  // Somebody begins to answer the last one, and others post in the meantime: above them, and in this thread.
  await press(toAnswer(page, "Me, 6"))
  await answerField(page, "Bob").fill("So am")
  await still(page)
  const place = (await answerField(page, "Bob").boundingBox())!
  somebody().say("Something else entirely.", id)
  bob.reply("Me, 7", top)
  await expect(post(page, "Something else entirely.")).toBeVisible()
  await expect(answers).toHaveCount(7)
  await expect(title(page)).toHaveText("9 posts on Bluesky")
  // All of it is still open, their field has not moved on the screen, and not a letter is lost.
  await expect(talk(page).getByRole("button", { name: /^Show \d+ more/ })).toHaveCount(0)
  await expect(answerField(page, "Bob")).toBeFocused()
  await page.keyboard.type(" I.")
  await expect(answerField(page, "Bob")).toHaveValue("So am I.")
  await still(page)
  const now = (await answerField(page, "Bob").boundingBox())!
  expect(Math.abs(now.y - place.y)).toBeLessThan(2)
  expect(await threads(page).first().textContent()).toContain("Something else entirely.")
})

test("of a thread that is longer than a page can take, the rest stays on Bluesky", async ({ page }) => {
  const id = "food-farming-5"
  // Nobody is listed here with more than fifty posts a day.
  const people = Array.from({ length: 6 }, () => somebody())
  const top = people[0]!.say("Count with me.", id)
  for (let n = 1; n <= 204; n++) people[n % 6]!.reply(`Number ${n}.`, top)
  await page.goto(`/q/${id}#talk`)
  await expect(title(page)).toHaveText("205 posts on Bluesky", { timeout: 20_000 })
  await press(talk(page).getByRole("button", { name: "Show 200 more replies" }))
  await expect(threads(page).getByRole("listitem")).toHaveCount(200)
  await expect(talk(page).getByRole("link", { name: "4 more replies on Bluesky" })).toHaveAttribute("href", postOn(top))
  await expect(talk(page).getByRole("button", { name: /^Show \d+ more/ })).toHaveCount(0)
})

test("while the rest of a thread is on its way the button says so, and if it doesn’t come they hear of it", async ({
  page,
  context,
}) => {
  const id = "wildlife-10"
  const [ann, bob] = [somebody({ name: "Ann" }), somebody({ name: "Bob" })]
  const top = ann.say("Anybody?", id)
  for (let n = 1; n <= 5; n++) bob.reply(`Here, ${n}`, top)
  await holdUp(page, /^\/api\/talk\/[^/]+\/thread$/, 1_500)
  await page.goto(`/q/${id}#talk`)
  const answers = threads(page).getByRole("listitem")
  await expect(answers).toHaveCount(4)
  const more = talk(page).getByRole("button", { name: "Show 1 more reply" })
  await context.setOffline(true)
  await press(more)
  await expect(message(page, "The rest can’t be loaded right now. Try again in a moment.")).toBeVisible()
  // Nothing has changed, and the button is there for the next try.
  await expect(more).toBeEnabled()
  await expect(answers).toHaveCount(4)

  await context.setOffline(false)
  await page.evaluate(() => dispatchEvent(new Event("online")))
  await press(more)
  await expect(more).toBeDisabled()
  await expect(more).toHaveAttribute("aria-busy", "true")
  await expect(answers).toHaveText([/Here, 1/, /Here, 2/, /Here, 3/, /Here, 4/, /Here, 5/])
  await expect(more).toHaveCount(0)
})

test("what somebody has begun to write is still there when the page is loaded again", async ({ page }) => {
  const id = "food-farming-6"
  somebody({ name: "Ann" }).say("What grows where you live?", id)
  await page.goto(`/q/${id}`)
  await field(page).fill("Mostly apples,")
  await press(toAnswer(page, "What grows where you live?"))
  await answerField(page, "Ann").fill("Here it is wine.")
  await page.reload()
  await expect(field(page)).toHaveValue("Mostly apples,")
  // The answer waits where it was begun.
  await expect(answerFields(page)).toHaveCount(0)
  await press(toAnswer(page, "What grows where you live?"))
  await expect(answerField(page, "Ann")).toHaveValue("Here it is wine.")
  await expect(answerField(page, "Ann")).toBeFocused()

  // Elsewhere on the site and back, it is the same.
  await page.getByRole("navigation", { name: "Main" }).getByRole("link", { name: "Topics" }).click()
  await expect(page).toHaveURL("/topics")
  await page.goBack()
  await expect(field(page)).toHaveValue("Mostly apples,")

  // Whoever empties a field has nothing kept any more.
  await press(toAnswer(page, "What grows where you live?"))
  await answerField(page, "Ann").fill("")
  await field(page).fill("")
  const kept = () => page.evaluate(() => Object.keys(sessionStorage).filter((key) => key.startsWith("cohere:say")))
  expect(await kept()).toEqual([])
  await field(page).fill("x")
  expect(await kept()).toEqual([`cohere:say:${id}`])
})

test("in a browser that keeps nothing for the tab, everything but that works as it does", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "wildlife-13"
  const me = await enter(context)
  await allowPosting(me)
  somebody({ name: "Ann" }).say("First of two.", id)
  somebody({ name: "Bob" }).say("Second of two.", id)
  await page.addInitScript(() => {
    const refuse = () => {
      throw new DOMException("The operation is insecure.", "SecurityError")
    }
    Object.defineProperty(window, "sessionStorage", { get: refuse })
  })
  await page.goto(`/q/${id}`)
  const isRefused = () =>
    page.evaluate(() => {
      try {
        return typeof sessionStorage !== "object"
      } catch {
        return true
      }
    })
  expect(await isRefused()).toBe(true)

  // What is half written lasts for as long as the page is open.
  await press(toAnswer(page, "First of two."))
  await answerField(page, "Ann").fill("Half a thought")
  await look(page)
  await press(toAnswer(page, "Second of two."))
  await expect(answerField(page, "Bob")).toBeFocused()
  await look(page)
  await press(toAnswer(page, "First of two."))
  await expect(answerField(page, "Ann")).toBeFocused()
  await expect(answerField(page, "Ann")).toHaveValue("Half a thought")
  // They go on where they stopped.
  await page.keyboard.type(", and the other half.")
  await page.keyboard.press("Control+Enter")
  await expect(post(page, "Half a thought, and the other half.")).toContainText("just now")
  await field(page).fill("Nothing is kept here.")
  await page.keyboard.press("Control+Enter")
  await expect(post(page, "Nothing is kept here.")).toContainText("just now")
  await expect(field(page)).toHaveValue("")
  expect(saidBy(bluesky, me.did)).toEqual(["Half a thought, and the other half.", "Nothing is kept here."])
})

test("one answer is open at a time, and each keeps what was written in it", async ({ page }) => {
  const id = "food-farming-7"
  somebody({ name: "Ann Archer" }).say("First of all.", id)
  somebody({ name: "Bob" }).say("And then this.", id)
  await page.goto(`/q/${id}`)
  const [toAnn, toBob] = [toAnswer(page, "First of all."), toAnswer(page, "And then this.")]
  await expect(toAnn).toHaveAttribute("aria-expanded", "false")
  await press(toAnn)
  await expect(answerField(page, "Ann")).toBeFocused()
  // Escape closes one that is empty, and whoever uses the keys is back on the button that it came from.
  await page.keyboard.press("Escape")
  await expect(answerFields(page)).toHaveCount(0)
  await expect(toAnn).toBeFocused()
  await expect(page).toHaveURL(`/q/${id}`)

  // With something in it, Escape only leaves the field.
  await page.keyboard.press("Enter")
  await expect(answerField(page, "Ann")).toBeFocused()
  await page.keyboard.type("To Ann.")
  await page.keyboard.press("Escape")
  await expect(answerField(page, "Ann")).toBeVisible()
  await expect(answerField(page, "Ann")).not.toBeFocused()
  await expect(page).toHaveURL(`/q/${id}`)

  // Another one takes its place, and what was written in the first is there when they come back to it.
  await press(toBob)
  await expect(answerField(page, "Bob")).toBeFocused()
  await expect(answerFields(page)).toHaveCount(1)
  await expect(toAnn).toHaveAttribute("aria-expanded", "false")
  await answerField(page, "Bob").fill("To Bob.")
  await look(page)
  await press(toAnn)
  await expect(answerField(page, "Ann")).toHaveValue("To Ann.")
  await expect(answerFields(page)).toHaveCount(1)
  await look(page)
  await press(cancel(page))
  await expect(answerFields(page)).toHaveCount(0)
  await expect(toAnn).toBeFocused()
  await look(page)
  await press(toBob)
  await expect(answerField(page, "Bob")).toHaveValue("To Bob.")
  // The button that opened it closes it as well, and has the focus then.
  await look(page)
  await press(toBob)
  await expect(answerFields(page)).toHaveCount(0)
  await expect(toBob).toBeFocused()
})

test("on the page You they take their yes back, and the next post asks for it again", async ({
  page,
  context,
  bluesky,
}) => {
  const id = "food-farming-8"
  const me = await enter(context)
  await page.goto("/you")
  await expect(page.getByText("Posting on Bluesky")).toBeVisible()
  await expect(
    page.getByText("The first time you write a post here, Bluesky asks whether Cohere may post for you."),
  ).toBeVisible()
  const takeBack = page.getByRole("button", { name: "Take it back" })
  await expect(takeBack).toHaveCount(0)

  await allowPosting(me)
  await page.reload()
  await expect(page.getByText("Cohere may write posts for you on Bluesky when you send one from here.")).toBeVisible()
  const revoked = bluesky.revoked.length
  await press(takeBack)
  await expect(message(page, "Taken back. Cohere can’t post for you any more.")).toBeVisible()
  await expect(
    page.getByText("The first time you write a post here, Bluesky asks whether Cohere may post for you."),
  ).toBeVisible()
  await expect(takeBack).toHaveCount(0)
  // The button has gone, and the focus is still with what it was about.
  await expect(page.locator(":focus")).toContainText("Posting on Bluesky")
  // Bluesky has heard of it as well.
  expect(bluesky.revoked.length).toBeGreaterThan(revoked)

  await page.goto(`/q/${id}`)
  await field(page).fill("Am I still allowed?")
  await press(send(page))
  await expect(asks(page)).toBeVisible()
  await expect(fieldBehind(page)).toHaveValue("Am I still allowed?")
  await page.keyboard.press("Escape")
  await expect(field(page)).toBeFocused()
  expect(writtenBy(bluesky, me.did)).toEqual([])
  await expect(title(page)).toHaveText("On Bluesky")
})

test("the page about privacy says what a yes to posting allows, and what is kept", async ({ page }) => {
  await page.goto("/privacy")
  const part = page.getByRole("main")
  await expect(part).toContainText("It gives us no permission to post or read your messages.")
  await expect(part).toContainText("Posting or replying under a question takes a separate yes")
  await expect(part).toContainText(
    "It lets us create posts in your name when you send them from here. We can’t read your messages, and we can’t " +
      "change or delete a post.",
  )
  await expect(part).toContainText(
    "We keep that permission encrypted on our server until you take it back under You, sign out everywhere or delete " +
      "everything.",
  )
  await expect(part).toContainText("It stays there after you delete your Cohere account.")
})

test("what comes with a post is one step away", async ({ page, bluesky }) => {
  const id = "justice-4"
  const ann = somebody({ name: "Ann" })
  const about = ann.say("Look who is here", id, {
    likes: 1234,
    record: { embed: { $type: "app.bsky.embed.images", images: [] } },
  })
  const card = { uri: "https://www.example.com/story", title: "A long story", description: "" }
  ann.say("Read this first", id, { record: { embed: { $type: "app.bsky.embed.external", external: card } } })
  bluesky.post(ann.did, "What do you think?", { quotes: about })
  ann.say("", id)
  await page.goto(`/q/${id}#talk`)
  await expect(title(page)).toHaveText("4 posts on Bluesky")
  const picture = post(page, "Look who is here")
  await expect(picture.getByRole("link", { name: "With a picture" })).toHaveAttribute("href", postOn(about))
  await expect(picture).toContainText("1,234 likes")
  const story = post(page, "Read this first").getByRole("link", { name: "A long story" })
  await expect(story).toHaveAttribute("href", card.uri)
  await expect(story).toContainText("example.com")
  await expect(post(page, "What do you think?").getByRole("link", { name: "Quotes Ann" })).toHaveAttribute(
    "href",
    postOn(about),
  )
  await expect(post(page, "Shared this question.")).toHaveCount(1)
})

test("a list says how many posts there are, and changes while you watch", async ({ page }) => {
  const id = "food-farming-3"
  somebody().say("Mine is about carrots.", id)
  await page.goto("/t/food-farming?show=all")
  const row = question(page, id)
  await expect(row.locator(".meta")).toContainText("1 post on Bluesky")
  const others = (await idsOf(rows(page))).filter((each) => each !== id)
  await expect(question(page, others[0]!).locator(".meta")).not.toContainText("post")
  somebody().say("And mine is about peas.", id)
  await expect(row.locator(".meta")).toContainText("2 posts on Bluesky")
  // An answer has nothing to do with it, and neither shows the other.
  await choose(row, "Disagree")
  await expect(row.locator(".meta")).toContainText("2 posts on Bluesky")

  // An address can lead right to them, although there is much above them that takes a while to come up.
  await page.goto(`/q/${id}#talk`)
  await expect(post(page, "carrots")).toBeVisible()
  await still(page)
  const top = await talk(page).evaluate((it) => it.getBoundingClientRect().top)
  expect(top).toBeGreaterThanOrEqual(0)
  expect(top).toBeLessThan(120)
})

test("whoever reports a post does not see it any more, and it stays for others", async ({ page, browser, bluesky }) => {
  const id = "justice-3"
  somebody().say("You are all fools.", id)
  await page.goto(`/q/${id}`)
  await press(post(page, "You are all fools.").getByRole("button", { name: "Report" }))
  await expect(page.getByRole("alertdialog")).toContainText(".test doesn’t hear of it.")
  await confirm(page, "Report it")
  await expect(message(page, "Thank you. We’ll look at it.")).toBeVisible()
  await expect(post(page, "You are all fools.")).toHaveCount(0)
  await expect(post(page, "You have reported this post.")).toBeVisible()
  await page.reload()
  await expect(post(page, "You have reported this post.")).toBeVisible()

  // Visitors cannot report anything, and nobody reports what they have written themselves.
  const [other, visitor] = [await browser.newPage(), await browser.newPage()]
  const bob = await enter(other.context())
  for (const each of [other, visitor]) {
    await each.goto(`/q/${id}`)
    await expect(post(each, "You are all fools.")).toBeVisible()
  }
  const report = { name: "Report" }
  await expect(post(other, "You are all fools.").getByRole("button", report)).toHaveCount(1)
  await expect(talk(visitor).getByRole("button", report)).toHaveCount(0)
  bluesky.post(bob.did, "Not me.", { link: pageOf(id) })
  await expect(post(other, "Not me.")).toBeVisible()
  await expect(post(other, "Not me.").getByRole("button", report)).toHaveCount(0)
  await Promise.all([other.close(), visitor.close()])
})

test("older ones come when you ask for them", async ({ page }) => {
  const id = "energy-2"
  const ann = somebody()
  const now = Date.now()
  for (let n = 1; n <= 18; n++) ann.say(`Number ${n} says so.`, id, { at: now - n * 60_000 })
  await page.goto(`/q/${id}#talk`)
  await expect(title(page)).toHaveText("18 posts on Bluesky")
  await expect(threads(page)).toHaveCount(15)
  await press(page.getByRole("button", { name: "Show older ones" }))
  await expect(threads(page)).toHaveCount(18)
  await expect(threads(page).first()).toContainText("Number 1 says so.")
  await expect(threads(page).last()).toContainText("Number 18 says so.")
  await expect(page.getByRole("button", { name: "Show older ones" })).toHaveCount(0)
})

test("some posts are only for people who are signed in, and visitors hear of that", async ({
  page,
  browser,
  bluesky,
}) => {
  const id = "energy-4"
  const ann = newDid()
  bluesky.people.push({ did: ann, handle: handleOf(ann), labels: [{ src: ann, val: "!no-unauthenticated" }] })
  bluesky.post(ann, "Only among us.", { link: pageOf(id) })
  const visitor = await browser.newPage()
  await page.goto(`/q/${id}#talk`)
  await visitor.goto(`/q/${id}#talk`)
  await expect(post(page, "Only among us.")).toBeVisible()
  await expect(talk(visitor)).toContainText("Some people only show their posts to whoever is signed in.")
  await expect(talk(visitor)).not.toContainText("Only among us.")
  await expect(talk(page)).not.toContainText("Some people only show their posts")
  await press(talk(visitor).getByRole("button", { name: "Sign in with Bluesky" }))
  await expect(visitor.getByRole("dialog", { name: "Sign in to Cohere" })).toBeVisible()
  await visitor.close()
})

test("while Bluesky doesn’t answer, the field is there all the same, and then the posts come by themselves", async ({
  page,
  bluesky,
}) => {
  const id = "food-farming-9"
  bluesky.trouble = (what) => (what.includes("getPosts") ? 500 : undefined)
  try {
    somebody().say("Hello?", id)
    await page.goto(`/q/${id}`)
    await expect(field(page)).toBeVisible()
  } finally {
    bluesky.trouble = null
  }
  await expect(post(page, "Hello?")).toBeVisible({ timeout: 20_000 })
})

test("whatever people write, the page stays as wide as the screen", async ({ page }) => {
  const id = "wildlife-4"
  const ann = somebody({ name: "w".repeat(64) })
  const long = `https://example.com/${"a-very-long-address/".repeat(12)}`
  const card = { uri: long, title: "w".repeat(5_000), description: "" }
  const first = ann.say("w".repeat(300), id)
  ann.say(long, id, { record: { embed: { $type: "app.bsky.embed.external", external: card } } })
  ann.say(`${"👨‍👩‍👧‍👦".repeat(40)}\n\n${"很长的句子".repeat(40)}`, id)
  ann.reply("w".repeat(300), first)
  for (const width of [page.viewportSize()!.width, 206]) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(`/q/${id}#talk`)
    await expect(talk(page).getByRole("article")).toHaveCount(4)
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    // Nor does the name of a page take up all of this one.
    expect((await talk(page).locator(".post-link").boundingBox())!.height).toBeLessThan(140)
    const cut = await talk(page).evaluate((section) =>
      [...section.querySelectorAll("button, a, time, li, p")]
        .filter((it) => {
          const { left, right, width } = it.getBoundingClientRect()
          return width > 0 && (left < -1 || right > innerWidth + 1)
        })
        .map((it) => it.outerHTML.slice(0, 90)),
    )
    expect(cut).toEqual([])
  }
})

test("whatever people write here themselves, with letters of any size, it stays as wide as the screen", async ({
  page,
  isMobile,
}) => {
  const id = "food-farming-10"
  const name = "w".repeat(64)
  const ann = somebody({ name })
  const first = ann.say("Say it in one word.", id)
  const second = ann.reply("w".repeat(300), first)
  const third = ann.reply("One step further in.", second)
  ann.reply("And as far in as it goes.", third)
  const long = `${"w".repeat(140)}\nhttps://example.com/${"a-very-long-address/".repeat(6)}`
  const usual = page.viewportSize()!.width
  // As it comes, then zoomed in to 200% on a small screen, then with letters of twice the size.
  const sizes = [
    [usual, 100],
    [206, 100],
    [usual, 200],
  ] as const
  for (const [round, [width, letters]] of sizes.entries()) {
    await page.setViewportSize({ width, height: 760 })
    // Each time the page begins anew, and going to the address that it is at already would not load it again.
    if (round === 0) await page.goto(`/q/${id}#talk`)
    else await page.reload()
    if (letters !== 100) await page.addStyleTag({ content: `html { font-size: ${letters}% }` })
    await expect(talk(page).getByRole("article")).toHaveCount(4)
    await expect(answerFields(page)).toHaveCount(0)
    await field(page).fill(long)
    await press(toAnswer(page, "And as far in as it goes."))
    await answerField(page, name).fill(long)
    await still(page)
    expect(await tooWide(page)).toBeLessThanOrEqual(0)
    expect(await cutOff(talk(page))).toEqual([])
    // An answer three steps in still has more than half of the room for its words, on the narrowest screen as well.
    const [whole, deepest] = await Promise.all(
      [post(page, "Say it in one word."), post(page, "And as far in as it goes.")].map(
        async (each) => (await each.locator(".post-words").boundingBox())!.width,
      ),
    )
    expect(deepest! / whole!).toBeGreaterThan(0.5)
    if (isMobile && letters === 100 && width === usual) {
      // An iPhone zooms in on a field with smaller letters than this, and a finger needs this much of a button.
      for (const each of [field(page), answerField(page, name)])
        expect(Number.parseFloat(await each.evaluate((it) => getComputedStyle(it).fontSize))).toBeGreaterThanOrEqual(16)
      for (const each of [send(page), sendAnswer(page), cancel(page)])
        expect((await each.boundingBox())!.height).toBeGreaterThanOrEqual(44)
    }

    // What Cohere says before Bluesky asks fits as well.
    await press(send(page))
    await expect(asks(page)).toBeVisible()
    await still(page)
    expect(await tooWide(page)).toBeLessThanOrEqual(0)
    expect(await cutOff(asks(page))).toEqual([])
    const card = (await asks(page).boundingBox())!
    expect(card.x).toBeGreaterThanOrEqual(0)
    expect(card.x + card.width).toBeLessThanOrEqual(width)
    await page.keyboard.press("Escape")
    await expect(asks(page)).toHaveCount(0)
  }
})

test("whoever asked for less motion gets none when a field comes up and when a post arrives", async ({ page }) => {
  const id = "food-farming-11"
  somebody({ name: "Ann" }).say("Does anything move here?", id)
  await page.emulateMedia({ reducedMotion: "reduce" })
  await page.goto(`/q/${id}`)
  await expect(post(page, "Does anything move here?")).toBeVisible()
  await still(page)
  // What moves is collected at once, before any of it is over: now, and whenever something comes or goes.
  await page.evaluate(() => {
    const moves = ["transform", "translate", "scale", "rotate", "clipPath", "opacity", "top", "left", "width", "height"]
    const moving = (): string[] =>
      document
        .getAnimations()
        .map(({ effect }) => effect as KeyframeEffect)
        .filter((effect) => Number(effect.getComputedTiming().duration) > 1)
        .flatMap((effect) => effect.getKeyframes().flatMap((frame) => Object.keys(frame)))
        .filter((property) => moves.includes(property))
    const seen: string[] = []
    Object.assign(window, { seen })
    const note = () => void seen.push(...moving())
    new MutationObserver(() => {
      note()
      requestAnimationFrame(note)
    }).observe(document.querySelector("#talk")!, { childList: true, subtree: true })
  })
  await press(toAnswer(page, "Does anything move here?"))
  await expect(answerField(page, "Ann")).toBeFocused()
  await answerField(page, "Ann").fill("Not for me.")
  somebody().say("Nor for me.", id)
  await expect(post(page, "Nor for me.")).toBeVisible()
  await press(cancel(page))
  await expect(answerFields(page)).toHaveCount(0)
  expect(await page.evaluate(() => (window as unknown as { seen: string[] }).seen)).toEqual([])
})

test("in a page that the browser translates, posts come and go all the same", async ({ page, bluesky }) => {
  const id = "ai-jobs-5"
  await translate(page)
  await page.goto(`/q/${id}`)
  const first = somebody().say("Said once.", id, { likes: 1 })
  await expect(post(page, "Said once.")).toContainText("just now")
  await expect(title(page)).toHaveText("1 post on Bluesky")
  somebody().say("Said by somebody else.", id)
  await expect(title(page)).toHaveText("2 posts on Bluesky")
  bluesky.edit(first, "Said differently.", { link: pageOf(id) })
  bluesky.remove(somebody().say("Never mind", id))
  await page.reload()
  await expect(post(page, "Said differently.")).toBeVisible()
  bluesky.remove(first)
  await expect(title(page)).toHaveText("1 post on Bluesky")
  await expect(post(page, "Said by somebody else.")).toBeVisible()
  await expect(post(page, "Said differently.")).toHaveCount(0)
})

test.describe("with a keyboard", () => {
  test.skip(({ isMobile }) => isMobile, "phones have none")

  test("T leads to the field, and no letter that is typed there does anything else", async ({ page }) => {
    await page.goto("/t/free-speech")
    await rows(page).first().waitFor()
    const [, second] = (await idsOf(rows(page))) as [string, string]
    await page.keyboard.press("j")
    await page.keyboard.press("t")
    await expect(page).toHaveURL(`/q/${second}#talk`)
    await expect(field(page)).toBeFocused()
    // With nothing in it, Escape leads back to the list, as from anywhere else on the page.
    await page.keyboard.press("Escape")
    await expect(page).toHaveURL("/t/free-speech")
    await expect(question(page, second)).toHaveAttribute("data-current")

    // On its own page it is only a little further down.
    await page.keyboard.press("o")
    await expect(page).toHaveURL(`/q/${second}`)
    await page.keyboard.press("t")
    await expect(field(page)).toBeFocused()
    await expect(field(page)).toBeInViewport()

    // Every key that means something to the page is a letter like any other here.
    const here = page.url()
    const letters = "asdwrimtzjkoc/?gqgt AS"
    await page.keyboard.type(letters)
    await page.keyboard.press("Backspace")
    await page.keyboard.press("Enter")
    await page.keyboard.type("x")
    await expect(field(page)).toHaveValue(`${letters.slice(0, -1)}\nx`)
    await expect(field(page)).toBeFocused()
    expect(page.url()).toBe(here)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(page.getByRole("main").locator("[aria-pressed=true]")).toHaveCount(0)
    // Because there is something in it, Escape only leaves the field. Then the keys are the page's again.
    await page.keyboard.press("Escape")
    await expect(field(page)).not.toBeFocused()
    expect(page.url()).toBe(here)
    await page.keyboard.press("?")
    await expect(page.getByRole("dialog", { name: "Keyboard shortcuts" })).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(page.getByRole("dialog")).toHaveCount(0)
    expect(page.url()).toBe(here)
    await page.keyboard.press("t")
    await expect(field(page)).toBeFocused()
    await expect(field(page)).toHaveValue(`${letters.slice(0, -1)}\nx`)
  })

  test("J and K go from post to post, R answers the one you are on, and Escape goes back a step at a time", async ({
    page,
    context,
    bluesky,
  }) => {
    const id = "free-speech-9"
    await allowPosting(await enter(context))
    const ann = somebody({ name: "Ann" })
    const older = ann.say("The first of all.", id, { at: Date.now() - 60_000 })
    ann.reply("A step further in.", older)
    somebody({ name: "Bob" }).say("The newest of all.", id)
    await page.goto(`/q/${id}`)
    await expect(post(page, "A step further in.")).toBeVisible()
    const isOn = (text: string) => expect(post(page, text)).toBeFocused()

    // Out of the field with nothing in it, into what others have said.
    await page.keyboard.press("t")
    await expect(field(page)).toBeFocused()
    await page.keyboard.press("ArrowDown")
    await isOn("The newest of all.")
    await page.keyboard.press("j")
    await isOn("The first of all.")
    await page.keyboard.press("j")
    await isOn("A step further in.")
    await page.keyboard.press("k")
    await isOn("The first of all.")
    // Before the first one is the field.
    await page.keyboard.press("k")
    await page.keyboard.press("k")
    await expect(field(page)).toBeFocused()
    await page.keyboard.press("ArrowDown")

    // Elsewhere, R is for coming back to a question. Here it answers, and says so on the button.
    await page.keyboard.press("j")
    await expect(toAnswer(page, "The first of all.").locator("kbd")).toBeVisible()
    await expect(toAnswer(page, "The newest of all.").locator("kbd")).toBeHidden()
    await page.keyboard.press("r")
    await expect(answerField(page, "Ann")).toBeFocused()
    await page.keyboard.type("Jr!")
    // With something in the field, Escape leads to the post that it answers, and R back into the same field.
    await page.keyboard.press("Escape")
    await isOn("The first of all.")
    await page.keyboard.press("r")
    await expect(answerField(page, "Ann")).toBeFocused()
    await expect(answerField(page, "Ann")).toHaveValue("Jr!")
    await page.keyboard.press("Control+Enter")
    await isOn("Jr!")
    expect(bluesky.written.filter(({ record }) => record.text === "Jr!")).toHaveLength(1)
    await page.keyboard.press("k")
    await isOn("A step further in.")

    // The first Escape goes back to the question, and only the next one leaves it.
    await page.keyboard.press("Escape")
    await expect(page.getByRole("heading", { level: 1 })).toBeFocused()
    await expect(page).toHaveURL(`/q/${id}`)
    await page.keyboard.press("Escape")
    await expect(page).not.toHaveURL(`/q/${id}`)
  })

  test("O opens the post you are on, and Enter answers it", async ({ page, context }) => {
    const id = "free-speech-8"
    const uri = somebody({ name: "Ann" }).say("Look at this over there.", id)
    await context.route("https://bsky.app/**", (route) => route.fulfill({ body: "Bluesky" }))
    await page.goto(`/q/${id}`)
    await expect(post(page, "Look at this over there.")).toBeVisible()
    await page.keyboard.press("t")
    await page.keyboard.press("ArrowDown")
    const [opened] = await Promise.all([context.waitForEvent("page"), page.keyboard.press("o")])
    await expect(opened).toHaveURL(postOn(uri))
    await opened.close()
    await page.keyboard.press("Enter")
    await expect(answerField(page, "Ann")).toBeFocused()
  })

  test("the list of keys names the way to the field, and the keys that send a post", async ({ page }) => {
    await page.goto("/t/free-speech")
    await rows(page).first().waitFor()
    await page.keyboard.press("?")
    const list = page.getByRole("dialog", { name: "Keyboard shortcuts" })
    const keysFor = (does: string) => list.locator("dl > div").filter({ hasText: does }).locator("kbd")
    await expect(keysFor("Talk about it")).toHaveText(["T"])
    // Cmd on a Mac, and Ctrl everywhere else.
    await expect(keysFor("Send your post")).toHaveText([/^(⌘|Ctrl)$/, "↵"])
  })

  test("what Cohere says before Bluesky asks holds the focus until it is answered", async ({ page }) => {
    const id = "wildlife-14"
    await page.goto(`/q/${id}`)
    await field(page).fill("Before I go on.")
    await page.keyboard.press("Control+Enter")
    await expect(asks(page).getByRole("button", { name: "Continue at Bluesky" })).toBeFocused()
    // Everything in it can be reached with the keys, and nothing behind it.
    const reached = new Set<string>()
    for (let times = 0; times < 6; times++) {
      await page.keyboard.press("Tab")
      expect(await asks(page).evaluate((it) => it.contains(document.activeElement))).toBe(true)
      reached.add(await page.evaluate(() => document.activeElement?.textContent ?? ""))
    }
    expect([...reached].sort()).toEqual(["Continue at Bluesky", "Not now", "Write it on Bluesky instead"])
    await page.keyboard.press("Escape")
    await expect(asks(page)).toHaveCount(0)
    await expect(field(page)).toBeFocused()
    await expect(field(page)).toHaveValue("Before I go on.")
  })
})

test.describe("with a finger", () => {
  test.skip(({ isMobile }) => !isMobile, "this is for phones")

  test("the sheet of a question that nobody has talked about leads to the field", async ({ page }) => {
    await page.goto("/t/water")
    await still(page)
    const [, second] = (await idsOf(rows(page))) as [string, string]
    await reach(question(page, second))
    await press(question(page, second).getByRole("button", { name: "Background" }))
    const on = page.getByRole("dialog").getByRole("link", { name: "Talk about it" })
    await expect(on).toHaveAttribute("href", `/q/${second}#talk`)
    await look(page)
    await press(on)
    await expect(page).toHaveURL(`/q/${second}#talk`)
    await expect(page.getByRole("dialog")).toHaveCount(0)
    await expect(field(page)).toBeFocused()
    await expect(field(page)).toBeInViewport()
  })
})

test.describe("for a visitor", () => {
  test.use({ visitor: true })
  // They go to Bluesky twice, and every time a page has to load.
  test.describe.configure({ timeout: 120_000 })

  test("what a visitor writes is still there after signing in, and after saying yes to posting", async ({
    page,
    bluesky,
  }) => {
    const id = "energy-11"
    const did = newDid()
    const handle = handleOf(did)
    bluesky.people.push({ did, handle })
    await page.goto(`/q/${id}`)
    const text = "I am new here, and this is what I think."
    await field(page).fill(text)
    await press(send(page))
    const sheet = page.getByRole("dialog", { name: "Sign in to post" })
    await expect(sheet).toContainText(
      "Your draft will be here when you get back. You choose whether to post it publicly on Bluesky.",
    )
    await look(page)
    await press(sheet.getByRole("button", { name: "Type your handle" }))
    await sheet.getByLabel("Your Bluesky handle").fill(handle)
    await page.keyboard.press("Enter")
    const begun = await beginnings(page)
    await page.getByRole("button", { name: `Authorize as ${handle}` }).click()
    await expect(message(page, `Signed in as @${handle}`)).toBeVisible()
    await expect(page).toHaveURL(`/q/${id}#talk`)
    await expect(field(page)).toHaveValue(text)
    await expect(field(page)).toBeFocused()
    expect(await begun()).toEqual(["TEXTAREA"])
    // Signing in was not a yes to posting, and nothing has gone out.
    expect(writtenBy(bluesky, did)).toEqual([])
    await expect(title(page)).toHaveText("On Bluesky")

    await press(send(page))
    await allow(page, did)
    await expect(message(page, "Bluesky said yes. You can post from here now.")).toBeVisible()
    await expect(field(page)).toHaveValue(text)
    await expect(field(page)).toBeFocused()
    expect(writtenBy(bluesky, did)).toEqual([])
    await press(send(page))
    await expect(post(page, text)).toContainText("just now")
    await expect(field(page)).toHaveValue("")
    expect(saidBy(bluesky, did)).toEqual([text])
  })

  test("an answer that a visitor writes is open again after signing in, with what they wrote", async ({
    page,
    bluesky,
  }) => {
    const id = "wildlife-11"
    const did = newDid()
    const handle = handleOf(did)
    bluesky.people.push({ did, handle })
    somebody({ name: "Ann" }).say("Does anybody new want to say something?", id)
    await page.goto(`/q/${id}`)
    await press(toAnswer(page, "Does anybody new want to say something?"))
    const text = "I do."
    await answerField(page, "Ann").fill(text)
    await press(sendAnswer(page))
    const sheet = page.getByRole("dialog", { name: "Sign in to reply" })
    await expect(sheet).toContainText("You choose whether to post it publicly on Bluesky.")
    await look(page)
    await press(sheet.getByRole("button", { name: "Type your handle" }))
    await sheet.getByLabel("Your Bluesky handle").fill(handle)
    await page.keyboard.press("Enter")
    await page.getByRole("button", { name: `Authorize as ${handle}` }).click()
    await expect(message(page, `Signed in as @${handle}`)).toBeVisible()
    await expect(answerField(page, "Ann")).toHaveValue(text)
    await expect(answerField(page, "Ann")).toBeFocused()
    // Signing in sends nothing, and it was not a yes to posting either.
    expect(writtenBy(bluesky, did)).toEqual([])
    await press(sendAnswer(page))
    await expect(asks(page)).toBeVisible()
  })

  test("the page You says nothing about posting to somebody who is not signed in", async ({ page }) => {
    await page.goto("/you")
    await expect(page.getByText("See where you stand")).toBeVisible()
    await expect(page.getByText("Posting on Bluesky")).toHaveCount(0)
  })
})

test.describe("where nobody can post from here", () => {
  test.beforeEach(({ context }) => postingOff(context))

  test("what people post about a question on Bluesky is on its page at once", async ({ page, browser, bluesky }) => {
    const id = "justice-2"
    const visitor = await browser.newPage()
    await postingOff(visitor)
    for (const each of [page, visitor]) {
      await each.goto(`/q/${id}`)
      await expect(title(each)).toHaveText("On Bluesky")
      await expect(talk(each)).toContainText("Direct posting is off. You can review your draft on Bluesky.")
      await expect(field(each)).toBeVisible()
      await expect(send(each)).toHaveCount(0)
      await expect(continueOnBluesky(each)).toHaveAttribute("href", composerFor(id))
      await expect(continueOnBluesky(each)).toHaveAttribute("target", "_blank")
      await expect(continueOnBluesky(each)).toHaveAttribute("rel", "nofollow ugc noopener noreferrer")
    }
    const elsewhere = await opened(page)
    // On Bluesky the link counts towards the limit. Posts sent here use a card.
    await field(page).fill("x".repeat(300 - pageOf(id).length - 2))
    await expect(counter(page)).toHaveText("0 characters left")
    const draft = "One more thing. 🍃"
    await field(page).fill(draft)
    await page.keyboard.press("Control+Enter")
    await expect(continueOnBluesky(page)).toHaveAttribute("href", composerFor(id, draft))
    await expect(field(page)).toHaveValue(draft)
    expect(await elsewhere()).toEqual([])

    // Nobody has to load the page again to see it, and nobody has to sign in.
    const bob = somebody({ name: "Bob Builder" })
    const first = bob.say("I have thought about this for years.\n\nIt never gets easier.", id)
    for (const each of [page, visitor]) {
      await expect(title(each)).toHaveText("1 post on Bluesky")
      await expect(post(each, "I have thought about this for years.")).toContainText("just now")
      // Whoever is here already does not need the way to here.
      await expect(talk(each)).not.toContainText(new URL(pageOf(id)).host)
      await expect(talk(each)).not.toContainText("A question")
    }
    await expect(field(page)).toHaveValue(draft)
    await expect(talk(page)).not.toContainText("Nobody has yet.")
    const theirs = post(page, "I have thought about this for years.")
    await expect(theirs.getByRole("link", { name: "Reply to Bob Builder on Bluesky" })).toHaveAttribute(
      "href",
      postOn(first),
    )

    // What somebody replies there comes along, and that person has never been here.
    const carol = newDid()
    bluesky.people.push({ did: carol, handle: handleOf(carol), follows: [] })
    const second = bluesky.post(carol, "Same here!", { answers: first })
    await expect(title(page)).toHaveText("2 posts on Bluesky")
    await expect(threads(page)).toHaveCount(1)
    const reply = threads(page).getByRole("list", { name: "Replies" }).getByRole("listitem")
    await expect(reply).toContainText("Same here!")

    // A name leads to the page of whoever has one here. Everybody else is on Bluesky.
    const [name, stranger] = ["Bob Builder", handleOf(carol)]
    await expect(theirs.getByRole("link", { name, exact: true })).toHaveAttribute("href", `/u/${bob.did}`)
    await expect(reply.getByRole("link", { name: stranger, exact: true })).toHaveAttribute("href", profileOn(carol))
    await expect(talk(visitor).getByRole("link", { name, exact: true })).toHaveAttribute("href", profileOn(bob.did))

    // Whatever they delete there is gone here as well.
    bluesky.remove(second)
    await expect(title(visitor)).toHaveText("1 post on Bluesky")
    await expect(reply).toHaveCount(0)
    bluesky.remove(first)
    for (const each of [page, visitor]) {
      await expect(title(each)).toHaveText("On Bluesky")
      await expect(threads(each)).toHaveCount(0)
    }
    await visitor.close()
  })

  test("a long thread opens in place all the same, and an answer is written over there", async ({ page }) => {
    const id = "food-farming-13"
    const [ann, bob] = [somebody({ name: "Ann" }), somebody({ name: "Bob" })]
    const top = ann.say("Who else?", id)
    const replies = [1, 2, 3, 4, 5, 6].map((n) => bob.reply(`Me, ${n}`, top))
    const within = ann.reply("You too?", replies[0]!)
    await page.goto(`/q/${id}#talk`)
    await expect(title(page)).toHaveText("8 posts on Bluesky")
    await press(talk(page).getByRole("button", { name: "Show 3 more replies" }))
    await expect(talk(page).getByRole("article")).toHaveCount(8)
    // Each is below the post that it answers.
    expect(await depthOf(post(page, "You too?"))).toBe(2)
    expect(await depthOf(post(page, "Me, 2"))).toBe(1)
    await expect(post(page, "You too?").getByRole("link", { name: "Reply to Ann on Bluesky" })).toHaveAttribute(
      "href",
      postOn(within),
    )
    await expect(talk(page).getByRole("button", { name: /^Reply/ })).toHaveCount(0)
    await expect(answerFields(page)).toHaveCount(0)
    await expect(field(page)).toBeVisible()
  })

  test("while Bluesky doesn’t answer it says so, and then it goes on by itself", async ({ page, bluesky }) => {
    const id = "energy-5"
    bluesky.trouble = (what) => (what.includes("getPosts") ? 500 : undefined)
    try {
      somebody().say("Hello?", id)
      await page.goto(`/q/${id}`)
      await expect(continueOnBluesky(page)).toBeVisible()
    } finally {
      bluesky.trouble = null
    }
    await expect(post(page, "Hello?")).toBeVisible({ timeout: 20_000 })
  })

  test("an address that claims a yes from Bluesky says nothing here", async ({ page }) => {
    const id = "food-farming-2"
    await page.goto(`/q/${id}?posting=ready`)
    await expect(page).toHaveURL(`/q/${id}#talk`)
    await expect(field(page)).toBeFocused()
    // Whatever it would have said, it would have said by now.
    await page.waitForTimeout(1_000)
    await expect(page.getByRole("status")).toHaveText("")
    await expect(send(page)).toHaveCount(0)
    await expect(continueOnBluesky(page)).toHaveAttribute("href", composerFor(id))
  })

  test("the pages You and Privacy say nothing about it", async ({ page }) => {
    await page.goto("/you")
    await expect(page.getByRole("heading", { name: "Settings" })).toBeVisible()
    await expect(page.getByText("Move on after each answer")).toBeVisible()
    await expect(page.getByText("Posting on Bluesky")).toHaveCount(0)
    await page.goto("/privacy")
    await expect(page.getByRole("main")).toContainText("It gives us no permission to post or read your messages.")
    await expect(page.getByRole("main")).not.toContainText("What happens if I post under a question?")
    await expect(page.getByRole("main")).not.toContainText("a separate yes")
  })

  test.describe("with a keyboard", () => {
    test.skip(({ isMobile }) => isMobile, "phones have none")

    test("T opens the field even when direct posting is off, and Escape returns to the list", async ({ page }) => {
      await page.goto("/t/women-men")
      await rows(page).first().waitFor()
      const [, second] = (await idsOf(rows(page))) as [string, string]
      await page.keyboard.press("j")
      await page.keyboard.press("t")
      await expect(page).toHaveURL(`/q/${second}#talk`)
      await expect(field(page)).toBeFocused()
      await page.keyboard.press("Escape")
      await expect(page).toHaveURL("/t/women-men")
      await expect(question(page, second)).toHaveAttribute("data-current")

      // On its own page it is only a little further down.
      await page.keyboard.press("o")
      await expect(page).toHaveURL(`/q/${second}`)
      await page.keyboard.press("t")
      await expect(field(page)).toBeFocused()
      await expect(field(page)).toBeInViewport()
      await page.keyboard.type("I wonder whether")
      await expect(continueOnBluesky(page)).toHaveAttribute("href", composerFor(second, "I wonder whether"))
      await page.keyboard.press("Escape")
      await expect(field(page)).not.toBeFocused()

      // The list of keys names it, and no keys for what is not there.
      await page.keyboard.press("?")
      const list = page.getByRole("dialog", { name: "Keyboard shortcuts" })
      await expect(list.locator("dl > div").filter({ hasText: "Talk about it" }).locator("kbd")).toHaveText(["T"])
      await expect(list).not.toContainText("Send your post")
    })
  })

  test.describe("with a finger", () => {
    test.skip(({ isMobile }) => !isMobile, "this is for phones")

    test("the sheet leads to the field even when direct posting is off", async ({ page }) => {
      await page.goto("/t/water")
      await still(page)
      const [, , third] = (await idsOf(rows(page))) as [string, string, string]
      await reach(question(page, third))
      await press(question(page, third).getByRole("button", { name: "Background" }))
      const on = page.getByRole("dialog").getByRole("link", { name: "Talk about it" })
      await expect(on).toHaveAttribute("href", `/q/${third}#talk`)
      await press(on)
      await expect(page).toHaveURL(`/q/${third}#talk`)
      await expect(field(page)).toBeFocused()
      await expect(field(page)).toBeInViewport()
      await expect(continueOnBluesky(page)).toHaveAttribute("href", composerFor(third))
    })
  })
})

import { expect, type Locator, type Page } from "@playwright/test"
import { handleOf, newDid } from "../tests/helpers.ts"
import {
  choose,
  enter,
  idsOf,
  look,
  pageOf,
  press,
  question,
  rows,
  somebody,
  still,
  test,
  translate,
} from "./helpers.ts"

// What people say about a question on Bluesky. Each test keeps to a question of its own.

const talk = (page: Page): Locator => page.getByRole("region", { name: /on Bluesky$/i })
const title = (page: Page): Locator => talk(page).getByRole("heading", { level: 2 })
const post = (page: Page, text: string | RegExp): Locator => talk(page).getByRole("article").filter({ hasText: text })
const threads = (page: Page): Locator => talk(page).locator(".thread")
const begin = (page: Page): Locator => talk(page).getByRole("link", { name: "Talk about it on Bluesky" })
const message = (page: Page, text: string): Locator => page.getByRole("status").filter({ hasText: text })
/** Where something is on Bluesky. */
const profileOn = (did: string) => `https://bsky.app/profile/${did}`
const postOn = (uri: string) => `${profileOn(uri.split("/")[2]!)}/post/${uri.split("/").at(-1)}`

/** Says yes to something, but reads it first. */
async function confirm(page: Page, name: string): Promise<void> {
  const yes = page.getByRole("alertdialog").getByRole("button", { name })
  await expect(yes).toBeVisible()
  await look(page)
  await press(yes)
}

test("what people post about a question on Bluesky is on its page at once", async ({ page, browser, bluesky }) => {
  const id = "justice-2"
  const visitor = await browser.newPage()
  for (const each of [page, visitor]) {
    await each.goto(`/q/${id}`)
    await expect(title(each)).toHaveText("On Bluesky")
    await expect(talk(each)).toContainText(
      "Nobody has yet. Your post shows up here, as long as you leave the link in it.",
    )
  }
  const words = `${pageOf(id)}\n\n`
  await expect(begin(page)).toHaveAttribute("href", `https://bsky.app/intent/compose?text=${encodeURIComponent(words)}`)
  await expect(begin(page)).toHaveAttribute("target", "_blank")
  await expect(begin(page)).toHaveAttribute("rel", "nofollow ugc noopener noreferrer")

  // Nobody has to load the page again to see it, and nobody has to sign in.
  const bob = somebody({ name: "Bob Builder" })
  const first = bob.say("I have thought about this for years.\n\nIt never gets easier.", id)
  for (const each of [page, visitor]) {
    await expect(title(each)).toHaveText("1 post on Bluesky")
    await expect(post(each, "I have thought about this for years.")).toContainText("just now")
    // Whoever is here already does not need the way to here.
    await expect(talk(each)).not.toContainText(new URL(words).host)
    await expect(talk(each)).not.toContainText("A question")
  }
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

test("a long thread goes on over there", async ({ page }) => {
  const id = "energy-3"
  const [ann, bob] = [somebody(), somebody()]
  const top = ann.say("Who else?", id)
  for (let n = 1; n <= 6; n++) bob.reply(`Me, ${n}`, top)
  await page.goto(`/q/${id}#talk`)
  await expect(title(page)).toHaveText("7 posts on Bluesky")
  await expect(threads(page).getByRole("listitem")).toHaveText([/Me, 1/, /Me, 2/, /Me, 3/, /Me, 4/])
  await expect(talk(page).getByRole("link", { name: "2 more replies on Bluesky" })).toHaveAttribute("href", postOn(top))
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

test("while Bluesky doesn’t answer it says so, and then it goes on by itself", async ({ page, bluesky }) => {
  const id = "energy-5"
  bluesky.trouble = (what) => (what.includes("getPosts") ? 500 : undefined)
  try {
    somebody().say("Hello?", id)
    await page.goto(`/q/${id}`)
    await expect(begin(page)).toBeVisible()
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

  test("T leads to the way to Bluesky, and from there back to the list", async ({ page }) => {
    await page.goto("/t/women-men")
    await rows(page).first().waitFor()
    const [, second] = (await idsOf(rows(page))) as [string, string]
    await page.keyboard.press("j")
    await page.keyboard.press("t")
    await expect(page).toHaveURL(`/q/${second}#talk`)
    await expect(begin(page)).toBeFocused()
    await page.keyboard.press("Escape")
    await expect(page).toHaveURL("/t/women-men")
    await expect(question(page, second)).toHaveAttribute("data-current")

    // On its own page it is only a little further down.
    await page.keyboard.press("o")
    await expect(page).toHaveURL(`/q/${second}`)
    await page.keyboard.press("t")
    await expect(begin(page)).toBeFocused()
    await expect(begin(page)).toBeInViewport()
  })
})

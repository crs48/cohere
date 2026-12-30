import { expect, type Locator, type Page } from "@playwright/test"
import { button, enter, idsOf, look, question, REVIEW_KEY, review, rows, somebody, tally, test } from "./helpers.ts"

// What people ask waits for an owner. Each test keeps to a topic of its own here as well.

/** Goes through the form, and stays on the page of the new question. */
async function ask(page: Page, text: string, topic: string): Promise<string> {
  await page.goto(`/ask?topic=${topic}`)
  await expect(page.getByText("We read every question before others get to see it.")).toBeVisible()
  await page.getByLabel("Your question").fill(text)
  await page.getByRole("button", { name: "Send it in" }).click()
  await expect(page.getByText("In review")).toBeVisible()
  return page.url().split("/q/")[1]!
}

/** The owners' page, on a device that has never seen the key. */
async function open(page: Page): Promise<void> {
  await page.goto("/review")
  await page.getByLabel("Key").fill(REVIEW_KEY)
  await page.getByRole("button", { name: "Open" }).click()
  await expect(title(page)).toHaveText("To review")
}

const title = (page: Page): Locator => page.getByRole("heading", { level: 1 })
const card = (page: Page, text: string): Locator => page.getByRole("form", { name: text })
const message = (page: Page, text: string): Locator => page.getByRole("status").filter({ hasText: text })

/** Says yes to what cannot be undone, but reads it first. A click right away may only be the second half of the last. */
async function confirm(page: Page, name: string): Promise<void> {
  const yes = page.getByRole("alertdialog").getByRole("button", { name })
  await expect(yes).toBeVisible()
  await look(page)
  await yes.click()
}

test("a question waits until an owner has read it, and may get better words", async ({ page, browser }, testInfo) => {
  const { name } = testInfo.project
  const text = `a phone (${name}) has to last for ten years!!`
  const better = `A ${name} phone should last ten years.`
  const id = await ask(page, text, "home-habits")
  await expect(page.getByText("Only you can see this question for now.")).toBeVisible()
  await expect(page.getByRole("button", { name: "Share this question" })).toHaveCount(0)
  const mine = page.getByRole("article")
  await button(mine, "Agree").click()
  await expect(button(mine, "Agree")).toHaveAttribute("aria-pressed", "true")

  const other = await browser.newPage()
  await other.goto(`/q/${id}`)
  await expect(title(other)).toHaveText("This question isn’t here")

  const owner = await browser.newPage()
  await open(owner)
  const field = card(owner, text).getByLabel("Question")
  await field.fill(better.padEnd(150, "?"))
  await expect(card(owner, text)).toContainText("10 characters too many")
  await card(owner, text).getByRole("button", { name: "Publish" }).click()
  await expect(card(owner, text).getByRole("alert")).toHaveText("A question can have at most 140 characters.")
  await field.fill(better)
  await card(owner, text).getByLabel("Topic").selectOption({ label: "Hot takes" })
  // Two taps are no more than one.
  await card(owner, text).getByRole("button", { name: "Publish" }).dblclick()
  await expect(message(owner, "It’s live.")).toBeVisible()
  await expect(card(owner, text)).toHaveCount(0)

  await expect(message(page, "We changed the words a little. What do you say to it now?")).toBeVisible()
  await expect(title(page)).toHaveText(better)
  await expect(page.getByRole("button", { name: "Share this question" })).toBeVisible()
  await expect(title(other)).toHaveText(better)
  await expect(other.getByRole("article")).toContainText("Hot takes")
  // That was about the words from before, and nobody gets to see it next to these.
  await expect(button(mine, "Agree")).toHaveAttribute("aria-pressed", "false")
  await expect(other.getByRole("article")).not.toContainText("answer")
  await button(mine, "Agree").click()
  await expect(other.getByRole("article")).toContainText("1 answer")

  await message(owner, "It’s live.").getByRole("button", { name: "See it" }).click()
  await expect(title(owner)).toHaveText(better)
})

test("a question like one that is there already is joined with it", async ({ page, browser }, testInfo) => {
  const there = "ai-governance-2"
  const text = `${testInfo.project.name}: strict AI rules will hold back a country`
  const before = await tally(there)
  await ask(page, text, "ai-governance")
  await button(page.getByRole("article"), "Agree").click()

  const owner = await browser.newPage()
  await open(owner)
  const same = card(owner, text).getByRole("listitem").filter({ hasText: "Strict AI rules hold a country back." })
  const dialog = owner.getByRole("alertdialog")
  await same.getByRole("button", { name: "Same as this" }).click()
  await expect(dialog).toContainText(text)
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toHaveCount(0)
  await same.getByRole("button", { name: "Same as this" }).click()
  await confirm(owner, "Join them")
  await expect(message(owner, "Joined.")).toBeVisible()
  await expect(card(owner, text)).toHaveCount(0)

  await expect(page).toHaveURL(new RegExp(`/q/${there}$`))
  await expect(message(page, "so we joined the two. What do you say to that one?")).toBeVisible()
  await expect(title(page)).toHaveText("Strict AI rules hold a country back.")
  await expect(button(page.getByRole("article"), "Agree")).toHaveAttribute("aria-pressed", "false")
  expect(await tally(there)).toEqual(before)
  await button(page.getByRole("article"), "Agree").click()
  await expect.poll(() => tally(there)).toEqual([before[0]! + 1, before[1], before[2]])
})

test("a reviewer can find a duplicate without overwriting the question or publishing with Enter", async ({
  page,
}, info) => {
  const text = `A ${info.project.name} computer should let its owner fix it.`
  const existing = `Every ${info.project.name} laptop should be repairable with a screwdriver.`
  const id = await somebody().ask(existing, "home-habits")
  await somebody().suggest(text, "home-habits")
  await open(page)
  const form = card(page, text)
  const target = form.getByRole("listitem").filter({ hasText: existing })
  await expect(form).toBeVisible()
  await expect(target).toHaveCount(0)
  const search = form.getByRole("searchbox", { name: "Find a duplicate" })
  await search.fill("screwdriver")
  await search.press("Enter")
  await expect(form.getByLabel("Question")).toHaveValue(text)
  await target.getByRole("button", { name: "Same as this" }).click()
  await confirm(page, "Join them")
  await message(page, "Joined.").getByRole("button", { name: "See it" }).click()
  await expect(page).toHaveURL(`/q/${id}`)
})

test("a question that is declined comes back to its writer", async ({ page, browser }, testInfo) => {
  const text = `${testInfo.project.name} is the best of them all, buy one today`
  await ask(page, text, "banks-debt")
  const owner = await browser.newPage()
  await open(owner)
  await card(owner, text).getByRole("button", { name: "Decline" }).click()
  await confirm(owner, "Decline it")
  await expect(message(owner, "Declined.")).toBeVisible()
  await expect(card(owner, text)).toHaveCount(0)

  await expect(message(page, "Your question wasn’t approved.")).toBeVisible()
  await expect(page.getByLabel("Your question")).toHaveValue(text)
})

test("the owners' page is only for those who have the key", async ({ page }, testInfo) => {
  const link = page.getByRole("link", { name: /^Questions to review/ })
  await page.goto("/you")
  await expect(title(page)).toHaveText("You")
  await expect(link).toHaveCount(0)

  const text = `Banks near ${testInfo.project.name} should open on Sundays`
  const id = await somebody().suggest(text, "business")
  await page.goto("/review")
  await page.getByLabel("Key").fill("something else that is long enough")
  await page.keyboard.press("Enter")
  await expect(page.getByRole("alert")).toHaveText("That isn’t the right key.")
  await expect(card(page, text)).toHaveCount(0)
  await page.getByLabel("Key").fill(REVIEW_KEY)
  await page.keyboard.press("Enter")
  await expect(card(page, text)).toBeVisible()

  // It has to be typed only once.
  await page.goto("/you")
  await link.click()
  await expect(card(page, text)).toBeVisible()
  await page.getByRole("button", { name: "Forget the key on this device" }).click()
  await expect(page.getByLabel("Key")).toBeVisible()
  await page.reload()
  await expect(page.getByLabel("Key")).toBeVisible()
  await expect(card(page, text)).toHaveCount(0)
  await review(id, { action: "decline" })
})

test("two owners at once do not get in each other's way", async ({ page, browser }, testInfo) => {
  const texts = ["lift", "stairs"].map((what) => `Every ${testInfo.project.name} should come with a ${what}`)
  const [first, second] = texts as [string, string]
  const other = await browser.newPage()
  await open(page)
  await open(other)
  // What is asked in the meantime shows up by itself.
  await somebody().suggest(first, "growth")
  await somebody().suggest(second, "growth")
  for (const owner of [page, other]) for (const text of texts) await expect(card(owner, text)).toBeVisible()

  await card(page, first).getByRole("button", { name: "Publish" }).click()
  await expect(card(page, first)).toHaveCount(0)
  // It becomes a possible match for the other question, never for itself.
  await card(other, second).getByLabel("Question").fill(first.toUpperCase())
  await expect(card(other, second).getByRole("listitem").filter({ hasText: first })).toBeVisible()
  await expect(card(other, first).getByRole("listitem").filter({ hasText: first })).toHaveCount(0)
  // On the other screen nothing moves. Whoever decides about it as well hears that it is done.
  await expect(card(other, first)).toBeVisible()
  await card(other, first).getByRole("button", { name: "Decline" }).click()
  await confirm(other, "Decline it")
  await expect(message(other, "That one is live already.")).toBeVisible()
  await expect(card(other, first)).toHaveCount(0)

  // The same words as one that is live by now can only be joined with it.
  await card(other, second).getByRole("button", { name: "Publish" }).click()
  await expect(card(other, second).getByRole("alert")).toContainText("There is one with exactly these words already.")
  await card(other, second).getByRole("listitem").filter({ hasText: first }).getByRole("button").click()
  await confirm(other, "Join them")
  await expect(message(other, "Joined.")).toBeVisible()
})

for (const [what, width, size] of [
  ["on a narrow phone", 360, 100],
  ["zoomed in to 200%", 206, 100],
  ["with text at twice the size", 360, 200],
] as const) {
  test(`${what}, an owner can reach everything`, async ({ page }, testInfo) => {
    const start = `${testInfo.project.name} ${width} ${size}: Strict AI rules hold a country back.`
    const text = `${start} ${"Donaudampfschifffahrtsgesellschaft".repeat(4)}`.slice(0, 140)
    const id = await somebody().suggest(text, "ai-governance")
    await page.setViewportSize({ width, height: 640 })
    await open(page)
    await page.addStyleTag({ content: `html { font-size: ${size}% }` })
    const tooWide = () =>
      page.evaluate(() =>
        [document.documentElement, ...document.querySelectorAll("form, form *:not(.sr-only), [role=alertdialog]")]
          .filter((element) => element.scrollWidth > element.clientWidth + 1 && element.clientWidth > 0)
          .map((element) => element.outerHTML.slice(0, 80)),
      )
    await expect(card(page, text).getByRole("button", { name: "Same as this" }).first()).toBeVisible()
    await expect.poll(tooWide).toEqual([])
    for (const [opens, decides] of [
      ["Same as this", "Join them"],
      ["Decline", "Decline it"],
    ] as const) {
      await look(page)
      await card(page, text).getByRole("button", { name: opens }).first().click()
      const dialog = page.getByRole("alertdialog")
      for (const name of [decides, "Cancel"]) {
        await dialog.getByRole("button", { name }).scrollIntoViewIfNeeded()
        await expect(dialog.getByRole("button", { name })).toBeInViewport({ ratio: 1 })
      }
      await expect.poll(tooWide).toEqual([])
      await dialog.getByRole("button", { name: "Cancel" }).click()
      await expect(dialog).toHaveCount(0)
    }
    await review(id, { action: "decline" })
  })
}

test("a post that several people have reported is out of sight until an owner has looked at it", async ({
  page,
  browser,
}, testInfo) => {
  const id = "manners-3"
  const post = (page: Page, text: string) => page.locator("#talk").getByRole("article").filter({ hasText: text })
  const reported = (page: Page, text: string) =>
    page.getByRole("article", { name: "Reported post by Eve" }).filter({ hasText: text })
  const toReview = async (page: Page) => {
    await page.goto("/you")
    await page.getByRole("link", { name: /^(Posts|Questions and posts) to review/ }).click()
  }
  const [eve, ruth, tom, sue] = [somebody({ name: "Eve" }), somebody(), somebody(), somebody()]
  const bad = "Whoever says no to this is an idiot."
  const first = eve.say(bad, id)
  await page.goto(`/q/${id}`)
  await expect(post(page, bad)).toBeVisible()

  await ruth.report(first, id)
  // The same person cannot do that more than once.
  await ruth.report(first, id)
  await tom.report(first, id)
  await page.reload()
  await expect(post(page, bad)).toBeVisible()
  await sue.report(first, id)
  // It goes away while others look at it.
  await expect(post(page, bad)).toHaveCount(0)

  const owner = await browser.newPage()
  await enter(owner.context())
  await open(owner)
  await expect(reported(owner, bad)).toContainText(
    "Reported by 3 people. Nobody else can see it here until you decide.",
  )
  await reported(owner, bad).getByRole("button", { name: "Keep it" }).click()
  await expect(message(owner, "It stays.")).toBeVisible()
  await expect(reported(owner, bad)).toHaveCount(0)
  await expect(post(page, bad)).toBeVisible()
  // That was the last word, whoever else reports it.
  await somebody().report(first, id)
  await message(owner, "It stays.").getByRole("button", { name: "See it" }).click()
  await expect(owner).toHaveURL(`/q/${id}#talk`)
  await expect(post(owner, bad)).toBeVisible()

  // One report is enough for an owner to see it, and to take it away.
  const worse = "And here is where they live."
  const second = eve.say(worse, id)
  await expect(post(page, worse)).toBeVisible()
  await ruth.report(second, id)
  await toReview(owner)
  await expect(reported(owner, worse)).toContainText("Reported by 1 person. Everybody else can still see it.")
  await expect(reported(owner, bad)).toHaveCount(0)
  // While they are reading it, others say the same. This page asks again now and then, and whenever there is news.
  for (const one of [tom, sue]) await one.report(second, id)
  await somebody().ask(`Does it hear of news on ${testInfo.project.name}?`, id.replace(/-\d+$/, ""))
  await expect(reported(owner, worse)).toContainText(
    "Reported by 3 people. Nobody else can see it here until you decide.",
  )
  await reported(owner, worse).getByRole("button", { name: "Remove" }).click()
  await expect(owner.getByRole("alertdialog")).toContainText("Nobody sees it here any more. On Bluesky, it stays.")
  await confirm(owner, "Remove it")
  await expect(message(owner, "Removed.")).toBeVisible()
  await expect(reported(owner, worse)).toHaveCount(0)
  await expect(post(page, worse)).toHaveCount(0)
  await expect(post(page, bad)).toBeVisible()

  // Whoever goes on like that is kept out, with everything that is here already.
  const [third, fourth] = [eve.say("Me again.", id), eve.say("And again.", id)]
  await expect(post(page, "And again.")).toBeVisible()
  for (const uri of [third, fourth]) await ruth.report(uri, id)
  await toReview(owner)
  await expect(reported(owner, "And again.")).toBeVisible()
  await reported(owner, "Me again.").getByRole("button", { name: "Keep them out" }).click()
  await expect(owner.getByRole("alertdialog", { name: "Keep Eve out?" })).toBeVisible()
  await confirm(owner, "Keep them out")
  await expect(message(owner, "Nothing by them shows up here any more.")).toBeVisible()
  await expect(owner.getByRole("article", { name: "Reported post by Eve" })).toHaveCount(0)
  await expect(page.locator("#talk").getByRole("article")).toHaveCount(0)
  eve.say("You can’t stop me.", id)
  somebody().say("Good riddance.", id)
  await expect(post(page, "Good riddance.")).toBeVisible()
  await expect(page.locator("#talk").getByRole("article")).toHaveCount(1)
  await owner.close()
})

test("what visitors have asked is a list of its own", async ({ page }, testInfo) => {
  const text = `Every ${testInfo.project.name} should come with instructions that people can read`
  const id = await somebody().ask(text, "travel")
  await page.goto("/topics")
  await page.getByRole("link", { name: /^Asked by visitors/ }).click()
  await expect(page).toHaveURL("/?from=visitors")
  await expect(question(page, id)).toBeVisible()
  for (const each of await idsOf(rows(page))) expect(each).toMatch(/^u_/)
  await page.getByRole("link", { name: "Trending" }).click()
  await expect(page).toHaveURL("/?from=visitors&sort=trending")
  await expect(question(page, id)).toBeVisible()
  await page.getByRole("link", { name: "Show the others, too" }).click()
  await expect(page).toHaveURL("/?sort=trending")
  await expect.poll(async () => (await idsOf(rows(page))).some((each) => !each.startsWith("u_"))).toBe(true)
})

test("the keyboard is enough to go through them", async ({ page, isMobile }) => {
  test.skip(isMobile, "phones have none")
  const texts = ["one", "two", "three"].map((each) => `Nobody needs more than ${each} of these`)
  for (const text of texts) await somebody().suggest(text, "manners")
  await open(page)
  const [first, second, third] = texts.map((text) => card(page, text)) as [Locator, Locator, Locator]
  await expect(third).toBeVisible()

  // Enter alone does nothing in the text, so that nobody publishes something by accident.
  await first.getByLabel("Question").focus()
  await page.keyboard.press("ControlOrMeta+a")
  await page.keyboard.type(`${texts[0]}, ever.`)
  await page.keyboard.press("Enter")
  await expect(first.getByLabel("Question")).toHaveValue(`${texts[0]}, ever.`)
  await page.keyboard.press("Control+Enter")
  await expect(message(page, "It’s live.")).toBeVisible()
  await expect(first).toHaveCount(0)

  // Then it goes on with the next one.
  await expect(second).toBeFocused()
  // On the way to the text is whoever asked it.
  await page.keyboard.press("Tab")
  await page.keyboard.press("Tab")
  await expect(second.getByLabel("Question")).toBeFocused()
  await second.getByRole("button", { name: "Decline" }).focus()
  await page.keyboard.press("Enter")
  await expect(page.getByRole("alertdialog")).toBeVisible()
  await page.keyboard.press("Escape")
  await expect(second.getByRole("button", { name: "Decline" })).toBeFocused()
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: "Decline it" }).focus()
  await page.keyboard.press("Enter")
  await expect(message(page, "Declined.")).toBeVisible()
  await expect(third).toBeFocused()
})

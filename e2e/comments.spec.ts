import { expect, type Locator, type Page } from "@playwright/test"
import { handleOf } from "../tests/helpers.ts"
import {
  choose,
  enter,
  fillComments,
  idsOf,
  installed,
  look,
  newAccount,
  press,
  question,
  rows,
  somebody,
  still,
  test,
  translate,
} from "./helpers.ts"

// What people say about a question. Each test keeps to a question of its own.

const comments = (page: Page): Locator => page.getByRole("region", { name: /^(\d+ )?[Cc]omments?$/ })
const field = (page: Page): Locator => page.getByRole("textbox", { name: "Your comment" })
const send = (page: Page): Locator => page.getByRole("button", { name: "Comment", exact: true })
const entry = (page: Page, text: string | RegExp): Locator =>
  comments(page).getByRole("listitem").filter({ hasText: text })
const title = (page: Page): Locator => comments(page).getByRole("heading", { level: 2 })
const message = (page: Page, text: string): Locator => page.getByRole("status").filter({ hasText: text })
const spoken = (page: Page): Locator => page.locator("p[aria-live=polite]")

/** Says yes to what cannot be undone, but reads it first. */
async function confirm(page: Page, name: string): Promise<void> {
  const yes = page.getByRole("alertdialog").getByRole("button", { name })
  await expect(yes).toBeVisible()
  await look(page)
  await press(yes)
}

test("what somebody says about a question is there for everybody at once", async ({ page, browser }) => {
  const id = "justice-2"
  const other = await browser.newPage()
  const bob = await enter(other.context())
  await other.goto(`/q/${id}`)
  await expect(title(other)).toHaveText("Comments")
  await page.goto(`/q/${id}`)
  await expect(page.getByText("Everyone who is signed in can read it, with your name on it.")).toBeVisible()
  await field(page).fill("I have thought about this for years.\n\nThere is more at https://example.com/a?b=1.")
  await press(send(page))
  const mine = entry(page, "I have thought about this for years.")
  await expect(mine).toContainText("just now")
  await expect(field(page)).toHaveValue("")
  await expect(title(page)).toHaveText("1 comment")
  await expect(spoken(page)).toHaveText("Your comment is there.")
  const link = mine.getByRole("link", { name: "example.com/a?b=1" })
  await expect(link).toHaveAttribute("href", "https://example.com/a?b=1")
  await expect(link).toHaveAttribute("rel", "nofollow ugc noopener noreferrer")
  await expect(link).toHaveAttribute("target", "_blank")

  // Nobody has to load the page again to see it.
  await expect(title(other)).toHaveText("1 comment")
  await expect(entry(other, "I have thought about this for years.")).toBeVisible()
  await field(other).fill("So have I, and I still don’t know.")
  await press(send(other))
  await expect(title(page)).toHaveText("2 comments")
  const theirs = entry(page, "So have I")
  await expect(theirs.getByRole("link")).toHaveAttribute("href", `/u/${bob.did}`)
  // The newest first.
  await expect(comments(page).getByRole("listitem").first()).toContainText("So have I")

  // Everybody can do something about what others say, and take back what they have said themselves.
  await expect(theirs.getByRole("button", { name: "Report" })).toHaveCount(1)
  await expect(theirs.getByRole("button", { name: "Delete" })).toHaveCount(0)
  await expect(mine.getByRole("button", { name: "Report" })).toHaveCount(0)
  await press(mine.getByRole("button", { name: "Delete" }))
  await expect(page.getByRole("alertdialog")).toContainText("This can’t be undone.")
  await confirm(page, "Delete")
  await expect(mine).toHaveCount(0)
  await expect(title(page)).toHaveText("1 comment")
  await expect(entry(other, "I have thought about this for years.")).toHaveCount(0)
  await page.reload()
  await expect(title(page)).toHaveText("1 comment")
  await expect(theirs).toBeVisible()
  await expect(mine).toHaveCount(0)
  await other.close()
})

test("a list says how many comments there are, and changes while you watch", async ({ page }) => {
  const id = "food-farming-3"
  await somebody().say("Mine is about carrots.", id)
  await page.goto("/t/food-farming?show=all")
  const row = question(page, id)
  await expect(row.locator(".meta")).toContainText("1 comment")
  const others = (await idsOf(rows(page))).filter((each) => each !== id)
  await expect(question(page, others[0]!).locator(".meta")).not.toContainText("comment")
  await somebody().say("And mine is about peas.", id)
  await expect(row.locator(".meta")).toContainText("2 comments")

  // An address can lead right to them, although there is much above them that takes a while to come up.
  await page.goto(`/q/${id}#comments`)
  await expect(entry(page, "carrots")).toBeVisible()
  await still(page)
  const top = await comments(page).evaluate((it) => it.getBoundingClientRect().top)
  expect(top).toBeGreaterThanOrEqual(0)
  expect(top).toBeLessThan(120)
})

test("what somebody writes is still there after a reload, and after a look at something else", async ({ page }) => {
  await page.goto("/q/hot-takes-3")
  await field(page).fill("This one is not fini")
  await page.reload()
  await expect(field(page)).toHaveValue("This one is not fini")
  await page.goto("/q/hot-takes-4")
  await expect(field(page)).toHaveValue("")
  await page.goBack()
  await expect(field(page)).toHaveValue("This one is not fini")
  await field(page).fill("")
  await page.reload()
  await expect(field(page)).toHaveValue("")
})

test("a comment that does not go out stays with whoever wrote it, and is only there once", async ({
  page,
  context,
}) => {
  const id = "oceans-2"
  await page.goto(`/q/${id}`)
  await installed(page)
  await field(page).fill("Let the fish decide.")
  await context.setOffline(true)
  await press(send(page))
  await expect(comments(page).getByRole("alert")).toHaveText("That didn’t go out. Check your connection and try again.")
  await expect(field(page)).toHaveValue("Let the fish decide.")
  await expect(entry(page, "Let the fish decide.")).toHaveCount(0)
  await context.setOffline(false)
  await press(send(page))
  await expect(entry(page, "Let the fish decide.")).toContainText("just now")
  await expect(title(page)).toHaveText("1 comment")

  // The server has it, and only its reply gets lost.
  await page.evaluate(() => {
    const { fetch } = window
    let left = 1
    window.fetch = async (to, init) => {
      const response = await fetch(to, init)
      if (init?.method === "POST" && String(to).includes("/api/comments/") && left-- > 0) throw new TypeError("Lost")
      return response
    }
  })
  await field(page).fill("They have said it before.")
  await press(send(page))
  await expect(entry(page, "They have said it before.")).toContainText("just now")
  await expect(field(page)).toHaveValue("")
  await expect(title(page)).toHaveText("2 comments")
  await page.reload()
  await expect(entry(page, "They have said it before.")).toHaveCount(1)
})

test("nothing goes out that is too long or empty", async ({ page }) => {
  await page.goto("/q/hot-takes-5")
  await field(page).fill("a".repeat(470))
  await expect(comments(page)).toContainText("30 characters left")
  await field(page).fill("a".repeat(510))
  await expect(comments(page)).toContainText("10 characters too many")
  await expect(field(page)).toHaveAttribute("aria-invalid", "true")
  await press(send(page))
  await expect(comments(page).getByRole("alert")).toHaveText("A comment can have at most 500 characters.")
  await field(page).fill("  \n ")
  await expect(comments(page).getByRole("alert")).toHaveCount(0)
  await press(send(page))
  await expect(field(page)).toBeFocused()
  await expect(comments(page).getByRole("listitem")).toHaveCount(0)
})

test("whoever reports a comment does not see it any more, and it stays for others", async ({ page, browser }) => {
  const id = "justice-3"
  await somebody().say("You are all fools.", id)
  await page.goto(`/q/${id}`)
  await press(entry(page, "You are all fools.").getByRole("button", { name: "Report" }))
  await expect(page.getByRole("alertdialog")).toContainText(".test doesn’t hear of it.")
  await confirm(page, "Report it")
  await expect(message(page, "Thank you. We’ll look at it.")).toBeVisible()
  await expect(entry(page, "You are all fools.")).toHaveCount(0)
  await expect(entry(page, "You have reported this comment.")).toBeVisible()
  await page.reload()
  await expect(entry(page, "You have reported this comment.")).toBeVisible()
  const other = await browser.newPage()
  await enter(other.context())
  await other.goto(`/q/${id}`)
  await expect(entry(other, "You are all fools.")).toBeVisible()
  await other.close()
})

test("older ones come when you ask for them", async ({ page }) => {
  const id = "energy-2"
  await fillComments(
    id,
    Array.from({ length: 63 }, (_, at) => `Number ${at + 1} says so.`),
  )
  await page.goto(`/q/${id}#comments`)
  await expect(title(page)).toHaveText("63 comments")
  await expect(comments(page).getByRole("listitem")).toHaveCount(50)
  await press(page.getByRole("button", { name: "Show older ones" }))
  await expect(comments(page).getByRole("listitem")).toHaveCount(63)
  await expect(comments(page).getByRole("listitem").last()).toContainText("Number 63 says so.")
  await expect(page.getByRole("button", { name: "Show older ones" })).toHaveCount(0)
})

test("whatever people write, the page stays as wide as the screen", async ({ page }) => {
  const id = "wildlife-4"
  await somebody().say("w".repeat(500), id)
  await somebody().say(`https://example.com/${"a-very-long-address/".repeat(20)}`, id)
  await somebody().say(`${"👨‍👩‍👧‍👦".repeat(40)}\n\n${"很长的句子".repeat(40)}`, id)
  for (const width of [page.viewportSize()!.width, 206]) {
    await page.setViewportSize({ width, height: 760 })
    await page.goto(`/q/${id}#comments`)
    await expect(comments(page).getByRole("listitem")).toHaveCount(3)
    await field(page).fill("w".repeat(490))
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth)).toBeLessThanOrEqual(0)
    const cut = await comments(page).evaluate((section) =>
      [...section.querySelectorAll("button, a, time, textarea, li, p")]
        .filter((it) => {
          const { left, right, width } = it.getBoundingClientRect()
          return width > 0 && (left < -1 || right > innerWidth + 1)
        })
        .map((it) => it.outerHTML.slice(0, 90)),
    )
    expect(cut).toEqual([])
  }
})

test("in a page that the browser translates, comments come and go all the same", async ({ page }) => {
  const id = "ai-jobs-5"
  await translate(page)
  await page.goto(`/q/${id}`)
  await field(page).fill("Said once.")
  await press(send(page))
  await expect(entry(page, "Said once.")).toContainText("just now")
  await expect(title(page)).toHaveText("1 comment")
  await somebody().say("Said by somebody else.", id)
  await expect(title(page)).toHaveText("2 comments")
  await press(entry(page, "Said once.").getByRole("button", { name: "Delete" }))
  await confirm(page, "Delete")
  await expect(title(page)).toHaveText("1 comment")
  await expect(entry(page, "Said by somebody else.")).toBeVisible()
  await expect(entry(page, "Said once.")).toHaveCount(0)
})

test("whoever deletes everything takes their comments along", async ({ page, browser }) => {
  const id = "climate-action-6"
  await page.goto(`/q/${id}`)
  await field(page).fill("I was never here.")
  await press(send(page))
  await expect(entry(page, "I was never here.")).toContainText("just now")
  const other = await browser.newPage()
  await enter(other.context())
  await other.goto(`/q/${id}`)
  await expect(entry(other, "I was never here.")).toBeVisible()

  await page.goto("/you")
  await press(page.getByRole("button", { name: "Delete everything" }))
  await expect(page.getByRole("alertdialog")).toContainText("your comments")
  await confirm(page, "Delete")
  await expect(title(other)).toHaveText("Comments")
  await expect(entry(other, "I was never here.")).toHaveCount(0)
  await other.close()
})

test.describe("with a keyboard", () => {
  test.skip(({ isMobile }) => isMobile, "phones have none")

  test("T leads to the field, and from there back to the list", async ({ page }) => {
    await page.goto("/t/women-men")
    await rows(page).first().waitFor()
    const [, second] = (await idsOf(rows(page))) as [string, string]
    await page.keyboard.press("j")
    await page.keyboard.press("t")
    await expect(page).toHaveURL(`/q/${second}#comments`)
    await expect(field(page)).toBeFocused()
    // Every letter is one for the comment now, and Enter begins a new line.
    await page.keyboard.type("Ads say so.")
    await page.keyboard.press("Enter")
    await page.keyboard.type("Do they?")
    await expect(field(page)).toHaveValue("Ads say so.\nDo they?")
    await page.keyboard.press("Meta+Enter")
    await expect(entry(page, "Do they?")).toContainText("just now")
    await expect(field(page)).toBeFocused()
    // With something in the field, Escape only leaves that, and the letters are for the question again.
    await page.keyboard.type("And")
    await page.keyboard.press("Escape")
    await expect(field(page)).not.toBeFocused()
    await expect(page).toHaveURL(`/q/${second}#comments`)
    await page.keyboard.press("t")
    await expect(field(page)).toBeFocused()
    await expect(field(page)).toHaveValue("And")
    await field(page).fill("")
    await page.keyboard.press("Escape")
    await expect(page).toHaveURL("/t/women-men")
    await expect(question(page, second)).toHaveAttribute("data-current")
  })
})

test("a comment goes with its writer, whatever they are called by then", async ({ page }) => {
  const id = "food-farming-5"
  const ann = newAccount()
  await ann.ready
  await enter(page.context(), ann)
  await page.goto(`/q/${id}`)
  await field(page).fill("It is I.")
  await press(send(page))
  await expect(entry(page, "It is I.")).toContainText(handleOf(ann.did))
  // An answer has nothing to do with it, and neither shows the other.
  await page.goto("/t/food-farming?show=all")
  await choose(question(page, id), "Disagree")
  await expect(question(page, id).locator(".meta")).toContainText("1 comment")
})

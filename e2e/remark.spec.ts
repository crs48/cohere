import { expect, type Locator, type Page } from "@playwright/test"
import {
  allowPosting,
  button,
  choose,
  enter,
  idsOf,
  look,
  pageOf,
  postingOff,
  press,
  rows,
  still,
  test,
} from "./helpers.ts"

// A comment of your own, right in the list: only for whoever asks for it, and without losing your place.

const comment = (row: Locator): Locator => row.getByRole("button", { name: "Comment" })
const field = (within: Locator | Page): Locator => within.getByRole("textbox", { name: "Your comment" })
const send = (row: Locator): Locator => row.getByRole("button", { name: "Post", exact: true })
const message = (page: Page, text: string): Locator => page.getByRole("status").filter({ hasText: text })
const firstOf = (page: Page) => [0, 1, 2].map((at) => rows(page).nth(at)) as [Locator, Locator, Locator]

test("whoever has answered can say why without leaving the list, and goes on where they were", async ({
  page,
  context,
  bluesky,
}) => {
  const me = await enter(context)
  await allowPosting(me)
  await page.goto("/t/birth-rates?show=all")
  const [first, second, third] = firstOf(page)
  const [id] = (await idsOf(first)) as [string]
  // There is nothing to comment on yet.
  await expect(comment(first)).toHaveCount(0)
  await choose(first, "Agree")
  // The list has gone on, and nothing has opened by itself.
  await expect(second).toHaveAttribute("data-current")
  await expect(field(page)).toHaveCount(0)
  await still(page)
  const before = (await second.boundingBox())!.y

  await press(comment(first))
  await expect(field(first)).toBeFocused()
  await expect(field(first)).toHaveAttribute("placeholder", "Why do you agree?")
  await expect(send(first)).toBeDisabled()
  await still(page)
  await expect(field(first)).toBeInViewport({ ratio: 1 })
  await expect(first.getByRole("heading")).toBeInViewport({ ratio: 1 })
  await expect(second).toHaveAttribute("data-current")
  // The letters that answer elsewhere are only letters here.
  await page.keyboard.type("As a dad, I see it every day.")
  await look(page)
  await press(send(first))
  await expect(message(page, "Posted. It’s on Bluesky as well.")).toBeVisible()
  await expect(field(page)).toHaveCount(0)
  await expect(comment(first).locator("svg")).toHaveAttribute("data-filled")
  const mine = bluesky.written.filter(({ did }) => did === me.did)
  expect(mine.map(({ record }) => record.text)).toEqual(["As a dad, I see it every day."])
  expect(JSON.stringify(mine[0]!.record.embed)).toContain(pageOf(id))

  await still(page)
  expect(Math.abs((await second.boundingBox())!.y - before)).toBeLessThanOrEqual(2)
  await expect(second).toHaveAttribute("data-current")
  await choose(second, "Pass")
  await expect(third).toHaveAttribute("data-current")
  await still(page)
  await press(comment(second))
  await expect(field(second)).toHaveAttribute("placeholder", "What do you think?")
})

test("only one field is open at a time, and what is written in it is kept", async ({ page, context }) => {
  await allowPosting(await enter(context))
  await page.goto("/t/birth-rates?show=all")
  const [first, second] = firstOf(page)
  const [id] = (await idsOf(first)) as [string]
  await choose(first, "Disagree")
  await still(page)
  await choose(second, "Agree")
  await still(page)
  await press(comment(first))
  await field(first).fill("Not quite, because")
  await press(comment(second))
  await expect(field(page)).toHaveCount(1)
  await expect(field(second)).toBeFocused()
  await still(page)
  await press(second.getByRole("button", { name: "Cancel" }))
  await expect(field(page)).toHaveCount(0)
  // It shows where something has been begun, and only there.
  await expect(comment(first).locator("svg")).toHaveAttribute("data-filled")
  await expect(comment(second).locator("svg")).not.toHaveAttribute("data-filled")
  await still(page)
  await press(comment(first))
  await expect(field(first)).toHaveValue("Not quite, because")
  // Whoever comes back to the list finds nothing open.
  await still(page)
  // On a wide screen the link covers the whole row, and its middle is the field.
  await press(first.getByRole("heading"))
  await expect(page).toHaveURL(`/q/${id}`)
  await page.goBack()
  await expect(comment(first).locator("svg")).toHaveAttribute("data-filled")
  await expect(field(page)).toHaveCount(0)
  await still(page)
  await press(comment(first))
  await expect(field(first)).toHaveValue("Not quite, because")
  // The button that has opened it closes it as well.
  await still(page)
  await press(comment(first))
  await expect(field(page)).toHaveCount(0)
  await page.goto(`/q/${id}`)
  await expect(page.locator("#talk textarea")).toHaveValue("Not quite, because")
})

test("whoever has to say yes at Bluesky first finds their words on the question’s own page", async ({
  page,
  context,
  bluesky,
}) => {
  const me = await enter(context)
  await page.goto("/t/birth-rates")
  const [first] = firstOf(page)
  const [id] = (await idsOf(first)) as [string]
  await choose(first, "Agree")
  await still(page)
  await press(comment(first))
  await field(first).fill("Because it works.")
  await press(send(first))
  const asks = page.getByRole("alertdialog", { name: "Let Cohere post for you?" })
  await expect(asks).toBeVisible()
  await look(page)
  await press(asks.getByRole("button", { name: "Continue at Bluesky" }))
  await expect(page.getByRole("button", { name: "Deny access" })).toBeVisible()
  await page.goto(bluesky.decide(page.url(), me.did))
  await expect(page).toHaveURL(`/q/${id}#talk`)
  const there = page.locator("#talk textarea")
  await expect(there).toHaveValue("Because it works.")
  await expect(there).toBeFocused()
  expect(bluesky.written.filter(({ did }) => did === me.did)).toEqual([])
})

test("a comment starts in the list even when direct posting is off", async ({ page, context, bluesky, isMobile }) => {
  await postingOff(context)
  const me = await enter(context)
  await page.goto("/t/birth-rates?show=all")
  const [first] = firstOf(page)
  const [id] = (await idsOf(first)) as [string]
  await choose(first, "Agree")
  await still(page)
  await page.evaluate(() => {
    const opened: string[] = []
    Object.assign(window, { opened, open: (to: string) => void opened.push(String(to)) })
  })
  await press(comment(first))
  await expect(field(first)).toBeFocused()
  await expect(send(first)).toHaveCount(0)
  await expect(first).toContainText("Direct posting is off. You can review your draft on Bluesky.")
  const text = "I’ve been there too."
  await field(first).fill(text)
  const way = first.getByRole("link", { name: "Continue on Bluesky" })
  await expect(way).toHaveAttribute(
    "href",
    `https://bsky.app/intent/compose?text=${encodeURIComponent(`${text}\n\n${pageOf(id)}`)}`,
  )
  await expect(way).toHaveAttribute("target", "_blank")
  if (!isMobile) {
    await page.keyboard.press("Escape")
    await expect(field(page)).toHaveCount(0)
    await page.keyboard.press("e")
    await expect(field(first)).toBeFocused()
    await expect(field(first)).toHaveValue(text)
  }
  await expect(page).toHaveURL("/t/birth-rates?show=all")
  expect(await page.evaluate(() => (window as unknown as { opened: string[] }).opened)).toEqual([])
  expect(bluesky.written.filter(({ did }) => did === me.did)).toEqual([])
})

test("E, a few words and ⌘ Enter are all it takes with a keyboard", async ({ page, context, bluesky, isMobile }) => {
  test.skip(isMobile, "phones have none")
  const me = await enter(context)
  await allowPosting(me)
  await page.goto("/t/birth-rates?show=all")
  const [first, second, third] = firstOf(page)
  await expect(first).toHaveAttribute("data-current")
  // As long as there is no answer, there is nothing to say about it.
  await page.keyboard.press("e")
  await expect(field(page)).toHaveCount(0)
  await page.keyboard.press("a")
  await page.keyboard.press("e")
  await expect(field(first)).toBeFocused()
  await page.keyboard.type("Said and done.")
  await page.keyboard.press("ControlOrMeta+Enter")
  await expect(field(page)).toHaveCount(0)
  await expect(second).toHaveAttribute("data-current")
  await expect(second.getByRole("heading").getByRole("link")).toBeFocused()
  await page.keyboard.press("d")
  await expect(button(second, "Disagree")).toHaveAttribute("aria-pressed", "true")
  await expect(third).toHaveAttribute("data-current")

  // Esc closes it, and does not lead out of the list.
  await page.keyboard.press("e")
  await expect(field(second)).toBeFocused()
  await page.keyboard.type("Half a")
  await page.keyboard.press("Escape")
  await expect(field(page)).toHaveCount(0)
  await expect(page).toHaveURL("/t/birth-rates?show=all")
  await page.keyboard.press("s")
  await expect(button(third, "Pass")).toHaveAttribute("aria-pressed", "true")
  expect(bluesky.written.filter(({ did }) => did === me.did)).toHaveLength(1)
})

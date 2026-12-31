import { expect, type Page } from "@playwright/test"
import { proposalRecord } from "../server/proposal-api.ts"
import { handleOf, newDid } from "../tests/helpers.ts"
import { type Bluesky, look, REVIEW_KEY, somebody, tally, test } from "./helpers.ts"

async function propose(bluesky: Bluesky, body: string) {
  await expect.poll(() => bluesky.listeners).toBeGreaterThan(0)
  const did = newDid()
  bluesky.people.push({ did, handle: handleOf(did) })
  const record = proposalRecord(body, "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
  return bluesky.post(did, record.text, { record })
}

async function open(page: Page, body: string) {
  await page.goto("/review")
  await page.getByLabel("Key").fill(REVIEW_KEY)
  await page.getByRole("button", { name: "Open" }).click()
  await expect(page.getByRole("heading", { name: "To review" })).toBeVisible()
  await page.getByRole("button", { name: "Public proposals" }).click()
  await expect(async () => {
    await page.getByRole("button", { name: "Refresh", exact: true }).click()
    await expect(page.getByLabel(body)).toBeVisible({ timeout: 800 })
  }).toPass({ timeout: 10_000 })
}

test("two public proposals can become a single question with both original threads", async ({
  page,
  bluesky,
}, info) => {
  const a = `Libraries should lend out ${info.project.name} chargers.`
  const b = `Every school should have spare ${info.project.name} chargers.`
  const final = `Public places should lend out ${info.project.name} chargers.`
  await propose(bluesky, a)
  await propose(bluesky, b)
  await open(page, b)
  await page.getByLabel(a).check()
  await page.getByLabel(b).check()
  await page.getByLabel(a).uncheck()
  await expect(page.getByLabel("Final statement")).toHaveValue(b)
  await page.getByLabel("Final statement").fill(final)
  await page.getByLabel(a).check()
  await expect(page.getByLabel("Final statement")).toHaveValue(final)
  await page.getByRole("combobox", { name: "Topic" }).first().selectOption({ label: "Hot takes" })
  await page.getByLabel("Feed priority").first().selectOption("low")
  await page.getByRole("button", { name: "Publish statement" }).click()
  const confirm = page.getByRole("alertdialog")
  await expect(confirm).toContainText("2 proposals")
  await look(page)
  await confirm.getByRole("button", { name: "Publish" }).click()
  await page.getByRole("status").getByRole("button", { name: "See it" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(final)
  await expect(page.getByLabel("Feed priority")).toHaveValue("low")
  await page.getByRole("button", { name: "Show proposals" }).click()
  await expect(page.getByText(a, { exact: true })).toBeVisible()
  await expect(page.getByText(b, { exact: true })).toBeVisible()
})

test("a second reviewer cannot hide a proposal already credited on a question", async ({
  page,
  browser,
  bluesky,
}, info) => {
  const text = `Every ${info.project.name} town should lend musical instruments.`
  const id = await somebody().ask(text, "culture")
  await somebody().answer([id, 1])
  await propose(bluesky, text)
  const other = await browser.newPage()
  await Promise.all([open(page, text), open(other, text)])
  await other.getByRole("listitem").filter({ hasText: text }).getByRole("button", { name: "Decline and hide" }).click()
  await page.getByLabel(text).check()
  await page.getByRole("combobox", { name: "Topic" }).first().selectOption({ label: "Hot takes" })
  await page.getByRole("searchbox", { name: "Or link to an existing statement" }).fill("unrelated")
  await expect(page.getByRole("alert")).toContainText("That statement already exists.")
  await expect(page.getByRole("button", { name: "Publish statement" })).toBeDisabled()
  await page.getByRole("button", { name: "Link here" }).first().click()
  await expect(page.getByRole("alertdialog")).toContainText(text)
  await look(page)
  await page.getByRole("button", { name: "Link proposals" }).click()
  await expect(page.getByLabel(text)).toHaveCount(0)

  await other.getByRole("alertdialog").getByRole("button", { name: "Decline and hide" }).click()
  await expect(other.getByRole("alert")).toContainText("no longer open")
  await other.getByRole("button", { name: "Refresh", exact: true }).click()
  await expect(other.getByRole("alert")).toHaveCount(0)
  await expect(other.getByLabel(text)).toHaveCount(0)
  await other.close()
  await page.goto(`/q/${id}`)
  await page.getByRole("button", { name: "Show proposals" }).click()
  await expect(page.getByRole("list", { name: "Proposals" }).getByText(text, { exact: true })).toBeVisible()
  expect(await tally(id)).toEqual([1, 0, 0])
})

test("declining a public proposal hides the thread only on Cohere", async ({ page, bluesky }, info) => {
  const text = `A ${info.project.name} should never need a charger.`
  const uri = await propose(bluesky, text)
  const reply = bluesky.post(newDid(), "How would that work?", { answers: uri })
  await open(page, text)
  await expect(page.getByRole("heading", { name: "Direct submissions" })).toBeVisible()
  await page.goto("/you")
  const review = page.getByRole("link", { name: /Public proposals [1-9]/ })
  await review.click()
  await page.getByRole("button", { name: /Public proposals [1-9]/ }).click()
  const decline = page.getByRole("listitem").filter({ hasText: text }).getByRole("button", { name: "Decline and hide" })
  await decline.click()
  const dialog = page.getByRole("alertdialog")
  await expect(dialog).toContainText(text)
  await expect(dialog).toContainText("They stay on Bluesky.")
  await dialog.getByRole("button", { name: "Cancel" }).click()
  await expect(dialog).toHaveCount(0)
  await decline.click()
  await look(page)
  await dialog.getByRole("button", { name: "Decline and hide" }).click()
  await expect(page.getByRole("status").filter({ hasText: "Proposal hidden on Cohere." })).toBeVisible()
  await expect(page.getByLabel(text)).toHaveCount(0)
  await page.goto("/proposals")
  const feed = page.getByRole("list", { name: "Proposals" })
  await expect(feed).toHaveAttribute("aria-busy", "false")
  await expect(feed).not.toContainText(text)
  expect(bluesky.posts.has(uri) && bluesky.posts.has(reply)).toBe(true)
})

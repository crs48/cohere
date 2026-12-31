import { expect, type Page } from "@playwright/test"
import { proposalRecord } from "../server/proposal-api.ts"
import { handleOf, newDid } from "../tests/helpers.ts"
import { enter, look, REVIEW_KEY, reviewers, somebody, test } from "./helpers.ts"

test.use({ namedReviewers: true, visitor: true })

async function signIn(page: Page, did: string) {
  await page.goto("/review")
  await page.getByRole("button", { name: "Sign in with Bluesky" }).click()
  const sheet = page.getByRole("dialog")
  await expect(sheet).toBeVisible()
  await look(page)
  await sheet.getByRole("button", { name: "Type your handle" }).click()
  await sheet.getByLabel("Your Bluesky handle").fill(handleOf(did))
  await page.keyboard.press("Enter")
  await page.getByRole("button", { name: `Authorize as ${handleOf(did)}` }).click()
  await expect(page.getByRole("heading", { name: "To review" })).toBeVisible()
}

test("both reviewers can sign in, find both queues and decide without a key", async ({
  page,
  browser,
  bluesky,
}, info) => {
  const other = await browser.newPage()
  const text = `Each ${info.project.name} station should have a water fountain.`
  const proposed = `Every ${info.project.name} station should offer free drinking water.`
  await somebody().suggest(text, "growth")
  const author = newDid()
  for (const did of [...reviewers, author]) bluesky.people.push({ did, handle: handleOf(did) })
  await expect.poll(() => bluesky.listeners).toBeGreaterThan(0)
  const record = proposalRecord(proposed, "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
  bluesky.post(author, record.text, { record })
  await Promise.all([signIn(page, reviewers[0]), signIn(other, reviewers[1])])

  for (const reviewer of [page, other]) {
    await reviewer.goto("/you")
    if (info.project.name === "desktop")
      await expect(reviewer.getByRole("link", { name: "Review", exact: true })).toBeVisible()
    await reviewer.getByRole("link", { name: /Questions to review 1 Public proposals 1/ }).click()
    await expect(reviewer.getByRole("form", { name: text })).toBeVisible()
    await expect(reviewer.getByText("Forget the key on this device")).toHaveCount(0)
    await reviewer.getByRole("button", { name: "Public proposals" }).click()
    await expect(reviewer.getByLabel(proposed)).toBeVisible()
    expect(await reviewer.evaluate(() => localStorage.getItem("cohere:review-key"))).toBeNull()
  }

  await page.getByRole("form", { name: text }).getByRole("button", { name: "Publish" }).click()
  await expect(page.getByRole("status").filter({ hasText: "It’s live." })).toBeVisible()
  await other.getByLabel(proposed).check()
  await other.getByRole("searchbox", { name: "Or link to an existing statement" }).fill(text)
  await other.getByRole("button", { name: "Link here" }).first().click()
  const confirm = other.getByRole("alertdialog")
  await expect(confirm).toContainText(text)
  await look(other)
  await confirm.getByRole("button", { name: "Link proposals" }).click()
  await expect(other.getByLabel(proposed)).toHaveCount(0)
  await other.close()

  await page.goto("/you")
  await page.getByRole("button", { name: "Sign out", exact: true }).click()
  await expect(page).toHaveURL("/")
  await page.goto("/review")
  await expect(page.getByText("Sign in to review", { exact: true })).toBeVisible()
  await expect(page.getByRole("heading", { name: "To review" })).toHaveCount(0)
})

test("a saved key cannot give visitors or other accounts the reviewers’ page", async ({ page, context }) => {
  await page.goto("/")
  await page.evaluate((key) => localStorage.setItem("cohere:review-key", key), REVIEW_KEY)
  await page.goto("/review")
  await expect(page.getByText("Sign in to review", { exact: true })).toBeVisible()
  expect(await page.evaluate(() => localStorage.getItem("cohere:review-key"))).toBeNull()
  await enter(context)
  await page.reload()
  await expect(page.getByText("This account can’t review submissions.")).toBeVisible()
  await expect(page.getByLabel("Key")).toHaveCount(0)
  await page.goto("/you")
  await expect(page.getByRole("button", { name: "Sign out", exact: true })).toBeVisible()
  await expect(page.locator('a[href="/review"]')).toHaveCount(0)
})

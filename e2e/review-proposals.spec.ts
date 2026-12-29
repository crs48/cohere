import { expect } from "@playwright/test"
import { proposalRecord } from "../server/proposal-api.ts"
import { handleOf, newDid } from "../tests/helpers.ts"
import { look, REVIEW_KEY, test } from "./helpers.ts"

test("two public proposals can become a single question with both original threads", async ({
  page,
  bluesky,
}, info) => {
  await page.goto("/review")
  await page.getByLabel("Key").fill(REVIEW_KEY)
  await page.getByRole("button", { name: "Open" }).click()
  await expect(page.getByRole("heading", { name: "To review" })).toBeVisible()
  await expect.poll(() => bluesky.listeners).toBeGreaterThan(0)
  const a = `Libraries should lend out ${info.project.name} chargers.`
  const b = `Every school should have spare ${info.project.name} chargers.`
  const final = `Public places should lend out ${info.project.name} chargers.`
  for (const body of [a, b]) {
    const did = newDid()
    bluesky.people.push({ did, handle: handleOf(did) })
    const record = proposalRecord(body, "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa")
    bluesky.post(did, record.text, { record })
  }
  await page.getByRole("button", { name: "Public proposals" }).click()
  await expect(async () => {
    await page.getByRole("button", { name: "Refresh", exact: true }).click()
    await expect(page.getByLabel(b)).toBeVisible({ timeout: 800 })
  }).toPass({ timeout: 10_000 })
  await page.getByLabel(a).check()
  await page.getByLabel(b).check()
  await page.getByLabel("Final statement").fill(final)
  await page.getByRole("combobox", { name: "Topic" }).first().selectOption({ label: "Hot takes" })
  await page.getByRole("button", { name: "Publish statement" }).click()
  const confirm = page.getByRole("alertdialog")
  await expect(confirm).toContainText("2 proposals")
  await look(page)
  await confirm.getByRole("button", { name: "Publish" }).click()
  await page.getByRole("status").getByRole("button", { name: "See it" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(final)
  await page.getByRole("button", { name: "Show proposals" }).click()
  await expect(page.getByText(a, { exact: true })).toBeVisible()
  await expect(page.getByText(b, { exact: true })).toBeVisible()
})

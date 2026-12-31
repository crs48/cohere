import { expect, type Page } from "@playwright/test"
import { proposalRecord } from "../server/proposal-api.ts"
import { handleOf, newDid } from "../tests/helpers.ts"
import {
  type Bluesky,
  button,
  choose,
  enter,
  growOld,
  look,
  press,
  question,
  REVIEW_KEY,
  review,
  somebody,
  still,
  tally,
  test,
} from "./helpers.ts"

async function propose(bluesky: Bluesky, body: string, refines?: string) {
  await expect.poll(() => bluesky.listeners).toBeGreaterThan(0)
  const did = newDid()
  bluesky.people.push({ did, handle: handleOf(did) })
  const record = proposalRecord(body, "did:plc:aaaaaaaaaaaaaaaaaaaaaaaa", undefined, refines)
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

async function publish(page: Page, final: string, confirmation: string) {
  await page.getByRole("button", { name: "Publish statement" }).click()
  const confirm = page.getByRole("alertdialog")
  await expect(confirm).toContainText(confirmation)
  await look(page)
  await confirm.getByRole("button", { name: "Publish" }).click()
  await page.getByRole("status").getByRole("button", { name: "See it" }).click()
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(final)
  return (await page.locator("#question").getAttribute("data-question"))!
}

async function publishRefinement(page: Page, original: string, proposal: string, final = proposal) {
  await open(page, proposal)
  await expect(page.getByRole("link", { name: original })).toBeVisible()
  await page.getByLabel(proposal).check()
  await expect(page.getByRole("combobox", { name: "Topic" }).first()).toHaveValue("culture")
  if (final !== proposal) await page.getByLabel("Final statement").fill(final)
  return publish(page, final, original)
}

test("a proposed refinement keeps its original through review and gets answers of its own", async ({
  page,
  context,
  bluesky,
}, info) => {
  const { did } = await enter(context)
  const original = `Admission to ${info.project.name} museums should be free.`
  const proposal = `Admission to ${info.project.name} museums should be free on Sundays.`
  const final = `${info.project.name} museums should offer free admission on Sundays.`
  const id = await somebody().ask(original, "culture")
  await page.goto(`/q/${id}`)
  await press(page.getByRole("link", { name: "Propose a refinement" }))
  await expect(page).toHaveURL(`/ask?refines=${id}`)
  await expect(page.getByRole("link", { name: original })).toHaveAttribute("href", `/q/${id}`)
  const field = page.getByLabel("Your statement")
  await expect(field).toHaveValue(original)
  await expect(page.getByRole("link", { name: "Open draft in Bluesky" })).toHaveCount(0)
  await expect(page.getByRole("combobox", { name: "Topic" })).toHaveCount(0)
  await field.fill(proposal)
  const preview = `@cohere.fyi #proposal\n\n${proposal}\n\nhttps://cohere.fyi/q/${id}`
  await expect(page.getByText(preview, { exact: true })).toBeVisible()
  const draft = await page.getByRole("link", { name: "Open draft in Bluesky" }).getAttribute("href")
  expect(new URL(draft!).searchParams.get("text")).toBe(preview)
  await press(page.getByRole("button", { name: "Connect Bluesky" }))
  await press(page.getByRole("button", { name: "Continue to Bluesky" }))
  await page.getByRole("button", { name: `Authorize as ${handleOf(did)}` }).click()
  await expect(field).toHaveValue(proposal)
  await press(page.getByRole("button", { name: "Post on Bluesky" }))
  const posts = page.getByRole("list", { name: "Proposals" })
  await expect(posts.getByRole("link", { name: original })).toHaveAttribute("href", `/q/${id}`, { timeout: 12_000 })
  expect(bluesky.written.find((post) => post.did === did)?.record.text).toBe(preview)

  const child = await publishRefinement(page, original, proposal, final)
  await press(page.getByRole("link", { name: original }))
  await expect(page).toHaveURL(`/q/${id}`)
  const toggle = page.getByRole("button", { name: "1 refinement" })
  const refinements = page.getByRole("list", { name: "Refinements" })
  await expect(toggle).toHaveAttribute("aria-expanded", "false")
  await press(button(page.getByRole("article"), "Pass"))
  await expect(toggle).toHaveAttribute("aria-expanded", "true")
  await expect(refinements.getByRole("link", { name: final })).toBeVisible()
  await press(toggle)
  await expect(refinements).toBeHidden()
  await press(toggle)
  const row = question(page, child)
  await expect(row).toHaveCount(1)
  await choose(row, "Agree")
  await still(page)
  await expect(row).toBeInViewport()
  await expect.poll(() => tally(child)).toEqual([1, 0, 0])
  expect(await tally(id)).toEqual([0, 1, 0])
})

test("passing a statement on Top leads to its refinement and leaves a way to propose another", async ({
  page,
  bluesky,
}, info) => {
  const original = `All ${info.project.name} concerts should be streamed.`
  const proposal = `Sold-out ${info.project.name} concerts should be streamed.`
  const id = await somebody().suggest(original, "culture")
  await review(id, { action: "publish", body: original, topicId: "culture", priority: "high" })
  await propose(bluesky, proposal, id)
  const child = await publishRefinement(page, original, proposal)

  await growOld(page)
  await page.goto("/t/culture")
  const parent = question(page, id)
  const refine = parent.getByRole("link", { name: "Propose a refinement" })
  await expect(parent).toHaveAttribute("data-current")
  await expect(refine).toHaveAttribute("href", `/ask?refines=${id}`)
  await choose(parent, "Pass")
  await expect(question(page, child)).toHaveAttribute("data-current")
  await expect(question(page, child).getByRole("link", { name: `Refines ${original}` })).toHaveAttribute(
    "href",
    `/q/${id}`,
  )
  await still(page)
  await press(refine)
  await expect(page).toHaveURL(`/ask?refines=${id}`)
  await expect(page.getByLabel("Your statement")).toHaveValue(original)
})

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
  await publish(page, final, "2 proposals")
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

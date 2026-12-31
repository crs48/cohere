import { expect, type Page } from "@playwright/test"
import { proposalText } from "../shared/proposals.ts"
import { handleOf } from "../tests/helpers.ts"
import { enter, press, test } from "./helpers.ts"

test.use({ visitor: true })

const main = (page: Page) => page.getByRole("navigation", { name: "Main" })
const posts = (page: Page) => page.getByRole("list", { name: "Proposals" })

test("visitors can start a statement from the navigation before signing in", async ({ page }) => {
  await page.goto("/")
  const propose = page.getByRole("link", { name: "Propose a statement", exact: true })
  await expect(propose).toBeInViewport()
  await expect(propose).toContainText("Propose a statement", { useInnerText: true })
  await press(propose)
  await expect(page).toHaveURL("/ask")
  await expect(page.getByLabel("Your statement")).toBeVisible()
  await expect(page.getByRole("combobox", { name: "Topic", exact: true })).toHaveValue("")
  await expect(page.getByRole("button", { name: "Send for review" })).toBeVisible()
  await expect(page.locator("form")).not.toContainText(/\b(ask|question)\b/i)
})

test("when public proposals are off the proposals page still leads to the form", async ({ page }) => {
  await page.route("**/api/writer", (route) => route.fulfill({ json: { enabled: false, connected: false } }))
  await page.goto("/proposals")
  await expect(page.getByText(/Public proposals aren’t connected/)).toBeVisible()
  await press(page.locator("main > div").getByRole("link", { name: "Propose a statement" }))
  await expect(page).toHaveURL("/ask")
  await expect(page.getByLabel("Your statement")).toBeVisible()
})

test("reading proposals and choosing a feed do not require a Bluesky account", async ({ page }) => {
  await page.goto("/")
  await press(main(page).getByRole("link", { name: "Proposals" }))
  await expect(page).toHaveURL("/proposals")
  await expect(main(page).locator("[aria-current]")).toHaveText("Proposals")
  const tabs = page.getByRole("navigation", { name: "Show proposals" })
  for (const name of ["Popular", "Recent", "Discussed", "Integrated", "Yours"]) {
    const tab = tabs.getByRole("link", { name })
    await press(tab)
    await expect(tab).toHaveAttribute("aria-current", "true")
    if (name !== "Yours") await expect(posts(page)).toHaveAttribute("aria-busy", "false")
  }
  await expect(page.getByText("Your proposals", { exact: true })).toBeVisible()
  await expect(page.getByRole("button", { name: "Sign in with Bluesky" })).toBeVisible()
})

test("a public draft survives a cancelled connection and can still go to private review", async ({
  page,
  context,
  bluesky,
}, testInfo) => {
  const { did } = await enter(context)
  const text = `Every ${testInfo.project.name} train should have a quiet carriage`
  await page.goto("/ask?topic=culture")
  await page.getByLabel("Your statement").fill(text)
  await press(page.getByRole("link", { name: "Propose it publicly on Bluesky" }))
  await expect(page.getByLabel("Your proposal")).toHaveValue(text)
  await expect(page.getByText(proposalText(text), { exact: true })).toBeVisible()
  await press(page.getByRole("button", { name: "Connect Bluesky" }))
  await press(page.getByRole("button", { name: "Continue to Bluesky" }))
  await page.getByRole("button", { name: "Deny access" }).click()
  await expect(page.getByLabel("Your proposal")).toHaveValue(text)
  await press(page.getByRole("link", { name: "Send it privately for review instead" }))
  await expect(page.getByLabel("Topic", { exact: true })).toHaveValue("culture")
  await press(page.getByRole("button", { name: "Send for review" }))
  await expect(page.getByText("In review")).toBeVisible()
  expect([...bluesky.posts.values()].filter((post) => post.did === did)).toHaveLength(0)
})

test("only a deliberate post sends the preview, and likes and replies are public on Bluesky", async ({
  page,
  context,
  bluesky,
}, testInfo) => {
  const { did } = await enter(context)
  const text = `Every ${testInfo.project.name} library should lend musical instruments`
  const mine = () => [...bluesky.posts.values()].filter((post) => post.did === did)
  await page.goto("/proposals")
  await press(page.getByRole("link", { name: "Propose", exact: true }))
  await page.getByLabel("Your proposal").fill(text)
  await press(page.getByRole("button", { name: "Connect Bluesky" }))
  await press(page.getByRole("button", { name: "Continue to Bluesky" }))
  await page.getByRole("button", { name: `Authorize as ${handleOf(did)}` }).click()
  await expect(page.getByLabel("Your proposal")).toHaveValue(text)
  await expect(page.getByText(proposalText(text), { exact: true })).toBeVisible()
  expect(mine()).toHaveLength(0)
  await press(page.getByRole("button", { name: "Post on Bluesky" }))
  await expect(page).toHaveURL(/\/proposals\?uri=/)
  await expect(posts(page).getByRole("link", { name: text })).toBeVisible({ timeout: 12_000 })
  expect(mine()).toHaveLength(1)
  expect(mine()[0]!.record.text).toBe(proposalText(text))
  await expect(posts(page).getByRole("button", { name: /Agree|Pass|Disagree/ })).toHaveCount(0)
  const like = posts(page).getByRole("button", { name: /^Like on Bluesky/ })
  await press(like)
  const unlike = posts(page).getByRole("button", { name: /^Unlike on Bluesky/ })
  await expect(unlike).toHaveAttribute("aria-pressed", "true")
  expect([...bluesky.likes.values()]).toContain(mine()[0]!.uri)
  await press(unlike)
  await expect(like).toHaveAttribute("aria-pressed", "false")
  expect([...bluesky.likes.values()]).not.toContain(mine()[0]!.uri)
  const respond = posts(page).getByRole("button", { name: "Reply", exact: true })
  await press(respond)
  if (testInfo.project.name === "desktop") {
    await page.getByLabel(/^Reply to /).press("Escape")
    await expect(respond).toBeFocused()
    await expect(page).toHaveURL(/\/proposals\?uri=/)
    await press(respond)
  }
  const reply = "What about public libraries specifically?"
  await page.getByLabel(/^Reply to /).fill(reply)
  await press(posts(page).getByRole("button", { name: "Reply on Bluesky" }))
  await expect(posts(page).getByText(reply)).toBeVisible({ timeout: 12_000 })
  // The words are in the field before they are a post.
  await expect.poll(() => mine().length).toBe(2)
  expect(mine()[1]!.record.reply).toMatchObject({ parent: { uri: mine()[0]!.uri } })
  await press(page.getByRole("link", { name: "All proposals" }))
  await press(page.getByRole("link", { name: "Yours", exact: true }))
  await expect(posts(page).getByText(text)).toBeVisible()
  await press(main(page).getByRole("link", { name: /^You/ }))
  await press(page.getByRole("button", { name: "Disconnect Bluesky" }))
  await expect(page.getByRole("button", { name: "Connect Bluesky" })).toBeVisible()
  await expect(page.getByRole("button", { name: "Sign out" })).toBeVisible()
  expect(mine()).toHaveLength(2)
})

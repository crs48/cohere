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
  await expect(page.getByRole("button", { name: "Sign in to connect" })).toBeVisible()
  const form = page.locator("form")
  await expect(form).not.toContainText(/\b(ask|question|privately)\b|Send for review/i)
  await expect(form).toContainText("Proposals are public Bluesky posts.")
  await expect(form).toContainText("Likes help us gauge interest.")
  await expect(form).toContainText("decide whether to add your statement")
  await expect(page.getByLabel("Your statement")).toHaveAccessibleDescription(/public Bluesky posts/)
})

test("when public proposals are off visitors can draft but cannot submit", async ({ page }) => {
  // In WebKit, requests after the first page load can go through the service worker.
  await page.addInitScript(() => {
    const { fetch } = window
    window.fetch = async (to, init) =>
      new URL(to instanceof Request ? to.url : String(to), location.href).pathname === "/api/writer"
        ? Response.json({ enabled: false, connected: false })
        : fetch(to, init)
  })
  await page.goto("/proposals")
  await expect(page.getByText(/Proposals are unavailable/)).toBeVisible()
  await press(page.locator("main > div").getByRole("link", { name: "Propose a statement" }))
  await expect(page).toHaveURL("/ask")
  await page.getByLabel("Your statement").fill("Everyone should have access to a park.")
  await page.getByLabel("Topic", { exact: true }).selectOption("housing")
  await expect(page.getByText(/You can still work on this draft/)).toBeVisible()
  await expect(page.locator("form button, form a[href*=intent]")).toHaveCount(0)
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

test("a cancelled connection restores the public draft with no private fallback", async ({
  page,
  context,
  bluesky,
}, testInfo) => {
  const { did } = await enter(context)
  const text = `Every ${testInfo.project.name} train should have a quiet carriage`
  await page.goto("/ask?proposal=1&topic=culture")
  await page.getByLabel("Your statement").fill(text)
  await expect(page.getByLabel("Your statement")).toHaveValue(text)
  await expect(page.getByText(proposalText(text, "culture"), { exact: true })).toBeVisible()
  await press(page.getByRole("button", { name: "Connect Bluesky" }))
  await press(page.getByRole("button", { name: "Continue to Bluesky" }))
  await page.getByRole("button", { name: "Deny access" }).click()
  await expect(page.getByLabel("Your statement")).toHaveValue(text)
  await expect(page.getByLabel("Topic", { exact: true })).toHaveValue("culture")
  await expect(page.getByRole("button", { name: "Connect Bluesky" })).toBeVisible()
  await expect(page.locator("form")).not.toContainText(/privately|Send for review/i)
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
  await press(
    page.getByRole("link", {
      name: testInfo.project.use.isMobile ? "Propose a statement" : "Propose on Bluesky",
      exact: true,
    }),
  )
  await page.getByLabel("Topic", { exact: true }).selectOption("culture")
  await page.getByLabel("Your statement").fill(text)
  await press(page.getByRole("button", { name: "Connect Bluesky" }))
  await press(page.getByRole("button", { name: "Continue to Bluesky" }))
  await page.getByRole("button", { name: `Authorize as ${handleOf(did)}` }).click()
  await expect(page.getByLabel("Your statement")).toHaveValue(text)
  await expect(page.getByText(proposalText(text, "culture"), { exact: true })).toBeVisible()
  const draft = page.getByRole("link", { name: "Open draft in Bluesky" })
  const href = await draft.getAttribute("href")
  expect(new URL(href!).searchParams.get("text")).toBe(proposalText(text, "culture"))
  await page.getByLabel("Your statement").press("Enter")
  await expect(page.getByLabel("Your statement")).toHaveValue(text)
  expect(mine()).toHaveLength(0)
  await press(page.getByRole("button", { name: "Post on Bluesky" }))
  await expect(page).toHaveURL(/\/proposals\?uri=/)
  await expect(posts(page).getByRole("link", { name: text })).toBeVisible({ timeout: 12_000 })
  await expect(posts(page).getByRole("link", { name: "Culture and tradition" })).toHaveAttribute("href", "/t/culture")
  expect(mine()).toHaveLength(1)
  expect(mine()[0]!.record.text).toBe(proposalText(text, "culture"))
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

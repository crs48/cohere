import { expect } from "@playwright/test"
import { backgroundOf, idsOf, installed, press, question, rows, still, test } from "./helpers.ts"

/**
 * A visit to the live site. Nobody signs in, because that takes a real account on Bluesky, so
 * nothing is answered and nothing is left behind.
 * Start it on GitHub under Actions, Live, or from here:
 *
 *   LIVE_URL=https://cohere.fyi npm run e2e
 */

// A topic for each device, because they run at the same time.
const TOPICS: Record<string, string> = { iphone: "friendship", android: "space", desktop: "aging" }

test("a visitor can read everything, with a connection and without", async ({ page, isMobile }, testInfo) => {
  test.setTimeout(120_000)
  const topic = `/t/${TOPICS[testInfo.project.name]}`

  await test.step("a first visit shows questions", async () => {
    await page.goto("/", { waitUntil: "commit" })
    await expect(rows(page).first()).toBeVisible()
  })

  await page.goto(topic)
  const ids = await idsOf(rows(page))
  const [first] = ids as [string]
  await test.step("a question has a page of its own", async () => {
    const text = (await question(page, first).getByRole("heading").textContent())!
    await page.goto(`/q/${first}`)
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(text)
  })

  await test.step("and a picture of its own for wherever its link is shared", async () => {
    // As a link preview reads it: the page from the server, and then the picture it names. A question in letters
    // that the font lacks rightly shows the picture of the site, so this takes the first one that is drawn.
    let address = new URL("/og.png", page.url())
    for (const id of ids.slice(0, 5)) {
      const html = await (await page.request.get(`/q/${id}`)).text()
      address = new URL(html.match(/<meta property="og:image" content="([^"]*)">/)![1]!)
      if (address.pathname === `/q/${id}.png`) break
    }
    expect(address.pathname).toMatch(/^\/q\/[\w-]+\.png$/)
    // Its own picture, and not the one of the site, which is where it would be sent if this one could not be made.
    const picture = await page.request.get(address.href, { maxRedirects: 0 })
    expect([picture.status(), picture.headers()["content-type"]]).toEqual([200, "image/png"])
    expect(picture.headers()["cache-control"]).toContain("immutable")
    const bytes = await picture.body()
    expect([bytes.readUInt32BE(16), bytes.readUInt32BE(20)]).toEqual([1200, 630])
  })

  // Not every topic has something to read yet.
  await page.goto("/t/oceans")
  const [known] = (await idsOf(rows(page))) as [string]
  await test.step("it says what there is to know about a question", async () => {
    await still(page)
    const words = question(page, known).getByRole("heading").getByRole("link")
    if (isMobile) await press(question(page, known).getByRole("button", { name: "Background" }))
    else await words.hover({ position: { x: 30, y: 10 } })
    const about = isMobile ? page.getByRole("dialog") : page.getByRole("complementary", { name: "Background" })
    await expect(about).toContainText(backgroundOf(known).about.replace(/\[(\d)\]/g, "$1"), { timeout: 20_000 })
  })
  await test.step("and what people say about it on Bluesky", async () => {
    const reply = page.waitForResponse((response) => new URL(response.url()).pathname === `/api/talk/${known}`)
    await page.goto(`/q/${known}`)
    expect((await reply).status()).toBe(200)
    const talk = page.getByRole("region", { name: /on Bluesky$/i })
    // Where people can post from here, there is a field for that, and the way to Bluesky is the link below it.
    const way = talk.getByRole("link", { name: /^(Talk about it on Bluesky|Write it on Bluesky instead)$/ })
    await expect(way).toHaveAttribute("href", /^https:\/\/bsky\.app\/intent\/compose\?text=/)
    await expect(talk).not.toContainText(/can’t be loaded right now|doesn’t answer right now/)
  })

  await installed(page)
  await page.context().setOffline(true)
  await test.step("without a connection it opens all the same", async () => {
    await page.goto(topic)
    await expect(question(page, first)).toBeVisible()
    await expect(page.getByText("Offline", { exact: true })).toBeVisible()
  })
  await page.context().setOffline(false)
  await test.step("and it notices when there is one again", async () => {
    await expect(page.getByText("Offline", { exact: true })).toBeHidden({ timeout: 20_000 })
  })

  // This is as far as it goes without an account. Bluesky has looked at who we say we are by then.
  await test.step("Bluesky lets people sign in here", async () => {
    // Its page is enough. What that page loads and does is none of our business.
    await page.route("https://bsky.social/@atproto/**", (route) => route.abort())
    await page.getByRole("button", { name: "Sign in", exact: true }).click()
    await page.getByRole("dialog").getByRole("button", { name: "Continue with Bluesky" }).click()
    await expect(page).toHaveURL(/^https:\/\/bsky\.social\/oauth\/authorize\?/, { timeout: 20_000 })
  })
})

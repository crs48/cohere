import { expect, type Locator, type Page } from "@playwright/test"
import { plain } from "../src/lib/citing.ts"
import {
  backgroundOf,
  button,
  growOld,
  idsOf,
  installed,
  look,
  openQuestions,
  press,
  question,
  reach,
  rows,
  somebody,
  still,
  test,
  translate,
} from "./helpers.ts"

// What there is to know about a question: on a card beside it for a mouse and for the keys, on a sheet for a finger, and
// all of it on its own page. Hardly any of this changes anything, so these tests can share their topics with others.

const card = (page: Page): Locator => page.getByRole("complementary", { name: "Background" })
const sheet = (page: Page): Locator => page.getByRole("dialog")
const sign = (row: Locator): Locator => row.getByRole("button", { name: "Background" })
/** The words of a text, and between them the numbers. */
const written = (text: string): string => text.replace(/\[(\d)\]/g, "$1")

/** The mouse goes to the words of a question, and stays there. */
async function rest(page: Page, id: string): Promise<{ x: number; y: number }> {
  const words = await question(page, id)
    .getByRole("heading")
    .getByRole("link")
    .evaluate((link) => {
      const { left, top, height } = link.getClientRects()[0]!
      return { x: left + 30, y: top + height / 2 }
    })
  await page.mouse.move(words.x, words.y, { steps: 4 })
  return words
}
/** All of it is in this browser, moments after a first visit. */
const kept = (page: Page) =>
  expect
    .poll(
      () =>
        page.evaluate(async () => {
          const all = await indexedDB.databases()
          if (!all.some(({ name }) => name === "cohere:backgrounds")) return 0
          return new Promise<number>((done) => {
            const opening = indexedDB.open("cohere:backgrounds")
            opening.onsuccess = () => {
              const counting = opening.result.transaction("rows").objectStore("rows").count()
              counting.onsuccess = () => {
                opening.result.close()
                done(counting.result)
              }
            }
          })
        }),
      { timeout: 20_000 },
    )
    .toBeGreaterThan(50)

test.describe("with a mouse", () => {
  test.skip(({ isMobile }) => isMobile, "phones have none")

  test("whoever rests on the words of a question sees what there is to know about it", async ({ page }) => {
    await page.goto("/t/ai-governance?show=all")
    await still(page)
    const ids = await idsOf(rows(page))
    const id = ids[3]!
    const { about, agree, disagree, origin, links } = backgroundOf(id)
    const next = ids[4]!
    // Going by is not enough.
    for (const each of ids.slice(0, 3)) await rest(page, each)
    await page.mouse.move(2, 300)
    await page.waitForTimeout(700)
    await expect(card(page)).toHaveCount(0)

    await rest(page, id)
    await expect(card(page)).toBeVisible()
    await expect(sign(question(page, id))).toHaveAttribute("aria-expanded", "true")
    for (const text of [about, agree, disagree, origin]) await expect(card(page)).toContainText(plain(text))
    for (const { from } of links) await expect(card(page).getByRole("list", { name: "Sources" })).toContainText(from)
    await expect(card(page)).toContainText("Researched and written by AI. It can be wrong.")
    await expect(card(page)).toContainText("Click or press O for all of it")
    // It is only there to be read.
    await expect(card(page).locator("a, button")).toHaveCount(0)

    // It stays while the mouse is on its way to the answers, and is gone as soon as that is somewhere else.
    await button(question(page, id), "Agree").hover()
    await page.waitForTimeout(300)
    await expect(card(page)).toBeVisible()
    await rest(page, next)
    await expect(question(page, next)).toHaveAttribute("data-current")
    await expect(card(page)).not.toContainText(plain(about))
    await page.mouse.move(2, 5, { steps: 3 })
    await expect(card(page)).toHaveCount(0)
  })

  test("it is never in the way: a mouse goes right through it, on to the next question", async ({ page }) => {
    await page.goto("/t/protecting-democracy?show=all")
    await still(page)
    const [first, second, third] = (await idsOf(rows(page))) as [string, string, string]
    await rest(page, first)
    await expect(card(page)).toContainText(plain(backgroundOf(first).about))
    await still(page)
    // There is no room above the first one, so it covers those that come next.
    const over = (await card(page).boundingBox())!
    for (const id of [second, third]) {
      const { y, height } = (await question(page, id).boundingBox())!
      expect([over.y < y + height, over.y + over.height > y], "it covers it").toEqual([true, true])
    }
    await rest(page, second)
    await expect(question(page, second)).toHaveAttribute("data-current")
    await expect(card(page)).toContainText(plain(backgroundOf(second).about))
    // A click goes to whatever is below it as well.
    const { x, y } = await rest(page, third)
    await page.mouse.click(x, y)
    await expect(page).toHaveURL(`/q/${third}`)
  })

  test("all of it is there at once, beside its question, wherever that is and however low the window", async ({
    page,
  }) => {
    for (const [width, height] of [
      [1440, 900],
      [1280, 720],
      [1280, 600],
      [1024, 700],
    ] as const) {
      await page.setViewportSize({ width, height })
      await page.goto("/t/climate-action?show=all")
      await still(page)
      const ids = await idsOf(rows(page))
      for (const id of [ids[0]!, ids[4]!, ids[7]!]) {
        await question(page, id).evaluate((row) => row.scrollIntoView({ block: "center" }))
        await rest(page, id)
        await expect(card(page)).toContainText(plain(backgroundOf(id).about))
        await still(page)
        const [over, row] = [(await card(page).boundingBox())!, (await question(page, id).boundingBox())!]
        expect(over.y + over.height <= row.y || over.y >= row.y + row.height, "it is beside the question").toBe(true)
        expect(over.y).toBeGreaterThanOrEqual(0)
        expect(over.x + over.width).toBeLessThanOrEqual(width)
        expect(over.y + over.height).toBeLessThanOrEqual(height)
        // Right in the middle of a low window it may leave out who says so, but nothing else.
        const mayBeHidden = height < 720 ? "li" : ""
        const [hidden, clipped] = await card(page).evaluate(
          (it, mayBeHidden) => [
            [...it.querySelectorAll("p, li")]
              .filter((each) => each.getClientRects().length === 0 && !(mayBeHidden && each.matches(mayBeHidden)))
              .map((each) => each.textContent),
            it.scrollHeight - it.clientHeight,
          ],
          mayBeHidden,
        )
        expect([hidden, clipped]).toEqual([[], 0])
        await page.mouse.move(2, 5)
        await expect(card(page)).toHaveCount(0)
      }
    }
  })

  test("it does not get in the way of an answer, and Escape sends away the card and nothing else", async ({ page }) => {
    await page.goto("/t/ai-jobs?show=all")
    await still(page)
    const [first, second] = (await idsOf(rows(page))) as [string, string]
    await rest(page, second)
    await expect(card(page)).toBeVisible()
    await page.keyboard.press("Escape")
    await expect(card(page)).toHaveCount(0)
    await expect(page).toHaveURL("/t/ai-jobs?show=all")
    // The mouse is still there. That is no reason to bring it back, not even if the hand is not quite still.
    const words = await rest(page, second)
    await page.mouse.move(words.x + 8, words.y)
    await page.waitForTimeout(800)
    await expect(card(page)).toHaveCount(0)

    await rest(page, first)
    await expect(card(page)).toBeVisible()
    await button(question(page, first), "Agree").click()
    await expect(card(page)).toHaveCount(0)
    await expect(button(question(page, first), "Agree")).toHaveAttribute("aria-pressed", "true")
  })

  test("the sign beside a question shows it at once, and once more sends it away", async ({ page }) => {
    await page.goto("/t/ai-safety")
    await still(page)
    const row = rows(page).nth(1)
    // At its edge, where there are no words to rest on.
    await row.hover({ position: { x: 4, y: 6 } })
    await sign(row).click()
    await expect(card(page)).toBeVisible()
    await look(page)
    await sign(row).click()
    await expect(card(page)).toHaveCount(0)
    // Many people tap twice where once would do.
    await look(page)
    await sign(row).dblclick()
    await page.waitForTimeout(600)
    await expect(card(page)).toBeVisible()
  })
})

test.describe("with a keyboard", () => {
  test.skip(({ isMobile }) => isMobile, "phones have none")

  test("I shows it, and it goes along from one question to the next", async ({ page }) => {
    await page.goto("/t/climate-action")
    await rows(page).first().waitFor()
    const [first, second, third] = (await idsOf(rows(page))) as [string, string, string]
    await page.keyboard.press("i")
    await expect(card(page)).toContainText(plain(backgroundOf(first).about))
    // It does not come up where the focus is, so whoever listens is told.
    await expect(page.locator("p[aria-live=polite]")).toContainText(plain(backgroundOf(first).about))
    await page.keyboard.press("j")
    await expect(card(page)).toContainText(plain(backgroundOf(second).about))
    await expect(card(page)).toHaveCount(1)
    // An answer leads on to the next one as well.
    await page.keyboard.press("a")
    await expect(button(question(page, second), "Agree")).toHaveAttribute("aria-pressed", "true")
    await expect(card(page)).toContainText(plain(backgroundOf(third).about))

    await page.keyboard.press("Escape")
    await expect(card(page)).toHaveCount(0)
    await expect(question(page, third).getByRole("heading").getByRole("link")).toBeFocused()
    await page.keyboard.press("i")
    await expect(card(page)).toBeVisible()
    await page.keyboard.press("i")
    await expect(card(page)).toHaveCount(0)

    // It only goes along with the keys. Whoever takes the mouse wants to go on without it.
    await page.keyboard.press("i")
    await expect(card(page)).toBeVisible()
    const { x, y } = (await question(page, first).boundingBox())!
    await page.mouse.move(x + 4, y + 4)
    await page.mouse.move(x + 6, y + 24, { steps: 3 })
    await expect(question(page, first)).toHaveAttribute("data-current")
    await expect(card(page)).toHaveCount(0)
    await page.keyboard.press("j")
    await page.keyboard.press("j")
    await expect(question(page, third)).toHaveAttribute("data-current")

    // On its own page, all of it is there already, and I leads to it.
    await page.keyboard.press("o")
    await expect(page).toHaveURL(`/q/${third}`)
    await expect(page.getByRole("region", { name: "Background" })).toBeVisible()
    await page.keyboard.press("i")
    await expect(page.getByRole("region", { name: "Background" })).toBeFocused()
    await expect(card(page)).toHaveCount(0)
  })

  test("in a page that the browser translates, it still says what belongs to the question", async ({ page }) => {
    await translate(page)
    await page.goto("/t/energy")
    await rows(page).first().waitFor()
    const ids = (await idsOf(rows(page))).slice(0, 4)
    await page.keyboard.press("i")
    for (const [at, id] of ids.entries()) {
      if (at > 0) await page.keyboard.press("j")
      await expect(card(page).locator(".about")).toHaveText(plain(backgroundOf(id).about))
      await expect(card(page).locator(".about")).toHaveCount(1)
    }
  })
})

test.describe("with a finger", () => {
  test.skip(({ isMobile }) => !isMobile, "this is for phones")

  for (const old of [false, true]) {
    test(`the small book brings up all of it${old ? ", on an old phone too" : ""}`, async ({ page }) => {
      if (old) await growOld(page)
      // Somebody posts something in the end, so each has a topic of its own.
      const topic = old ? "/t/pollution" : "/t/oceans"
      await page.goto(topic)
      await still(page)
      const [first, second] = (await idsOf(rows(page))) as [string, string]
      const { about, agree, disagree, origin, facts, links } = backgroundOf(second)
      const row = question(page, second)
      const words = (await row.getByRole("heading").textContent())!
      await reach(row)
      await press(sign(row))
      await expect(sheet(page)).toBeVisible()
      await expect(sheet(page).getByRole("heading").first()).toHaveText(words)
      for (const text of [about, agree, disagree, origin, facts]) await expect(sheet(page)).toContainText(written(text))
      const sources = sheet(page).locator(".links a")
      await expect(sources).toHaveCount(links.length)
      expect(await sources.evaluateAll((all) => all.map((link) => link.getAttribute("href")))).toEqual(
        links.map(({ url }) => url),
      )
      // It is a card on its own, and it can be longer than the screen.
      await still(page)
      const [box, view] = [(await sheet(page).boundingBox())!, page.viewportSize()!]
      expect(box.y).toBeGreaterThan(0)
      expect(Math.round(box.y + box.height)).toBeLessThanOrEqual(view.height)
      expect(await sheet(page).evaluate((it) => it.scrollWidth - it.clientWidth)).toBeLessThanOrEqual(0)

      // Going back takes away the sheet, and not the list.
      await page.goBack()
      await expect(sheet(page)).toHaveCount(0)
      await expect(page).toHaveURL(topic)
      await expect(row).toHaveAttribute("data-current")
      await look(page)
      await press(sign(row))
      await expect(sheet(page)).toBeVisible()
      await look(page)
      await press(sheet(page).getByRole("button", { name: "Close" }))
      await expect(sheet(page)).toHaveCount(0)
      // Whoever listens to the page goes on where they were.
      await expect(sign(row)).toBeFocused()

      // The next one says what belongs to that one.
      await reach(question(page, first))
      await press(sign(question(page, first)))
      await expect(sheet(page)).toContainText(written(backgroundOf(first).about))
      await look(page)
      // Nobody has said anything about it yet, so it leads to where somebody can: the field on its own page.
      await expect(sheet(page).getByRole("link", { name: "Talk about it" })).toHaveAttribute("href", `/q/${first}#talk`)
      const on = sheet(page).getByRole("link", { name: /on Bluesky$/ })
      somebody().say("Has anybody thought of this?", first)
      await expect(on).toHaveText("1 post on Bluesky")
      await press(on)
      await expect(page).toHaveURL(`/q/${first}#talk`)
      await expect(page.getByRole("region", { name: "1 post on Bluesky" })).toBeInViewport()
    })
  }
})

test.describe("with a finger on a large screen", () => {
  test.use({ hasTouch: true, viewport: { width: 1180, height: 820 } })
  test.skip(({ isMobile }) => isMobile, "a phone has a small one")

  test("all of it comes up in the middle, and stays there if the screen is turned", async ({ page }) => {
    await page.goto("/t/water")
    await still(page)
    const id = (await idsOf(rows(page)))[2]!
    const { about, facts, links } = backgroundOf(id)
    const row = question(page, id)
    await row.getByRole("heading").tap()
    await expect(row).toHaveAttribute("data-current")
    // A finger that rests on the words has not asked for anything.
    await expect(card(page)).toHaveCount(0)
    await look(page)
    await sign(row).tap()
    await expect(sheet(page)).toContainText(written(about))
    await expect(sheet(page)).toContainText(written(facts))
    await expect(sheet(page).locator(".links a")).toHaveCount(links.length)
    await expect(card(page)).toHaveCount(0)
    await still(page)
    const box = (await sheet(page).boundingBox())!
    expect(Math.abs(box.x + box.width / 2 - 590)).toBeLessThan(2)
    expect([box.y >= 0, box.y + box.height <= 820]).toEqual([true, true])

    await page.setViewportSize({ width: 820, height: 1180 })
    await still(page)
    await expect(sheet(page)).toContainText(written(about))
    await page.setViewportSize({ width: 1180, height: 820 })
    await sheet(page).getByRole("button", { name: "Close" }).tap()
    await expect(sheet(page)).toHaveCount(0)
    await expect(sign(row)).toBeFocused()
  })
})

test("on its own page there is all of it, and every number leads to where it is from", async ({ page }) => {
  const id = "food-farming-1"
  const { about, agree, disagree, origin, facts, links } = backgroundOf(id)
  await page.goto(`/q/${id}`)
  const background = page.getByRole("region", { name: "Background" })
  for (const text of [about, agree, disagree, origin, facts]) await expect(background).toContainText(written(text))
  await expect(background).toContainText("It can be wrong, so every number leads to where it is from.")
  const numbers = background.locator("p a.cite")
  expect(await numbers.count()).toBeGreaterThan(0)
  for (const number of await numbers.all()) {
    const { url, title, from } = links[Number(await number.textContent()) - 1]!
    await expect(number).toHaveAttribute("href", url)
    await expect(number).toHaveAccessibleName(
      new RegExp(`^Source \\d: ${title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}, `),
    )
    await expect(number).toHaveAccessibleName(new RegExp(`${from.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`))
    await expect(number).toHaveAttribute("rel", "noopener noreferrer")
  }
  await expect(background.getByRole("listitem")).toHaveCount(links.length)
})

test("it is there without a connection as well, for questions that nobody has looked at yet", async ({
  page,
  context,
}) => {
  await page.goto("/t/wildlife")
  await installed(page)
  await kept(page)
  await context.setOffline(true)
  await page.goto("/q/justice-1")
  const background = page.getByRole("region", { name: "Background" })
  await expect(background).toContainText(written(backgroundOf("justice-1").facts))
})

test("whoever has no connection and no copy of it hears that, and it comes up later", async ({ page, context }) => {
  // It cannot be kept here, so each question asks for its own.
  await page.addInitScript(() => {
    const { open } = IDBFactory.prototype
    IDBFactory.prototype.open = function (name, version) {
      if (name === "cohere:backgrounds") throw new DOMException("Not here", "SecurityError")
      return open.call(this, name, version)
    }
  })
  await page.goto("/t/ai-creativity")
  await installed(page)
  const [first] = (await idsOf(rows(page))) as [string]
  await context.setOffline(true)
  await question(page, first).getByRole("heading").getByRole("link").click()
  await expect(page).toHaveURL(`/q/${first}`)
  const background = page.getByRole("region", { name: "Background" })
  await expect(background).toContainText("This can’t be loaded right now.")
  await context.setOffline(false)
  await expect(background).toContainText(written(backgroundOf(first).about), { timeout: 15_000 })
})

test("nobody has looked into what visitors ask, so there is no sign of it", async ({ page, isMobile }, testInfo) => {
  const text = `Is this ${testInfo.project.name} question new?`
  const id = await somebody().ask(text, "hot-takes")
  await page.goto("/t/hot-takes?sort=new")
  const row = question(page, id)
  await reach(row)
  await expect(row.getByRole("button", { name: "Sit with it" })).toBeVisible()
  await expect(sign(row)).toHaveCount(0)
  if (!isMobile) {
    await row.getByRole("heading").getByRole("link").focus()
    await page.keyboard.press("i")
    await page.waitForTimeout(500)
    await expect(card(page)).toContainText("Nobody has looked into this question yet.")
  }
  await page.goto(`/q/${id}`)
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(text)
  await expect(page.getByRole("region", { name: "Background" })).toHaveCount(0)
})

test("and so it is with any other question that nobody has looked into yet", async ({ page, isMobile }) => {
  const [id] = openQuestions()
  test.skip(id === undefined, "somebody has looked into all of them")
  await page.goto(`/t/${id!.replace(/-\d+$/, "")}`)
  const row = question(page, id!)
  await reach(row)
  await expect(row.getByRole("button", { name: "Sit with it" })).toBeVisible()
  await expect(sign(row)).toHaveCount(0)
  if (!isMobile) {
    await rest(page, id!)
    await page.waitForTimeout(1000)
    await expect(card(page)).toHaveCount(0)
  }
  await page.goto(`/q/${id}`)
  await expect(page.getByRole("region", { name: /on Bluesky$/i })).toBeVisible()
  await expect(page.getByRole("region", { name: "Background" })).toHaveCount(0)
})

test.describe("for whoever is not signed in", () => {
  test.use({ visitor: true })

  test("it is there just the same", async ({ page, isMobile }) => {
    await page.goto("/t/ai-companions")
    await still(page)
    const row = rows(page).nth(1)
    const [, id] = (await idsOf(rows(page))) as [string, string]
    await reach(row)
    await press(sign(row))
    const { about } = backgroundOf(id)
    await (isMobile
      ? expect(sheet(page)).toContainText(written(about))
      : expect(card(page)).toContainText(plain(about)))
    await page.goto(`/q/${id}`)
    await expect(page.getByRole("region", { name: "Background" })).toContainText(written(backgroundOf(id).facts))
  })
})

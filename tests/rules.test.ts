import assert from "node:assert/strict"
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { comparedWithPage, comparedWithPlace, keptOut } from "../scripts/background/links.ts"
import * as names from "../scripts/background/names.ts"
import * as numbers from "../scripts/background/numbers.ts"
import { read } from "../scripts/background/pages.ts"
import { check } from "../scripts/background/rules.ts"
import { ROOT, readSeed } from "../scripts/background/seed.ts"
import { plain } from "../scripts/background/sources.ts"
import type { Background, Source } from "../shared/background.ts"

/** The rules of seed/background/README.md, as far as a program can check them without the network. */

const TODAY = "2026-12-28"

/** One that keeps every rule. The town is made up, so that nobody takes it for a fact. */
const good = (): Background => ({
  about:
    "Some towns close their main square to cars, so that people can walk, sit and trade there. Deliveries are still let in early in the morning.",
  origin:
    "The town of Evenwick closed its market square to cars in 2019, after a vote of its council.[1] Other towns in the valley followed.[1]",
  agree:
    "A square without cars is quieter and safer, and children can play there. Cafes put out tables, and people stay longer and meet each other.",
  disagree:
    "People who cannot walk far need to park close by. Shops fear for customers who come by car, and the traffic may only move to the next street.",
  facts:
    "A count of 2021 found 30 percent more people on the square than before.[2] Of 40 shops that were asked in 2022, 22 said that they sold more, and 11 said less.[3]",
  links: [
    { kind: "wiki", title: "Pedestrian zone", url: "https://en.wikipedia.org/wiki/Pedestrian_zone", from: "Wikipedia" },
    { kind: "data", title: "People on the square", url: "https://example.org/count", from: "Evenwick", date: "2021" },
    {
      kind: "news",
      title: "What the shops say",
      url: "https://example.org/shops",
      from: "Valley News",
      date: "2022-05-17",
    },
  ],
})

/** What is wrong with a good one after somebody has spoiled it. */
function spoiled(spoil: (background: Background) => void): string[] {
  const background = good()
  spoil(background)
  return check(background, TODAY).wrong
}
const withLink = (changes: Record<string, unknown>) => spoiled(({ links }) => Object.assign(links[1]!, changes))
const withAddress = (url: string) => withLink({ url })

test("every background in the repository keeps to the rules of the guide", () => {
  const { statements, misplaced } = readSeed()
  assert.deepEqual(misplaced, [])
  const written = statements.filter(({ background }) => background)
  assert.ok(written.length > 0)
  for (const { id, background } of written) assert.deepEqual(check(background).wrong, [], id)
})

test("the example in the guide keeps to them as well", async () => {
  const guide = await readFile(join(ROOT, "seed", "background", "README.md"), "utf8")
  const example = JSON.parse(guide.match(/```json\n([\s\S]*?)\n```/)![1]!) as Record<string, Background>
  assert.ok(Object.keys(example).length > 0)
  for (const [id, background] of Object.entries(example))
    assert.deepEqual(check(background), { wrong: [], look: [] }, id)
})

test("a good one has nothing wrong with it", () => {
  assert.deepEqual(check(good(), TODAY), { wrong: [], look: [] })
})

test("a text has to fit on the card, and to be worth the room", () => {
  assert.match(spoiled((b) => (b.about = "Too short to say what it is about.")).join(), /about has 34 characters/)
  assert.match(
    spoiled((b) => (b.agree = `${b.agree} ${b.agree}`)).join(),
    /agree has 277 characters without its marks, and should have 50 to 240/,
  )
  // The marks do not count: they are not on the card.
  assert.deepEqual(
    spoiled((b) => (b.facts = b.facts.replaceAll("[2]", "[2][1][3][2][1][3][2][1][3][2][1][3][2][1][3][2][1][3]"))),
    [],
  )
  assert.deepEqual(
    spoiled((b) => delete (b as Partial<Background>).origin),
    ["origin is missing"],
  )
  assert.deepEqual(
    spoiled((b) => Object.assign(b, { note: "to myself" })),
    ['there is no such field as "note"'],
  )
})

test("it is plain text, in the signs that the site uses everywhere", () => {
  const withAbout = (more: string) => spoiled((b) => (b.about = `${b.about} ${more}`)).join()
  assert.match(withAbout("Some like it — some do not."), /about has a dash or a semicolon/)
  assert.match(withAbout("Some like it; some do not."), /about has a dash or a semicolon/)
  assert.match(withAbout("It's a square."), /about has straight quotation marks or apostrophes/)
  assert.match(withAbout("It is *very* quiet."), /about has something in it that is not plain text/)
  assert.match(withAbout("See https://example.org."), /about has something in it that is not plain text/)
  assert.match(withAbout("It is  quiet."), /about has spaces or line breaks too many/)
  assert.match(withAbout("It is quiet"), /about does not end with a full stop/)
  assert.equal(withAbout("It’s “quiet”, they say."), "")
})

test("words that say nothing are left out, and so are words that will be wrong in a year", () => {
  const withAgree = (more: string) => spoiled((b) => (b.agree = `${more} ${b.agree}`)).join()
  assert.match(withAgree("This is a complex issue."), /agree: "complex issue" says nothing/)
  assert.match(withAgree("It sparks debate."), /agree: "sparks debate" says nothing/)
  assert.match(withAgree("Many towns have recently done it."), /agree: "recently" will be wrong in a year/)
  assert.match(withAgree("This year it is the fashion."), /agree: "This year" will be wrong in a year/)
})

test("every number names its source, and every mark leads to a link", () => {
  assert.match(
    spoiled((b) => (b.origin = b.origin.replace(".[1] Other", ". Other"))).join(),
    /origin: this has a number/,
  )
  assert.match(spoiled((b) => (b.facts = b.facts.replace("[3]", "[4]"))).join(), /facts: there is no link 4/)
  assert.match(spoiled((b) => (b.facts = b.facts.replace(".[3]", " [3]."))).join(), /facts: a mark comes right after/)
  const unsourced = "People like squares without cars. Nobody has counted how many of them there are in the world."
  assert.deepEqual(
    spoiled((b) => (b.facts = unsourced)),
    ["facts has no source"],
  )
  // A sentence that begins with a sum of money is a sentence of its own.
  assert.match(spoiled((b) => (b.facts = `${b.facts} $5 million went into it.`)).join(), /"\$5 million went into it\."/)
})

test("sentences are short, and the words are the writer’s own", () => {
  const long = Array.from({ length: 33 }, () => "word").join(" ")
  assert.match(spoiled((b) => (b.about = `It goes on. A ${long}.`)).join(), /about: this sentence is too long/)
  const quoted = "The mayor called it “the best thing that this town has done in many long years”."
  assert.match(spoiled((b) => (b.about = `${b.about} ${quoted}`)).join(), /about: that is too much of somebody else's/)
  assert.deepEqual(
    spoiled((b) => (b.about = `${b.about} People call it “the living room of the town”.`)),
    [],
  )
})

test("both sides get about the same room", () => {
  const short = "A square without cars is quieter and safer for everybody."
  assert.match(spoiled((b) => (b.agree = short)).join(), /agree has 57 characters and disagree 141/)
})

test("three to seven links, and no more than two of them to Wikipedia", () => {
  assert.match(spoiled((b) => b.links.pop()).join(), /it has 2 links, and should have 3 to 7/)
  const more = (n: number): Source => ({
    kind: "read",
    title: `Page ${n}`,
    url: `https://example.org/${n}`,
    from: "Somebody",
  })
  assert.match(spoiled((b) => b.links.push(...[1, 2, 3, 4, 5].map(more))).join(), /it has 8 links/)
  const wiki = (name: string): Source => ({
    ...good().links[0]!,
    title: name,
    url: `https://en.wikipedia.org/wiki/${name}`,
  })
  assert.match(spoiled((b) => b.links.push(wiki("Square"), wiki("Car"))).join(), /3 of its links go to Wikipedia/)
  assert.match(spoiled((b) => b.links.push({ ...b.links[1]! })).join(), /link 4: the same page is there twice/)
})

test("a link says what it is, who it is from, and when it came out", () => {
  assert.match(withLink({ kind: "blog" }).join(), /link 2: "blog" is not one of wiki, news, study/)
  assert.match(withLink({ title: "" }).join(), /link 2: the title is missing or longer than 120 characters/)
  assert.match(withLink({ from: "x".repeat(41) }).join(), /link 2: from is missing or longer than 40 characters/)
  assert.match(withLink({ title: "The mayor's square" }).join(), /link 2: title has straight quotation marks/)
  assert.match(withLink({ date: undefined }).join(), /link 2: it needs a date, at least the year/)
  for (const date of ["May 2021", "2021-5", "2026-12-29", "2027"])
    assert.match(
      withLink({ date }).join(),
      /should look like 2026, 2026-08 or 2026-08-02, and not be in the future/,
      date,
    )
  for (const date of ["1789", "2026-12", TODAY]) assert.deepEqual(withLink({ date }), [], date)
  assert.match(withLink({ note: "good" }).join(), /link 2: there is no such field as "note"/)
  assert.match(spoiled(({ links }) => (links[0]!.from = "Wikipedia, the free encyclopedia")).join(), /from should be/)
})

test("an address leads to one page that says it, and is written one way", () => {
  assert.match(withAddress("not an address").join(), /link 2: that is no address/)
  assert.match(withAddress("https://example.org/").join(), /that is a home page/)
  assert.match(withAddress("https://example.org/search?q=squares").join(), /that is a list of results/)
  assert.match(withAddress("https://example.org/amp/count").join(), /that is the AMP version of a page/)
  assert.match(withAddress("https://www.reddit.com/r/towns/comments/1").join(), /www.reddit.com is no source for this/)
  assert.match(withAddress("https://en.wikipedia.org/wiki/Square").join(), /its kind should be wiki/)
  assert.match(withLink({ kind: "wiki" }).join(), /wiki is for the English Wikipedia/)
  assert.match(withLink({ kind: "post" }).join(), /post is for x.com and bsky.app/)
  const tracked = "http://m.example.org/count?utm_source=letter&page=2#more"
  assert.match(withAddress(tracked).join(), /write the address like this: https:\/\/example.org\/count\?page=2$/)
  assert.equal(plain("https://youtu.be/dQw4w9WgXcQ?si=abc"), "https://www.youtube.com/watch?v=dQw4w9WgXcQ")
  assert.equal(plain("https://twitter.com/somebody/status/1?s=20"), "https://x.com/somebody/status/1")
  assert.equal(plain("https://en.m.wikipedia.org/wiki/Square"), "https://en.wikipedia.org/wiki/Square")
})

test("a page that most people have to pay for is something to look at, and not a mistake", () => {
  const background = good()
  background.links[2]!.url = "https://www.nytimes.com/2022/05/17/world/squares.html"
  const { wrong, look } = check(background, TODAY)
  assert.deepEqual(wrong, [])
  assert.match(look.join(), /link 3: most people cannot read www.nytimes.com without paying/)
})

test("whatever somebody has put in the file, it says what is wrong with it", () => {
  for (const nothing of [null, undefined, "a text", 7, []]) assert.ok(check(nothing, TODAY).wrong.length > 5)
  const odd = { ...good(), facts: 7, links: [null, "a link", { url: 7 }] }
  const { wrong } = check(odd, TODAY)
  assert.ok(wrong.includes("facts is missing") && wrong.includes("link 3: that is no address"), wrong.join("\n"))
})

test("a text has its place: under the topic of its statement, and in the order of the statements", async () => {
  const root = await mkdtemp(join(tmpdir(), "cohere-rules-"))
  const statements = (...ids: string[]) => ids.map((id) => ({ id, body: `This is the statement ${id}.` }))
  const topics = [
    { id: "squares", name: "Squares", description: "", questions: statements("squares-1", "squares-2", "streets-9") },
    { id: "streets", name: "Streets", description: "", questions: statements("streets-1") },
  ]
  const write = (name: string, content: unknown) => writeFile(join(root, "seed", name), JSON.stringify(content))
  try {
    await mkdir(join(root, "seed", "background"), { recursive: true })
    await write("questions.json", [{ id: "town", name: "Town", description: "", topics }])
    await write("background/squares.json", { "squares-2": good(), "squares-1": good() })
    // How an id begins does not say where it belongs. The topic that the statement is listed under does.
    await write("background/streets.json", { "streets-9": good() })
    await write("background/lanes.json", {})
    assert.deepEqual(readSeed(root).misplaced, [
      "seed/background/squares.json: keep the statements in the order of seed/questions.json",
      "seed/background/streets.json: streets-9 is no statement of the topic streets in seed/questions.json",
      "seed/background/lanes.json is not called like a topic",
    ])
    await write("background/squares.json", { "squares-1": good(), "streets-9": good() })
    await Promise.all(["streets", "lanes"].map((topic) => rm(join(root, "seed", "background", `${topic}.json`))))
    const seed = readSeed(root)
    assert.deepEqual(seed.misplaced, [])
    assert.deepEqual(
      seed.statements.map(({ id, background }) => [id, background !== undefined]),
      [
        ["squares-1", true],
        ["squares-2", false],
        ["streets-9", true],
        ["streets-1", false],
      ],
    )
    await writeFile(join(root, "seed", "background", "squares.json"), '{ "squares-1": ')
    assert.throws(() => readSeed(root), /^Error: seed\/background\/squares.json cannot be read: /)
  } finally {
    await rm(root, { recursive: true })
  }
})

test("what a page calls itself and what a link calls it have to be the same", () => {
  const video: Source = {
    kind: "video",
    title: "Why squares matter",
    url: "https://www.youtube.com/watch?v=a",
    from: "Town TV",
    date: "2021-03",
  }
  const there = { title: "Why Squares Matter | Town TV", from: "Town TV", date: "2021-03-09" }
  assert.deepEqual(comparedWithPlace(video, video.url, there), { wrong: [], look: [] })
  assert.match(
    comparedWithPlace(video, video.url, { ...there, title: "Cars" }).wrong.join(),
    /the title of that video is: Cars/,
  )
  assert.match(
    comparedWithPlace(video, video.url, { ...there, from: "Somebody" }).wrong.join(),
    /that video is from: Somebody/,
  )
  assert.match(
    comparedWithPlace(video, video.url, { ...there, date: "2022-01-05" }).wrong.join(),
    /came out on 2022-01-05/,
  )

  const wiki: Source = {
    kind: "wiki",
    title: "Parkinson’s law",
    url: "https://en.wikipedia.org/wiki/Parkinson's_law",
    from: "Wikipedia",
  }
  const article = { title: "Parkinson's law", from: "Wikipedia", address: wiki.url }
  assert.deepEqual(comparedWithPlace(wiki, wiki.url, article).wrong, [])
  assert.deepEqual(comparedWithPlace({ ...wiki, title: "Parkinson’s Law" }, wiki.url, article).wrong, [
    "the title should be: Parkinson’s law",
  ])
  assert.match(comparedWithPlace(wiki, wiki.url, { ...article, isList: true }).wrong.join(), /only a list of meanings/)
  const moved = { ...article, address: "https://en.wikipedia.org/wiki/Parkinson's_Law" }
  assert.match(comparedWithPlace(wiki, wiki.url, moved).wrong.join(), /write the address like this: .*Law$/)

  const news = good().links[2]!
  const page = {
    status: 200,
    url: news.url,
    kind: "text/html",
    title: "What the shops say - Valley News",
    headline: "",
    date: "2022-05-17",
    text: "",
  }
  assert.deepEqual(comparedWithPage(news, page), { wrong: [], look: [] })
  assert.match(
    comparedWithPage(news, { ...page, title: "Sports of the week" }).wrong.join(),
    /that page is called: Sports/,
  )
  // Some sites call every page the same in the title, and only say in the heading what it is.
  assert.deepEqual(comparedWithPage(news, { ...page, title: "News", headline: "What the shops say" }).wrong, [])
  assert.match(
    comparedWithPage(news, { ...page, date: "2019-01-01" }).look.join(),
    /the page says 2019-01-01, and you say/,
  )
  assert.match(
    comparedWithPage(news, { ...page, url: "https://example.org/" }).look.join(),
    /it leads to the front page/,
  )
})

test("a site that keeps a program out is not a broken link", () => {
  const link = good().links[2]!
  const there = { status: 200, url: link.url, kind: "text/html", title: link.title, headline: "", date: "", text: "" }
  assert.equal(keptOut(link, { ...there, status: 403 }), "403")
  assert.equal(keptOut(link, { ...there, status: 0, problem: "no answer in time" }), "no answer in time")
  // It says that all is well, and shows a puzzle in the place of the page.
  assert.equal(keptOut(link, { ...there, title: "Checking your browser" }), "it only says “Checking your browser”")
  assert.equal(keptOut(link, { ...there, title: "" }), "it says nothing")
  // A page that only a browser can fill, and a file, are there all the same.
  assert.equal(keptOut(link, there), undefined)
  assert.equal(keptOut(link, { ...there, kind: "application/pdf", title: "" }), undefined)
  assert.equal(keptOut(link, { ...there, title: "Sports of the week", text: "word ".repeat(200) }), undefined)
})

test("a page is read without its menus, and says its title and its day in its head", () => {
  const body = `<html><head><title>Shops - Valley News</title>
    <meta property="og:title" content="What the shops say &amp; why">
    <meta content='2022-05-17T08:00:00Z' property='article:published_time'></head>
    <body><nav><p>Home</p></nav><h1>What the shops say</h1><p>Of 40 shops, <b>22</b> sold more.</p>
    <script>let x = "<p>not this</p>"</script><p>Eleven sold&nbsp;less.</p></body></html>`
  const { title, headline, date, text } = read({
    status: 200,
    url: "https://example.org/shops",
    kind: "text/html",
    body,
  })
  assert.deepEqual([title, headline, date], ["What the shops say & why", "What the shops say", "2022-05-17"])
  assert.equal(text, "What the shops say\nOf 40 shops, 22 sold more.\nEleven sold less.")
})

test("a number can be on a page in another way than in the sentence", () => {
  const page = numbers.flat("About 1,200 people came, and 1.2 million watched. Two thirds liked it — 31% did not.")
  assert.deepEqual(numbers.numbersIn("In 2021, 1,200 people came. That is 1.5 times as many."), ["2021", "1200", "1.5"])
  // 12 is there as well: a sentence may say 12 hundred where the page says 1,200.
  for (const there of ["1200", "1200000", "2", "31", "12"]) assert.equal(numbers.says(page, there), true, there)
  for (const missing of ["120", "3", "1.3", "2021"]) assert.equal(numbers.says(page, missing), false, missing)
  assert.deepEqual(numbers.near(page, "1190"), ["1200"])
})

test("a name can be on a page in another word, and the first word of a sentence is mostly none", () => {
  assert.deepEqual(names.namesIn("In Denmark, the Folketing voted on it in May."), ["denmark", "folketing"])
  assert.deepEqual(names.namesIn("Evenwick’s mayor is José Müller-Lüdenscheidt."), ["jose", "muller-ludenscheidt"])
  assert.deepEqual(names.namesIn("Britain left, and France stayed."), ["britain", "france"])
  const page = names.flat("The Danish parliament, the Folketing, and the UK’s House of Commons")
  for (const there of ["denmark", "folketing", "britain"]) assert.equal(names.says(page, there), true, there)
  for (const missing of ["france", "sweden"]) assert.equal(names.says(page, missing), false, missing)
})

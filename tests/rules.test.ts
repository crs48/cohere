import assert from "node:assert/strict"
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { checked, isCommand, noSuch, typed } from "../scripts/background/commands.ts"
import { check, summed } from "../scripts/background/rules.ts"
import { ROOT, readSeed, type Seed, type Statement } from "../scripts/background/seed.ts"
import { shown } from "../scripts/background/show.ts"
import { plain } from "../scripts/background/sources.ts"
import { listed, todo } from "../scripts/background/todo.ts"
import { askedByVisitor, checkBody, tidyBody } from "../shared/ask.ts"
import type { Background, Source, SourceKind } from "../shared/background.ts"
import { good, TODAY } from "./good.ts"

/**
 * The rules of seed/background/README.md, as far as a program can check them without the network, and whether the
 * texts in the repository keep them. How the tool reads other people's pages is in reading.test.ts.
 */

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

test("every command that the guide and AGENTS.md name is one that npm can run", async () => {
  const { scripts } = JSON.parse(await readFile(join(ROOT, "package.json"), "utf8")) as {
    scripts: Record<string, string>
  }
  for (const file of ["AGENTS.md", join("seed", "background", "README.md")]) {
    const named = [...(await readFile(join(ROOT, file), "utf8")).matchAll(/npm run ([\w:-]+)/g)].map(
      ([, name]) => name!,
    )
    assert.ok(named.includes("background"), file)
    for (const name of named) assert.ok(scripts[name], `${file} names “npm run ${name}”, and there is no such script`)
  }
})

/**
 * The two that follow are what the site itself asks of the files in seed/, which is less than the guide asks. They
 * are here because they only read those files. So whoever writes a text can run them without a database.
 */
interface Area {
  topics: { id: string; questions: { id: string; body: string }[] }[]
}
const areas = async (): Promise<Area[]> => JSON.parse(await readFile(join(ROOT, "seed", "questions.json"), "utf8"))

test("every starter question follows the rules everybody else has to follow", async () => {
  const questions = (await areas()).flatMap((area) => area.topics.flatMap((topic) => topic.questions))
  assert.ok(questions.length >= 400)
  for (const { id, body } of questions) {
    assert.equal(checkBody(body), null, id)
    assert.equal(tidyBody(body), body, id)
    assert.equal(askedByVisitor(id), false, id)
  }
  assert.equal(new Set(questions.map((q) => q.id)).size, questions.length)
})

/** So many letters there is room for on the card beside a question. What is known has a place only on its own page. */
const ROOM = { about: 270, agree: 245, disagree: 245, origin: 330, facts: 500 }

test("whatever it says about a starter question is complete, and every number in it leads somewhere", async () => {
  const kinds: Record<SourceKind, true> = {
    wiki: true,
    news: true,
    study: true,
    data: true,
    law: true,
    opinion: true,
    read: true,
    video: true,
    post: true,
  }
  const topics = new Map((await areas()).flatMap((area) => area.topics.map((topic) => [topic.id, topic])))
  const directory = join(ROOT, "seed", "background")
  // The guide for whoever writes them is in the same folder, and it is no topic.
  const files = (await readdir(directory)).filter((file) => file.endsWith(".json"))
  for (const file of files) {
    const topic = topics.get(file.replace(/\.json$/, ""))
    assert.ok(topic, `${file} is not called like a topic`)
    const texts = JSON.parse(await readFile(join(directory, file), "utf8")) as Record<string, Background>
    for (const [id, { links, ...about }] of Object.entries(texts)) {
      assert.ok(
        topic.questions.some((question) => question.id === id),
        `${id} is not a question in ${topic.id}`,
      )
      assert.deepEqual(Object.keys(about).sort(), ["about", "agree", "disagree", "facts", "origin"], id)
      for (const [name, text] of Object.entries(about)) {
        assert.ok(text.trim() === text && text.length >= 40 && text.length <= 600, `${id}: how long ${name} is`)
        // The card beside a question shows all of it at once, and nobody can scroll there (see src/components/peek.tsx).
        const { length } = text.replace(/\[\d+\]/g, "")
        assert.ok(length <= ROOM[name as keyof typeof ROOM], `${id}: ${name} has ${length} letters`)
        for (const [mark, number] of text.matchAll(/\[(\d+)\]/g))
          assert.ok(links[Number(number) - 1], `${id}: ${mark} in ${name} leads nowhere`)
      }
      assert.ok(links.length > 0, `${id} has no links`)
      assert.equal(new Set(links.map(({ url }) => url)).size, links.length, `${id} has the same link twice`)
      for (const { kind, title, url, from, date } of links) {
        assert.ok(kinds[kind], `${id}: "${kind}" is not a kind of link`)
        assert.ok(title && from, `${id}: ${url} has no name`)
        assert.match(url, /^https?:\/\/[^\s]+$/, id)
        assert.equal(new URL(url).href, url, id)
        if (date !== undefined) assert.match(date, /^\d{4}(-\d\d(-\d\d)?)?$/, `${id}: ${url}`)
      }
    }
  }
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
  // It names the sign, because one “#” in a long text is hard to find.
  assert.match(withAbout("It is *very* quiet."), /about has something in it that is not plain text: \*(,|$)/)
  assert.match(withAbout("People write #NoCars."), /about has something in it that is not plain text: #(,|$)/)
  assert.match(withAbout("See https://example.org."), /about has something in it that is not plain text: https:(,|$)/)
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
  // “To date” is surely “until now” at the end of what is said, and before a few words like “has” and “there”.
  // People also go out to date.
  assert.match(withAgree("It is the biggest change to date."), /agree: "to date" will be wrong in a year/)
  assert.match(withAgree("No town to date has opened it again."), /agree: "to date" will be wrong in a year/)
  assert.match(withAgree("No town to date had opened it again."), /agree: "to date" will be wrong in a year/)
  assert.match(withAgree("To date there is no count of them."), /agree: "To date" will be wrong in a year/)
  assert.equal(withAgree("The young want room to date and to dance."), "")
})

test("“to date” in any other place is something to look at, in a reason as well", () => {
  const withAbout = (sentence: string) =>
    check(
      { ...good(), about: `Some towns close their main square to cars, so that people can walk there. ${sentence}` },
      TODAY,
    )
  const asks = (name: string) =>
    `${name}: is “to date” meant as “until now”? Then it will be wrong in a year. Say when, like “in 2026”`
  const untilNow = [
    "The largest count to date found that most shops on the square sold more.",
    "To date the town has kept its square closed to all cars.",
    "Evenwick is to date the only town in the valley that has closed its square.",
    "It is the largest trial to date and the first of its kind in the valley.",
  ]
  for (const sentence of untilNow) assert.deepEqual(withAbout(sentence), { wrong: [], look: [asks("about")] }, sentence)
  // Nobody is “up to date” until now, a custom may date from a year or back to it, and two people date and dance.
  const other = [
    "The young want room to date and to dance on the square in the evening.",
    "The custom is said to date from the time when the market was held there.",
    "The rules are said to date back to the first market on the square.",
    "The town keeps its list of closed streets up to date for everybody to see.",
  ]
  for (const sentence of other) assert.deepEqual(withAbout(sentence), { wrong: [], look: [] }, sentence)
  // Where it is refused, that is all there is to say.
  assert.deepEqual(withAbout("No town has opened its square again to date.").look, [])
  // A reason will be read in a year as well. That is another matter than “now”, which is how people talk.
  const agree = good().agree.replace("Cafes put out", "Cafes have to date put out")
  assert.deepEqual(check({ ...good(), agree }, TODAY), { wrong: [], look: [asks("agree")] })
})

test("the word “now” is something to look at where a text reports, and nothing to put right", () => {
  const withNow = (name: "about" | "origin" | "agree" | "facts") => {
    const background = good()
    background[name] = background[name].replace(/^(\S+) /, "$1 now ")
    return check(background, TODAY)
  }
  for (const name of ["about", "origin", "facts"] as const)
    assert.deepEqual(withNow(name), {
      wrong: [],
      look: [`${name}: will “now” still be true in a year? If it may not be, say when, like “in 2026”`],
    })
  // It is the same word where a sentence begins with it.
  assert.deepEqual(check({ ...good(), about: `${good().about} Now most shops there sell more.` }, TODAY).look, [
    "about: will “now” still be true in a year? If it may not be, say when, like “in 2026”",
  ])
  // In a reason, it is how people talk: “whatever we open now will run for decades”.
  assert.deepEqual(withNow("agree"), { wrong: [], look: [] })
  assert.deepEqual(check({ ...good(), about: `${good().about} Nobody knows how it began.` }, TODAY).look, [])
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
  // Of a long sentence it shows the part with the number, because that is what the writer has to find.
  const reason =
    "A square that has gone without cars for years is quieter and safer, and no shop on it has ever lost more than 5 of its customers."
  assert.deepEqual(
    spoiled((b) => (b.agree = reason)),
    ['agree: this has a number but no source: "…shop on it has ever lost more than 5 of its customers."'],
  )
})

test("a full stop after a single letter or a title does not end a sentence", () => {
  const origins = [
    "In 1961, John F. Kennedy told Americans to ask what they could do for their country.[1] Others followed.[1]",
    "In 1986, the U.S. Congress closed the square in front of its own house to all cars for good.[1]",
    "The law is of 1889, and Dr. Otto von Evenwick signed it in the old town hall on the square.[1]",
    "In 2011 the court in St. Louis followed, and so did the courts of two other towns nearby.[1]",
  ]
  for (const origin of origins)
    assert.deepEqual(
      spoiled((b) => (b.origin = origin)),
      [],
      origin,
    )
  for (const title of ["Mr", "Mrs", "Ms", "Prof", "Jr", "Sr"]) {
    const signed = `The law is of 1889, and ${title}. Otto von Evenwick signed it in the old town hall on the square.[1]`
    assert.deepEqual(
      spoiled((b) => (b.origin = signed)),
      [],
      title,
    )
  }
  // With a mark behind it, such a full stop ends a sentence after all, and the next one stands alone.
  const ended = "For a time, the square was run by the U.S.[1] In 1986 that ended, and Evenwick got it back."
  assert.deepEqual(
    spoiled((b) => (b.origin = ended)),
    ['origin: this has a number but no source: "In 1986 that ended, and Evenwick got it back."'],
  )
  // A word in capital letters is no short form, so a full stop after “EU” or “NASA” ends a sentence as before.
  for (const name of ["EU", "NASA"]) {
    const counted = `In 2021, 30 percent more people came to the square from the ${name}.`
    assert.deepEqual(
      spoiled((b) => (b.origin = `${counted} Most of them stayed for the day, a count found.[2]`)),
      [`origin: this has a number but no source: "${counted}"`],
    )
  }
  // The limit of 32 words is counted as before, up to such a full stop. Otherwise a text that passed would fail.
  const words = (count: number, word: string) => Array.from({ length: count }, () => word).join(" ")
  const long = `${words(20, "word")} in the U.S. ${words(14, "Word")}.`
  assert.deepEqual(
    spoiled((b) => (b.about = long)),
    [],
  )
  assert.match(spoiled((b) => (b.about = `${words(33, "word")}.`)).join(), /about: this sentence is too long/)
})

test("a short form that may end a sentence after all is something to look at, if a number is left without a mark", () => {
  const looks = (facts: string) => {
    const { wrong, look } = check({ ...good(), facts }, TODAY)
    assert.deepEqual(wrong, [], facts)
    return look
  }
  const asks = (alone: string) => `facts: is “${alone}” a sentence of its own? Then its number needs a mark`
  // Each of these may be two sentences, and then the first has a number and no mark. Only a person can tell.
  const ends = [
    "In 2025, 8,750 adults were asked by a center in Washington, D.C.",
    "In 2025, 30 percent more people than before came to the U.S.",
    "In 2025, the wish to reach 91 was told to John Gramlich Jr.",
    "In 2025, 91 was the wish of the people who were asked in group B.",
    "In 1961, John F.",
  ]
  for (const end of ends)
    assert.deepEqual(
      looks(`${end} Kennedy and his people had asked every one of them without any promise at all.[3]`),
      [asks(end)],
    )
  // Of a long one, its beginning and its end are shown, because the question is where it begins and ends.
  const long = "In 2025, the largest count that the town has ever made found 8,750 adults in Washington, D.C."
  assert.deepEqual(looks(`${long} They had been asked without any promise.[3]`), [
    asks("In 2025, the largest count that … 8,750 adults in Washington, D.C."),
  ])
  // Where two short forms follow each other, each is asked about, with all that would then be a sentence before it.
  const two = "In 1961, John F. Kennedy came to Washington, D.C. He had asked them without any promise at all.[3]"
  assert.deepEqual(looks(two), [asks("In 1961, John F."), asks("In 1961, John F. Kennedy came to Washington, D.C.")])
  // The number may come after the short form, and the mark before it.
  const after = "The square, which was opened in 1950,[2] was run by the U.S. In 1986 it got 40 new benches."
  assert.deepEqual(looks(`${after} More people came from then on, the town says.[2]`), [
    asks("In 1986 it got 40 new benches."),
  ])
  // A mark before a name does not stand for what comes after the name, if the name ends a sentence.
  const between = "In 1961,[2] John F. Kennedy came to 40 squares in Washington, D.C. He liked them all, he said.[3]"
  assert.deepEqual(looks(between), [asks("Kennedy came to 40 squares in Washington, D.C.")])
  // Nothing is asked where the number has its mark, where there is no number, or after a title, which a name follows.
  const none = [
    "For a time, the square was run by the U.S. Congress, which closed it to all cars for good in 1986.[2]",
    "For years the square was run by the U.S. Evenwick got it back in the end, as its council had asked.[2]",
    "The law is of 1889, and Dr. Otto von Evenwick signed it in the old town hall on the square.[2]",
    "In 1950,[2] Dr. Otto von Evenwick ran 40 squares in Washington, D.C. They were closed later on.[3]",
  ]
  for (const facts of none) assert.deepEqual(looks(facts), [], facts)
  // A sentence without any mark is refused as it is, and nothing more is asked about it.
  const bare = "In 1961, John F. Kennedy came to the square with 40 of his people. They liked it, a count found.[3]"
  assert.deepEqual(check({ ...good(), facts: bare }, TODAY), {
    wrong: [
      'facts: this has a number but no source: "In 1961, John F. Kennedy came to the square with 40 of his people."',
    ],
    look: [],
  })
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
  assert.match(
    withLink({ from: "x".repeat(41) }).join(),
    /link 2: from is missing or longer than 40 characters\. A longer name has to be shortened/,
  )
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

test("an address that the tests will not take is something to look at", () => {
  const withUrl = (url: string) => {
    const background = good()
    background.links[1]!.url = url
    return check(background, TODAY)
  }
  // As a browser shows it, which is not as a program writes it.
  const shown = withUrl("https://example.org/wiki/Émile_Durkheim")
  assert.deepEqual(shown.wrong, [])
  assert.match(
    shown.look.join(),
    /link 2: the tests take this address only as a program writes it: \S+\/%C3%89mile_Durkheim$/,
  )
  assert.match(
    withUrl("https://EXAMPLE.org/count").look.join(),
    /as a program writes it: https:\/\/example.org\/count$/,
  )
  assert.match(withUrl("mailto:somebody@example.org").look.join(), /link 2: that is no address of a page on the web/)
  assert.deepEqual(withUrl("https://example.org/count?page=2"), { wrong: [], look: [] })
  // An address that has to be written differently anyway gets that said once, and not a second way to write it.
  assert.deepEqual(withUrl("https://EXAMPLE.org/count?utm_source=letter"), {
    wrong: ["link 2: write the address like this: https://example.org/count"],
    look: [],
  })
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

test("a file that is not written like the others is something to look at, and not a mistake", async () => {
  const root = await mkdtemp(join(tmpdir(), "cohere-rules-"))
  const questions = ["squares-1", "streets-1", "lanes-1"].map((id) => ({ id, body: `This is the statement ${id}.` }))
  const topics = questions.map((question) => ({
    id: question.id.slice(0, -2),
    name: "",
    description: "",
    questions: [question],
  }))
  const write = (name: string, content: string) => writeFile(join(root, "seed", name), content)
  const { about, origin, links, ...rest } = good()
  try {
    await mkdir(join(root, "seed", "background"), { recursive: true })
    await write("questions.json", JSON.stringify([{ id: "town", name: "Town", description: "", topics }]))
    await write("background/squares.json", `${JSON.stringify({ "squares-1": good() }, null, 2)}\n`)
    // The same text with its fields in another order, and one that a program wrote on a single line.
    const mixed = {
      "streets-1": { origin, about, ...rest, links: links.map(({ kind, ...link }) => ({ ...link, kind })) },
    }
    await write("background/streets.json", `${JSON.stringify(mixed, null, 2)}\n`)
    await write("background/lanes.json", JSON.stringify({ "lanes-1": good() }))
    const { statements, misplaced, untidy } = readSeed(root)
    // It says where the file begins to differ, because that may be one sign in a thousand lines.
    assert.deepEqual(untidy, [
      { file: "seed/background/lanes.json", where: "from line 1 on" },
      { file: "seed/background/streets.json", where: "from line 3 on" },
    ])
    assert.deepEqual(misplaced, [])
    for (const { id, background } of statements) assert.deepEqual(check(background, TODAY).wrong, [], id)
    // Many programs write ’ as an escape, and leave out the last line break. Both are the same text.
    const quiet = { ...good(), origin: `${good().origin} It’s been quiet since.` }
    const tidy = `${JSON.stringify({ "squares-1": quiet }, null, 2)}\n`
    await write("background/squares.json", tidy.replace("’", "\\u2019"))
    await write("background/streets.json", tidy.replace("squares-1", "streets-1").trimEnd())
    await write("background/lanes.json", tidy.replace("squares-1", "lanes-1"))
    assert.deepEqual(readSeed(root).untidy, [
      { file: "seed/background/squares.json", where: "from line 4 on" },
      { file: "seed/background/streets.json", where: "at its end" },
    ])
    // A line break too many is at the end as well, and no line that anybody could point at.
    await write("background/streets.json", `${tidy.replace("squares-1", "streets-1")}\n`)
    // The fields of a link have their order too: this one has its kind last, and nothing else is different.
    const turned = { "lanes-1": { ...good(), links: links.map(({ kind, ...link }) => ({ ...link, kind })) } }
    await write("background/lanes.json", `${JSON.stringify(turned, null, 2)}\n`)
    assert.deepEqual(readSeed(root).untidy.slice(0, 1).concat(readSeed(root).untidy.slice(2)), [
      { file: "seed/background/lanes.json", where: "from line 10 on" },
      { file: "seed/background/streets.json", where: "at its end" },
    ])
  } finally {
    await rm(root, { recursive: true })
  }
})

test("a text is shown with how long it is, and how long it should be", () => {
  const topic = { id: "squares", name: "Squares", description: "", questions: [] }
  const statement = { id: "squares-1", body: "A square is better without cars.", topic, area: { ...topic, topics: [] } }
  const lines = shown({ ...statement, background: good() })
  assert.equal(lines.length, 11)
  assert.equal(lines[0], "## squares-1: A square is better without cars.")
  // The marks do not count: they are not on the card.
  assert.equal(lines[2], `ORIGIN (127 characters, should have 60 to 320): ${good().origin}`)
  assert.match(lines[5]!, /^FACTS \(155 characters, should have 90 to 440\): A count of 2021 found/)
  assert.equal(lines[6], "LINKS (3, should have 3 to 7):")
  assert.equal(lines[8], "  [2] data | People on the square | Evenwick | 2021 | https://example.org/count")
  assert.deepEqual(shown(statement), [
    "## squares-1: A square is better without cars.",
    "It has no background yet.",
    "",
  ])
  // Whatever somebody has put in the file, it shows what is there.
  const odd = { ...good(), about: "A", facts: 7, links: [null] } as unknown as Background
  assert.deepEqual(shown({ ...statement, background: odd }).slice(5, 8), [
    "FACTS (missing):",
    "LINKS (1, should have 3 to 7):",
    "  [1] null",
  ])
  assert.equal(shown({ ...statement, background: odd })[1], "ABOUT (1 character, should have 60 to 260): A")
})

test("the last line of a check does not say that all is well when a text is missing or out of place", () => {
  assert.deepEqual(summed(212, 0, []), ["212 texts: nothing to put right."])
  assert.deepEqual(summed(1, 0, []), ["1 text: nothing to put right."])
  assert.deepEqual(summed(3, 2, []), ["3 texts: 2 to put right."])
  assert.deepEqual(summed(2, 0, ["housing-7: it has no background yet"]), [
    "2 texts: nothing to put right in them. But, as said above:",
    "  - housing-7: it has no background yet",
  ])
  const order = "seed/background/squares.json: keep the statements in the order of seed/questions.json"
  assert.deepEqual(summed(1, 1, [order]), ["1 text: 1 to put right in it. But, as said above:", `  - ${order}`])
})

test("`check` says how the named texts are, how their files alone are written, and whether anything is to be put right", () => {
  const area = { id: "town", name: "Town", topics: [] }
  const text = (name: string, background?: Background): Statement => {
    const topic = { id: name, name, description: "", questions: [] }
    return { id: `${name}-1`, body: `This is the statement ${name}-1.`, topic, area, background }
  }
  const seed: Seed = {
    statements: [
      text("squares", good()),
      text("streets", good()),
      text("lanes"),
      text("paths", { ...good(), agree: 7 } as unknown as Background),
    ],
    misplaced: [],
    untidy: [{ file: "seed/background/streets.json", where: "from line 3 on" }],
  }
  assert.deepEqual(checked(seed, ["squares-1"]), {
    lines: ["squares-1: ok", "1 text: nothing to put right."],
    isFine: true,
  })
  // A file that is only written differently is something to look at, and it is said to whoever asks for its texts.
  const untidy = checked(seed, ["streets"])
  assert.match(
    untidy.lines[1]!,
    /^\(look\) seed\/background\/streets\.json is not written like the other files, from line 3 on: /,
  )
  assert.deepEqual(
    [untidy.lines.length, untidy.lines[0], untidy.lines[2]],
    [3, "streets-1: ok", "1 text: nothing to put right."],
  )
  assert.equal(untidy.isFine, true)
  // A text that was asked for by its id and is not there is something to put right, and so is one that breaks a rule.
  assert.deepEqual(checked(seed, ["squares-1", "lanes-1"]), {
    lines: [
      "lanes-1: it has no background yet",
      "squares-1: ok",
      "1 text: nothing to put right in it. But, as said above:",
      "  - lanes-1: it has no background yet",
    ],
    isFine: false,
  })
  assert.deepEqual(checked(seed, ["paths"]), {
    lines: ["paths-1: 1 to put right", "  - agree is missing", "1 text: 1 to put right."],
    isFine: false,
  })
  // With no name, it is all of them. That a statement has no text yet is then nothing to say.
  const all = checked(seed, [])
  assert.deepEqual([all.lines.length, all.lines.at(-1), all.isFine], [6, "3 texts: 1 to put right.", false])
})

test("a word that the tool does not know is said, and no command runs without it", () => {
  assert.deepEqual(typed(["facts", "aging", "--passages"]), {
    command: "facts",
    names: ["aging"],
    options: ["--passages"],
  })
  assert.deepEqual(typed(["read", "https://example.org/a", "40"]), {
    command: "read",
    names: ["https://example.org/a", "40"],
    options: [],
  })
  // A slip of the hand would run the command without the option, and a program that asked for JSON would get a list.
  const unknown: [string[], string][] = [
    [["todo", "--jsno"], 'There is no option "--jsno" for "todo". It has --json.'],
    [["links", "aging", "--passages"], 'There is no option "--passages" for "links". It has --all.'],
    [["facts", "--al"], 'There is no option "--al" for "facts". It has --passages and --all.'],
    [["check", "--all"], 'There is no option "--all" for "check". It has none.'],
  ]
  for (const [words, message] of unknown) assert.throws(() => typed(words), { message })
  // Whoever asks for the help gets it with nothing above it, and that is no mistake.
  for (const words of [[], ["help"], ["--help"], ["-h"], ["links", "aging", "--help"]])
    assert.deepEqual(noSuch(typed(words).command), [], words.join(" "))
  // A command that there is not is named, above the help.
  assert.deepEqual(noSuch(typed(["lnks", "aging", "--al"]).command), ['There is no command "lnks".', ""])
  assert.deepEqual(noSuch(typed(["--all", "links"]).command), [
    'There is no command "--all". The command comes first, and its options after it.',
    "",
  ])
  assert.deepEqual(["links", "constructor", "help"].map(isCommand), [true, false, false])
})

test("whoever asks what is missing is told how much of the whole topic that is", () => {
  const topic = {
    id: "squares",
    name: "Squares",
    description: "Squares, and who may use them",
    questions: ["squares-1", "squares-2", "squares-3"].map((id) => ({ id, body: `This is the statement ${id}.` })),
  }
  const area = { id: "town", name: "Town", topics: [topic] }
  const all: Statement[] = topic.questions.map((question, at) => ({
    ...question,
    topic,
    area,
    background: at === 0 ? good() : undefined,
  }))
  assert.deepEqual(listed(todo(all, all)), [
    "\nTown",
    "\n  squares: Squares. 2 of 3 to write, into seed/background/squares.json",
    "  (Squares, and who may use them)",
    "    squares-2  This is the statement squares-2.",
    "    squares-3  This is the statement squares-3.",
    "\n1 of 3 statements have a background, and 2 do not.",
  ])
  // Asked about one statement, it still says how many of its topic are missing, and counts the one as one.
  assert.deepEqual(listed(todo(all, [all[2]!])).slice(1), [
    "\n  squares: Squares. 2 of 3 to write, into seed/background/squares.json",
    "  (Squares, and who may use them)",
    "    squares-3  This is the statement squares-3.",
    "\n0 of 1 statement has a background, and 1 does not.",
  ])
  assert.deepEqual(listed(todo(all, [all[0]!])), ["\n1 of 1 statement has a background, and 0 do not."])
})

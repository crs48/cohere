import type { Background } from "../shared/background.ts"

/** The day on which the tests of the rules are run, so that they hold on every other day as well. */
export const TODAY = "2026-12-28"

/** One that keeps every rule. The town is made up, so that nobody takes it for a fact. */
export const good = (): Background => ({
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

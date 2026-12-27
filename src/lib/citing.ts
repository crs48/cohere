/** The parts of a text: words, and the number of a link wherever it says "[2]". */
export const split = (text: string): (string | number)[] =>
  text
    .split(/\[(\d{1,2})\]/)
    .map((part, at) => (at % 2 === 0 ? part : Number(part)))
    .filter((part) => part !== "")

/** The same for somebody who listens. */
export const plain = (text: string): string => text.replace(/\[\d{1,2}\]/g, "")

/** 2026, Aug 2026 or Aug 2, 2026, depending on how much of it is known. */
export function sayDate(date: string): string {
  const [year, month, day] = date.split("-").map(Number)
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC",
    year: "numeric",
    ...(month && { month: "short" }),
    ...(day && { day: "numeric" }),
  }).format(Date.UTC(year!, (month ?? 1) - 1, day ?? 1))
}

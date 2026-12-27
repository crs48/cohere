import {
  AtSign,
  BookOpen,
  ChartColumn,
  CirclePlay,
  FileText,
  FlaskConical,
  Landmark,
  type LucideIcon,
  Newspaper,
  Quote,
} from "lucide-react"
import type { ReactNode } from "react"
import { Glyph } from "@/components/glyph"
import { sayDate, split } from "@/lib/citing"
import { cn } from "@/lib/utils"
import { useBackground } from "@/sync/client"
import type { Background, Source, SourceKind } from "../../shared/background.ts"
import type { Known } from "../sync/backgrounds.ts"

const KINDS: Record<SourceKind, [LucideIcon, string]> = {
  wiki: [BookOpen, "Encyclopedia"],
  news: [Newspaper, "News"],
  study: [FlaskConical, "Study"],
  data: [ChartColumn, "Numbers"],
  law: [Landmark, "Law"],
  opinion: [Quote, "Opinion"],
  read: [FileText, "Article"],
  video: [CirclePlay, "Video"],
  post: [AtSign, "Post"],
}

/** Opens beside this page. Whoever is linked to does not get to know on which question somebody was reading. */
const AWAY = { target: "_blank", rel: "noopener noreferrer" } as const

/** Some words, and wherever they say "[2]", the way to the second of the links. */
export function Cited({ text, links }: { text: string; links: Source[] }) {
  return split(text).map((part, at) => {
    if (typeof part === "string") return part
    const source = links[part - 1]
    if (!source) return null
    const { from, title, url } = source
    return (
      <a
        // biome-ignore lint/suspicious/noArrayIndexKey: the words of a text stay in their order
        key={at}
        href={url}
        {...AWAY}
        className="cite"
        aria-label={`Source ${part}: ${title}, ${from}`}
        data-tip={from}
        data-tip-above
      >
        {part}
      </a>
    )
  })
}

export function Part({ title, children, className }: { title: string; children: ReactNode; className?: string }) {
  return (
    <section className={className}>
      <h3 className="part-title">{title}</h3>
      {children}
    </section>
  )
}

/** What speaks for it and against it, in the same order and the same colours as the answers. */
export function Sides({ background: { agree, disagree, links } }: { background: Background }) {
  const sides = [
    ["agree", "Why people agree", agree],
    ["disagree", "Why people disagree", disagree],
  ] as const
  return (
    <div className="sides">
      {sides.map(([side, title, text]) => (
        <section key={side} data-side={side}>
          <h3 className="part-title">
            <Glyph side={side} />
            {title}
          </h3>
          <p>
            <Cited text={text} links={links} />
          </p>
        </section>
      ))}
    </div>
  )
}

/** Who says so, each of them once. */
export function From({ links }: { links: Source[] }) {
  const kinds = new Map(links.map(({ from, kind }) => [from, kind]))
  return (
    <ul className="from" aria-label="Sources">
      {[...kinds].map(([from, kind]) => {
        const [Icon] = KINDS[kind]
        return (
          <li key={from}>
            <Icon strokeWidth={1.75} aria-hidden />
            {from}
          </li>
        )
      })}
    </ul>
  )
}

function Links({ links }: { links: Source[] }) {
  return (
    <ol className="links">
      {links.map(({ kind, title, url, from, date }, at) => {
        const [Icon, name] = KINDS[kind]
        return (
          <li key={url}>
            <a href={url} {...AWAY}>
              <span className="cite" aria-hidden>
                {at + 1}
              </span>
              <span className="min-w-0">
                <span className="links-title">{title}</span>
                <span className="links-from">
                  <Icon strokeWidth={1.75} aria-hidden />
                  <span className="min-w-0">{[name, from, date && sayDate(date)].filter(Boolean).join(" · ")}</span>
                </span>
              </span>
            </a>
          </li>
        )
      })}
    </ol>
  )
}

/** All there is to know about a question: on its own page, and on a small screen on a sheet. */
export function Everything({ id, className }: { id: string; className?: string }) {
  const { state, background } = useBackground(id)
  if (!background) return <Unknown state={state} className={cn("min-h-80", className)} />
  const { about, origin, facts, links } = background
  return (
    <div className={cn("background", className)}>
      <p className="about">
        <Cited text={about} links={links} />
      </p>
      <Sides background={background} />
      <Part title="Where it comes from">
        <p>
          <Cited text={origin} links={links} />
        </p>
      </Part>
      <Part title="What is known">
        <p>
          <Cited text={facts} links={links} />
        </p>
      </Part>
      <Part title="Read and watch">
        <Links links={links} />
      </Part>
      <p className="text-xs leading-4.5 text-pretty text-muted-foreground">
        Researched and written by AI. It can be wrong, so every number leads to where it is from.
      </p>
    </div>
  )
}

const WHY_UNKNOWN: Record<Known["state"], string> = {
  loading: "",
  ready: "",
  none: "Nobody has looked into this question yet.",
  offline: "This can’t be loaded right now. It comes up by itself once there is a connection.",
}
export const whyUnknown = (state: Known["state"]): string => WHY_UNKNOWN[state]

export function Unknown({ state, className }: { state: Known["state"]; className?: string }) {
  if (state === "loading") {
    return (
      <div className={cn("unknown", className)} aria-hidden>
        <i />
        <i />
        <i />
      </div>
    )
  }
  return <p className={cn("text-sm text-pretty text-muted-foreground lg:text-2sm", className)}>{whyUnknown(state)}</p>
}

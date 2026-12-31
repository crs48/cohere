import { BookOpen } from "lucide-react"
import { Refine } from "@/components/refine"
import { hasBackground, peek, tap } from "@/lib/peek"
import { openUp, pullOut } from "@/lib/pull-out"
import { useSignal } from "@/lib/signal"
import { cn } from "@/lib/utils"

/** Something has dropped into still water. What has dropped can be pulled out again. */
export const Drop = () => (
  <svg viewBox="0 0 18 18" className="drop" fill="none" stroke="currentColor" aria-hidden>
    <circle cx="9" cy="9" r="7.75" opacity="0.45" />
    <circle cx="9" cy="9" r="4.75" strokeWidth="1.25" />
    <circle className="seed" cx="9" cy="9" r="2.25" fill="currentColor" stroke="none" />
  </svg>
)

/**
 * For whoever is not sure yet: what there is to know about a question, and some time for it. In a list they are where
 * the signs are once it has been answered, and only beside the question you are on.
 */
export const Unsure = ({ id }: { id: string }) => (
  <div className="signs">
    <Refine id={id} compact />
    {hasBackground(id) && <BackgroundSign id={id} />}
    <SitSign id={id} />
  </div>
)

const BackgroundSign = ({ id }: { id: string }) => (
  <button
    type="button"
    className="sign"
    data-sign="background"
    aria-label="Background"
    aria-expanded={useSignal(peek)?.id === id}
    data-tip="Background"
    data-tip-above
    data-keys="I"
    onClick={() => tap(id)}
  >
    <BookOpen className="size-(--sign)" strokeWidth={1.75} aria-hidden />
  </button>
)

/** A tap on it asks how long you would like to sit with this question. Whoever pulls it out has said so by the time they let go. */
const SitSign = ({ id }: { id: string }) => (
  <button
    type="button"
    className="sign"
    data-sign="sit"
    aria-label="Sit with it"
    data-tip="Sit with it"
    data-tip-above
    data-keys="M"
    onPointerDown={(event) => pullOut(event, id)}
    onClick={(event) => openUp(id, event.currentTarget)}
  >
    <Drop />
  </button>
)

/** The same on a question's own page, where there is room to say so. */
export const SitButton = ({ id, className }: { id: string; className?: string }) => (
  <button
    type="button"
    data-sign="sit"
    onPointerDown={(event) => pullOut(event, id)}
    onClick={(event) => openUp(id, event.currentTarget)}
    className={cn(
      "-mx-2 inline-flex min-h-11 items-center gap-1.5 rounded-lg px-2 outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring-soft active:bg-lens lg:min-h-8 lg:rounded-md",
      className,
    )}
  >
    <Drop />
    Sit with it
  </button>
)

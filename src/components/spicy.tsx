import { Header } from "@/components/chrome"
import { Button, buttonVariants } from "@/components/ui/button"
import { notify } from "@/lib/notice"
import { holdOn } from "@/lib/part"
import { Link, navigate, usePlace } from "@/lib/router"
import { spicy } from "@/lib/settings"
import { useSignal } from "@/lib/signal"
import { cn } from "@/lib/utils"

function Pepper({ filled, className }: { filled: boolean; className: string }) {
  return (
    <svg
      aria-hidden
      viewBox="0 0 24 24"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      fill="none"
      className={className}
    >
      <path d="M17 7c.1-2.8 1.8-4.7 4.5-4.7" />
      <path
        d="M2.5 19.5C8 17.7 10 14.4 11.3 9.8c.9-3.1 3-4.4 6-3.3 3.1 1.1 4.1 3.7 2.5 7-2.3 4.9-9.4 8.6-17.3 6Z"
        fill={filled ? "currentColor" : "none"}
      />
      <path d="m11.5 9.2 3.1 1.3 2.1-.6 1.4 1.9 2.3.3" className={filled ? "stroke-background" : undefined} />
    </svg>
  )
}

/** A small reminder beside the words, including on somebody’s public page. */
export function SpicyMark() {
  return (
    <span className="mr-1.5 inline-block align-[-0.11em] text-rose-600 dark:text-rose-400">
      <Pepper filled className="size-[1em]" />
      <span className="sr-only">Spicy question. </span>
    </span>
  )
}

export function SpicyToggle({ list, covered = false }: { list?: string; covered?: boolean }) {
  const on = useSignal(spicy)
  return (
    <Button
      variant="ghost"
      size="icon-lg"
      aria-label="Spicy questions"
      aria-pressed={on}
      inert={covered}
      data-tip={on ? "Hide spicy questions" : "Mix in candid questions about sex, money and relationships"}
      data-rise="fade"
      data-same="spicy"
      className={cn(
        "size-11 rounded-full lg:h-8 lg:w-auto lg:gap-1.5 lg:px-2.5 lg:text-2sm pointer-coarse:size-11",
        on
          ? "bg-rose-50 text-rose-700 hover:bg-rose-100 hover:text-rose-800 dark:bg-rose-400/15 dark:text-rose-300 dark:hover:bg-rose-400/25"
          : "text-muted-foreground",
      )}
      onClick={() => {
        // Like a change of sort, a new mix starts at the top with its own place in the list.
        if (list) navigate(list, { replace: true })
        spicy.set(!on)
        notify(on ? "Spicy questions off. Your answers stay public." : "Spicy questions on. Taking a side is public.")
      }}
    >
      <Pepper filled={on} className="size-5.5 lg:size-4" />
      <span className="max-lg:hidden pointer-coarse:hidden">Spicy</span>
    </Button>
  )
}

/** A shared address can lead here before the reader has ever been to Cohere. */
export function SpicyInvitation() {
  const { part } = usePlace()
  const show = () => {
    spicy.set(true)
    // The tap stopped the browser from waiting for the linked section to appear.
    if (part) holdOn(part)
  }
  return (
    <>
      <Header back />
      <div data-rise className="px-5 pt-[20vh] pb-16 text-center">
        <Pepper filled className="mx-auto mb-3 size-8 text-rose-600 dark:text-rose-400" />
        <h1 className="mb-2 text-xl font-semibold">This question is spicy</h1>
        <p className="mx-auto mb-6 max-w-sm text-sm text-pretty text-muted-foreground">
          Turn on spicy questions in this browser to see this one and others about sex, money and relationships. What
          you agree or disagree with is public.
        </p>
        <div className="flex flex-wrap justify-center gap-2">
          <Button size="main" onClick={show}>
            Show spicy questions
          </Button>
          <Link to="/" className={buttonVariants({ variant: "outline", size: "main" })}>
            All questions
          </Link>
        </div>
      </div>
    </>
  )
}

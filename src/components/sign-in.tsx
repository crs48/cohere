import { Dialog } from "@base-ui/react/dialog"
import { AtSign, ShieldCheck, SquarePen, UsersRound, X } from "lucide-react"
import { type FormEvent, type ReactNode, useEffect, useId, useLayoutEffect, useRef, useState } from "react"
import { Status } from "@/components/glyph"
import { Mark } from "@/components/logo"
import { Button } from "@/components/ui/button"
import { alongWith } from "@/lib/answering"
import { isWide, lastInput } from "@/lib/cursor"
import { placeOf } from "@/lib/parts"
import { type Look, useComing } from "@/lib/presence"
import { usePullDown } from "@/lib/pull-down"
import { placeAmong } from "@/lib/reveal"
import { cover } from "@/lib/router"
import { useSignal } from "@/lib/signal"
import { type Asking, asking, lastHandle, type Obstacle, signIn } from "@/lib/signin"
import { cn } from "@/lib/utils"
import { useQuestion } from "@/sync/client"
import type { Choice } from "../../shared/protocol.ts"

const VEIL: Look = { opacity: (out) => 1 - out }
const CARD: Look = {
  opacity: (out) => 1 - out,
  transform: (out) => `translateY(${out * 8}px) scale(${1 - out * 0.03})`,
}
/** On a phone it comes up from below, to where the thumb is. */
const SHEET: Look = { transform: (out) => `translateY(${out * 100}%)` }

const close = () => asking.set(null)

/** Asks somebody to sign in who has just done something that takes an account. An answer waits until they are back. */
export function SignIn() {
  const asked = useSignal(asking)
  const shown = asked !== null
  useEffect(() => (shown ? cover(close) : undefined), [shown])
  return (
    <Dialog.Root open={shown} onOpenChange={(open) => !open && close()}>
      <Dialog.Portal>
        <Sheet asked={asked} />
      </Dialog.Portal>
    </Dialog.Root>
  )
}

function Sheet({ asked }: { asked: Asking | null }) {
  const [veil, sheet] = [useRef<HTMLDivElement>(null), useRef<HTMLDivElement>(null)]
  const shown = asked !== null
  // On its way out it still says the same.
  const last = useRef(asked)
  if (shown) last.current = asked
  const { answer, question, say } = last.current ?? {}
  const wide = isWide()
  const from = usePullDown({ sheet, veil, shown: shown && !wide, close })
  const way = wide ? {} : ({ coming: "glide", going: "swift", from } as const)
  useComing(shown, veil, VEIL, way)
  useComing(shown, sheet, wide ? CARD : SHEET, way)
  const before = useRef<Element | null>(null)
  useLayoutEffect(() => {
    if (shown) before.current = whereFrom(last.current)
    else if (before.current instanceof HTMLElement) before.current.focus({ preventScroll: true })
  }, [shown])
  return (
    <>
      <Dialog.Backdrop ref={veil} className="veil" />
      <Dialog.Popup
        ref={sheet}
        // By then the focus is where it was, unless that has gone, like the message that led here.
        finalFocus={() => !before.current?.isConnected}
        className="floating sheet"
      >
        <Dialog.Title className="flex items-center gap-2 pr-10 text-lg leading-6 font-semibold lg:text-base">
          <Mark className="size-6 shrink-0 lg:size-5" />
          {`Sign in to ${answer ? "answer" : question ? "ask" : say ? (say.parent ? "reply" : "post") : "Cohere"}`}
        </Dialog.Title>
        <Dialog.Close
          render={<Button variant="ghost" size="icon-lg" aria-label="Close" />}
          className="absolute top-2.5 right-2.5 size-11 text-muted-foreground lg:top-3 lg:right-3 lg:size-8"
        >
          <X className="size-5 lg:size-4" strokeWidth={1.75} />
        </Dialog.Close>
        <Entrance asked={{ answer, question, say }} />
      </Dialog.Popup>
    </>
  )
}

/**
 * What has the focus, or should have it. Safari does not put it on a button that is pressed, but leaves it on the page
 * as a whole. The dialog would then give it back to the very first link there.
 */
function whereFrom(asked: Asking | null): Element | null {
  const { activeElement } = document
  if (!asked?.answer || lastInput() === "keys" || !activeElement?.matches("body, main")) return activeElement
  const { id, choice } = asked.answer
  return placeOf(id)?.querySelectorAll(".answer")[placeAmong(choice)] ?? activeElement
}

const SAID: Record<Choice, string> = { 1: "You agree", 0: "You pass", [-1]: "You disagree" }

const OBSTACLES: Record<Obstacle, string> = {
  handle: "Bluesky doesn’t know that handle. Is it spelled right?",
  unreachable: "Bluesky isn’t answering right now. Try again in a moment.",
  offline: "That didn’t work. Check your connection and try again.",
  limit: "That’s a lot of tries in a row. Wait a few minutes, then try again.",
}

const REASONS = [
  [AtSign, "One username on an open network of apps."],
  [UsersRound, "Find people you follow and compare views."],
  [ShieldCheck, "Bluesky’s checks help reduce spam."],
] as const

function WhyBluesky() {
  return (
    <div className="mt-3.5 text-sm lg:text-2sm">
      <h3 className="font-semibold">Why Bluesky?</h3>
      <ul className="mt-1.5 grid gap-1.5 text-(--stronger)">
        {REASONS.map(([Icon, reason]) => (
          <li key={reason} className="flex gap-2 text-pretty">
            <Icon className="mt-0.5 size-4 shrink-0 text-muted-foreground" strokeWidth={1.75} aria-hidden />
            {reason}
          </li>
        ))}
      </ul>
    </div>
  )
}

function Entrance({ asked }: { asked: Asking }) {
  const known = useSignal(lastHandle)
  const [typing, setTyping] = useState(false)
  const first = !known && !typing
  const [busy, setBusy] = useState<"main" | "other" | "create" | null>(null)
  const [problem, setProblem] = useState<Obstacle | null>(null)
  const id = useId()
  const input = useRef<HTMLInputElement>(null)
  // Safari itself only brings the cursor into view. With very large letters, half of the field would be cut off.
  useLayoutEffect(() => {
    if (typing) input.current!.scrollIntoView({ block: "nearest" })
  }, [typing])

  const leave = async (which: NonNullable<typeof busy>, how: { handle?: string; create?: true } = {}) => {
    if (busy) return
    setBusy(which)
    setProblem(null)
    const problem = await signIn({ ...how, ...asked })
    setBusy(null)
    setProblem(problem)
    // That is where they have to go now anyway.
    if (problem === "handle") input.current?.select()
  }
  const submit = (event: FormEvent) => {
    event.preventDefault()
    const handle = input.current!.value.trim()
    if (handle) void leave("main", { handle })
    else input.current!.focus()
  }

  return (
    <>
      <Dialog.Description className="mt-2 text-sm text-pretty text-(--stronger) lg:text-2sm">
        {first ? (
          <>
            Cohere uses a <strong className="font-semibold text-foreground">free Bluesky account</strong>. You’ll go to
            Bluesky to sign in or create one, then return to Cohere.
          </>
        ) : (
          "You’ll go to Bluesky to sign in, then return to Cohere."
        )}
      </Dialog.Description>
      {first && <WhyBluesky />}
      <Held {...asked} />
      <p className="mt-3 text-sm text-pretty lg:text-2sm">
        {asked.question
          ? "We’ll send your question when you get back. It may appear with your name."
          : asked.say
            ? "Your draft will be here when you get back. You choose whether to post it publicly on Bluesky."
            : "Your answers are public on Cohere. We never post them on Bluesky."}
      </p>
      {typing ? (
        <form onSubmit={submit} noValidate className="mt-4">
          <label htmlFor={id} className="mb-1.5 block text-sm font-medium lg:text-2sm">
            Your Bluesky handle
          </label>
          <input
            ref={input}
            id={id}
            name="handle"
            type="text"
            autoComplete="username"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="go"
            placeholder="you.bsky.social"
            // biome-ignore lint/a11y/noAutofocus: they have just asked for it
            autoFocus
            aria-invalid={problem === "handle" || undefined}
            aria-describedby={`${id}-problem`}
            className="h-12 w-full scroll-mt-10 scroll-mb-4 rounded-xl bg-raised px-3.5 text-base shadow-(--raised-edge) outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring-soft aria-invalid:ring-1 aria-invalid:ring-destructive lg:h-9 lg:rounded-lg lg:px-3 lg:text-sm"
          />
          <Trouble id={`${id}-problem`} problem={problem} />
          <Main type="submit" busy={busy === "main"}>
            Continue
          </Main>
          <Others>
            <Other onClick={() => setTyping(false)}>Back</Other>
          </Others>
        </form>
      ) : (
        <>
          <Main busy={busy === "main"} onClick={() => leave("main", known ? { handle: known } : {})}>
            {known ? `Continue as @${known}` : "Continue with Bluesky"}
          </Main>
          <Trouble id={`${id}-problem`} problem={problem} />
          <Others>
            {known ? (
              <Other busy={busy === "other"} onClick={() => leave("other")}>
                Use another account
              </Other>
            ) : (
              <Other busy={busy === "create"} onClick={() => leave("create", { create: true })}>
                Sign up on Bluesky
              </Other>
            )}
            <Other onClick={() => setTyping(true)}>Type your handle</Other>
          </Others>
        </>
      )}
      {/* Whoever changes what this says has to change AGREED as well. */}
      <p className="mt-2 text-xs leading-4.5 text-pretty text-muted-foreground">
        Your answers are public with your name. Passes only count toward totals. Questions can show your name. By
        signing in, you confirm you’re 18 or older and agree to the{" "}
        <a
          href="/terms"
          target="_blank"
          rel="noopener"
          title="Opens in a new tab"
          className="font-medium text-foreground underline underline-offset-2"
        >
          Terms
        </a>
        .{" "}
        <a
          href="/privacy"
          target="_blank"
          rel="noopener"
          title="Opens in a new tab"
          className="font-medium text-foreground underline underline-offset-2"
        >
          Privacy policy
        </a>
      </p>
    </>
  )
}

/** What they have tapped or written. It is not lost, and that is worth saying. */
function Held({ answer, question }: Asking) {
  const answered = useQuestion(answer?.id ?? "")
  const { body } = question ?? answered ?? {}
  if (!body) return null
  return (
    <div className="mt-3 flex gap-2.5 rounded-xl bg-lens px-3.5 py-2.5 [--icon:1.125rem] lg:[--icon:1rem]">
      {answer ? (
        <Status choice={answer.choice} />
      ) : (
        <SquarePen
          className="mt-0.5 size-4.5 shrink-0 text-muted-foreground lg:size-4"
          strokeWidth={1.75}
          aria-hidden
        />
      )}
      <p className="min-w-0 text-md leading-5.5 font-medium text-pretty wrap-anywhere lg:text-sm lg:leading-5">
        <span>{body}</span>
        <span className="mt-0.5 block text-2sm font-normal text-muted-foreground lg:text-xs lg:leading-5">
          {answer ? `${SAID[answer.choice]}${alongWith(answer.marks)}` : "Your question"}
        </span>
      </p>
    </div>
  )
}

function Main({ busy, children, ...props }: { busy: boolean; children: string } & React.ComponentProps<typeof Button>) {
  return (
    <Button
      size="lg"
      disabled={busy}
      className="mt-4 h-auto min-h-12 w-full min-w-0 rounded-xl px-4 py-1.5 text-base whitespace-normal lg:min-h-9 lg:rounded-lg lg:text-2sm"
      {...props}
    >
      <span className="wrap-anywhere">{busy ? "One moment…" : children}</span>
    </Button>
  )
}

const Others = ({ children }: { children: ReactNode }) => (
  <div className="mt-1 flex flex-wrap justify-center gap-x-1 lg:mt-1.5">{children}</div>
)

function Other({ busy = false, children, onClick }: { busy?: boolean; children: string; onClick: () => void }) {
  return (
    <Button
      variant="ghost"
      disabled={busy}
      onClick={onClick}
      className="h-auto min-h-11 max-w-full px-3 py-1.5 text-sm whitespace-normal text-muted-foreground lg:min-h-8 lg:px-2.5 lg:text-2sm"
    >
      {busy ? "One moment…" : children}
    </Button>
  )
}

function Trouble({ id, problem }: { id: string; problem: Obstacle | null }) {
  return (
    <p id={id} role="alert" className={cn("text-2sm text-pretty text-destructive", problem && "mt-2")}>
      {problem && OBSTACLES[problem]}
    </p>
  )
}

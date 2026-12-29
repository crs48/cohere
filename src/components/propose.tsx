import { ArrowUpRight } from "lucide-react"
import { useId, useState } from "react"
import { Avatar } from "@/components/avatar"
import { Out } from "@/components/talk"
import { Button, buttonVariants } from "@/components/ui/button"
import { ConnectButton } from "@/components/writer"
import { markSent } from "@/lib/asking"
import { notify } from "@/lib/notice"
import { act, proposalPath, usePostKey, type Writer } from "@/lib/proposals"
import { Link, navigate } from "@/lib/router"
import { bodyLength, MAX_BODY, tidyBody } from "../../shared/ask.ts"
import { proposalText } from "../../shared/proposals.ts"

/** Proposals have a public preview. No keystroke in the editor can publish one. */
export function Propose({
  text,
  onText,
  problem,
  writer,
}: {
  text: string
  onText: (text: string) => void
  problem: string | null
  writer: Writer
}) {
  const { me, state } = writer
  const id = useId()
  const body = tidyBody(text)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState("")
  const keyFor = usePostKey()
  const left = MAX_BODY - bodyLength(body)
  const preview = proposalText(body)
  const send = async () => {
    if (busy || problem || !me || !state || state === "failed" || !state.connected) return
    setBusy(true)
    setFailed("")
    const place = location.href
    const result = await act({ action: "propose", body, key: keyFor(body) })
    setBusy(false)
    if ("error" in result) return setFailed(writer.problem(result))
    markSent(body)
    const to = result.uri ? proposalPath(result.uri) : "/proposals?sort=yours"
    if (place !== location.href) return notify("Posted on Bluesky.", { label: "See it", run: () => navigate(to) })
    navigate(to, { replace: true })
    notify("Posted on Bluesky. It may take a moment to appear here.")
  }

  if (state && state !== "failed" && !state.enabled)
    return <p className="text-sm text-muted-foreground">Public proposals aren’t connected to Bluesky yet.</p>

  return (
    <>
      <div className="composer">
        <textarea
          aria-label="Your proposal"
          aria-describedby={id}
          aria-invalid={left < 0 || undefined}
          rows={2}
          readOnly={busy}
          value={text}
          placeholder="Cities should have days without cars."
          onChange={(event) => {
            setFailed("")
            onText(event.target.value)
          }}
        />
        <p className="px-4 pb-2 text-right text-2sm text-muted-foreground tabular-nums">
          {left < 0 ? `${-left} too many` : `${left} left`}
        </p>
      </div>
      <p id={id} role="alert" className="composer-problem">
        {body && problem}
      </p>
      <h2 className="mt-5 mb-2 text-sm font-medium lg:text-2sm">Public post preview</h2>
      <div className="rounded-xl border p-4">
        {me && (
          <p className="mb-2 flex items-center gap-2 text-sm wrap-anywhere text-muted-foreground">
            <Avatar person={me} className="size-5 text-[0.5625rem]" />
            <span>{`@${me.handle}`}</span>
          </p>
        )}
        <p className="text-md wrap-anywhere whitespace-pre-wrap">{preview}</p>
        {!body && <p className="text-md text-muted-foreground">Your statement goes here.</p>}
      </div>
      <p className="my-3 text-sm text-pretty text-muted-foreground lg:text-2sm">
        This will be public on Bluesky and can appear in{" "}
        <Link className="underline" to="/proposals">
          Proposals
        </Link>
        . People can like it or suggest changes. A reviewer decides whether to add it to Questions.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        {state &&
          state !== "failed" &&
          state.enabled &&
          (state.connected && me ? (
            <Button type="button" size="main" disabled={busy || !!problem} onClick={send}>
              {busy ? "Posting…" : "Post on Bluesky"}
            </Button>
          ) : (
            <ConnectButton writer={writer} />
          ))}
        {!busy && !problem && state && state !== "failed" && state.enabled && (
          <Out
            href={`https://bsky.app/intent/compose?text=${encodeURIComponent(preview)}`}
            className={buttonVariants({ variant: "outline", size: "main" })}
          >
            Open Bluesky <ArrowUpRight aria-hidden />
          </Out>
        )}
        {state === "failed" && (
          <Button variant="outline" onClick={writer.refresh}>
            Retry connection
          </Button>
        )}
      </div>
      {failed && (
        <p role="alert" className="composer-problem">
          {failed}
        </p>
      )}
    </>
  )
}

import { ArrowUpRight } from "lucide-react"
import { useState } from "react"
import { Avatar } from "@/components/avatar"
import { Composer } from "@/components/composer"
import { Out } from "@/components/out"
import { ProposalSteps } from "@/components/proposal-steps"
import { Button, buttonVariants } from "@/components/ui/button"
import { ConnectButton } from "@/components/writer"
import { markSent } from "@/lib/asking"
import { notify, say } from "@/lib/notice"
import { postedProposal } from "@/lib/posted-proposal"
import { act, proposalPath, usePostKey, useWriter } from "@/lib/proposals"
import { navigate } from "@/lib/router"
import { tidyBody } from "../../shared/ask.ts"
import { proposalText } from "../../shared/proposals.ts"

import type { Topic } from "../../shared/protocol.ts"

/** Proposals have a public preview. No keystroke in the editor can publish one. */
export function Propose({
  text,
  onText,
  problem,
  topicId,
  refines,
  unchanged,
  area,
  onTopic,
  describedBy,
}: {
  text: string
  onText: (text: string) => void
  problem: string | null
  topicId: string
  refines?: string
  unchanged: boolean
  area: Topic | null
  onTopic: (topic: string) => void
  describedBy: string
}) {
  const writer = useWriter()
  const { me, state } = writer
  const body = tidyBody(text)
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState("")
  const keyFor = usePostKey()
  const unavailable = state && state !== "failed" && !state.enabled
  const ready = !!(refines || topicId) && !problem && !unchanged
  const preview = proposalText(body, topicId, refines)
  const send = async () => {
    if (busy || !ready || !me || !state || state === "failed" || !state.enabled || !state.connected) return
    setBusy(true)
    setFailed("")
    const place = location.href
    const context = refines ? { refines } : { topicId }
    const result = await act({ action: "propose", body, ...context, key: keyFor(preview) })
    setBusy(false)
    if ("error" in result)
      return setFailed(
        refines && result.error === "gone" ? "The original statement is no longer here." : writer.problem(result),
      )
    markSent(body)
    if (result.uri) postedProposal(result.uri, body, refines)
    const to = result.uri ? proposalPath(result.uri) : "/proposals?sort=yours"
    if (place !== location.href) return notify("Posted on Bluesky.", { label: "See it", run: () => navigate(to) })
    navigate(to, { replace: true })
    if (result.uri) say("Posted on Bluesky.")
    else notify("Posted on Bluesky.")
  }

  return (
    <>
      <Composer
        label="Your statement"
        text={text}
        onText={(value) => {
          setFailed("")
          onText(value)
        }}
        topicId={topicId}
        area={area}
        onTopic={
          refines
            ? undefined
            : (topic) => {
                setFailed("")
                onTopic(topic)
              }
        }
        autoFocus
        disabled={busy}
        describedBy={describedBy}
        placeholder={refines ? "Your more specific statement" : "Cities should have days without cars."}
        onEnter={(event) => event.preventDefault()}
        isWrong={!!body && !!problem}
        problem={body && problem}
        isTopicMissing={!!body && !problem && !topicId && !refines}
      />
      <h2 className="mt-3 mb-1.5 text-sm font-medium lg:mt-5 lg:mb-2 lg:text-2sm">Bluesky post preview</h2>
      <div className="rounded-xl border p-3 lg:p-4">
        {me && (
          <p className="mb-2 flex items-center gap-2 text-sm wrap-anywhere text-muted-foreground">
            <Avatar person={me} className="size-5 text-[0.5625rem]" />
            <span>{`@${me.handle}`}</span>
          </p>
        )}
        <p className="text-md wrap-anywhere whitespace-pre-wrap">
          {proposalText(body || "Your statement goes here.", topicId, refines)}
        </p>
      </div>
      {unavailable ? (
        <p role="status" className="mt-3 text-sm">
          Proposals are unavailable until Cohere is connected to Bluesky. You can still work on this draft.
        </p>
      ) : state === "failed" ? (
        <p role="status" className="mt-3 text-sm">
          Couldn’t check your Bluesky connection. Your draft is still here.
        </p>
      ) : null}
      <div className="mt-3 flex flex-wrap items-center gap-3 lg:mt-4">
        {state &&
          state !== "failed" &&
          state.enabled &&
          (state.connected && me ? (
            <Button
              type="button"
              size="main"
              className="h-auto min-h-11 max-w-full py-2 whitespace-normal lg:min-h-9"
              aria-describedby={describedBy}
              disabled={busy || !ready}
              onClick={send}
            >
              {busy ? "Posting…" : "Post on Bluesky"}
            </Button>
          ) : (
            <ConnectButton writer={writer} />
          ))}
        {!busy && ready && state && state !== "failed" && state.enabled && (
          <Out
            href={`https://bsky.app/intent/compose?text=${encodeURIComponent(preview)}`}
            className={buttonVariants({
              variant: "outline",
              size: "main",
              className: "h-auto min-h-11 max-w-full py-2 whitespace-normal lg:min-h-9",
            })}
          >
            Open draft in Bluesky <ArrowUpRight aria-hidden />
          </Out>
        )}
        {state === "failed" && (
          <Button type="button" variant="outline" onClick={writer.refresh}>
            Retry connection
          </Button>
        )}
      </div>
      {state && state !== "failed" && state.enabled && !state.connected && (
        <p className="mt-2 text-sm text-pretty text-muted-foreground lg:text-2sm">
          Connecting or opening a draft won’t publish anything. You choose when to post.
        </p>
      )}
      {failed && (
        <p role="alert" className="composer-problem">
          {failed}
        </p>
      )}
      <h2 className="mt-5 mb-3 border-t pt-4 text-md font-semibold">How public proposals work</h2>
      <ProposalSteps refining={!!refines} />
    </>
  )
}

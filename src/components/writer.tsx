import { type ReactElement, useState } from "react"
import { Confirm } from "@/components/confirm"
import { Button } from "@/components/ui/button"
import { notify } from "@/lib/notice"
import { connect, useWriter, type Writer } from "@/lib/proposals"
import { asking } from "@/lib/signin"
import { engine } from "@/sync/client"

const ACTION = "h-auto min-h-11 max-w-full py-1.5 wrap-anywhere whitespace-normal lg:min-h-8 lg:py-1"

const COPY =
  "This lets Cohere post proposals and replies, like posts and remove likes on your behalf. Your actions are public on Bluesky. Nothing is posted when you connect."

/** Signing in to Cohere and letting it post to Bluesky are two different decisions. */
export function Connect({ trigger }: { trigger: ReactElement }) {
  return (
    <Confirm
      trigger={trigger}
      title="Connect Bluesky?"
      action="Continue to Bluesky"
      doing="Connecting…"
      onConfirm={connect}
    >
      {COPY} It lasts up to an hour in this browser. You can disconnect in Settings under You.
    </Confirm>
  )
}

export function ConnectButton({ writer: { me } }: { writer: Writer }) {
  if (!me)
    return (
      <Button type="button" className={ACTION} onClick={() => asking.set({})}>
        Sign in to connect
      </Button>
    )
  return (
    <Connect
      trigger={
        <Button type="button" className={ACTION}>
          Connect Bluesky
        </Button>
      }
    />
  )
}

export function WriterSetting() {
  const writer = useWriter()
  const { state, refresh, me } = writer
  const [busy, setBusy] = useState(false)
  const disconnect = async () => {
    setBusy(true)
    try {
      await engine.send("/api/writer", "DELETE")
      refresh()
      notify("Bluesky disconnected. You’re still signed in.")
    } catch {
      notify("Couldn’t disconnect. Check your connection and try again.")
    } finally {
      setBusy(false)
    }
  }
  if (!me || !state || (state !== "failed" && !state.enabled && !state.connected)) return null
  const connected = state !== "failed" && state.connected
  return (
    <div className="mt-4 border-t pt-4">
      <h3 className="text-md font-medium lg:text-2sm">Proposals on Bluesky</h3>
      <p className="mt-0.5 mb-3 text-sm text-pretty wrap-anywhere text-muted-foreground lg:text-2sm">
        {state === "failed"
          ? "Couldn’t check your Bluesky connection."
          : connected
            ? `Connected as @${me.handle}. Disconnecting stops Cohere from posting or liking on your behalf. Your posts and likes stay on Bluesky.`
            : COPY}
      </p>
      {state === "failed" ? (
        <Button className={ACTION} variant="outline" onClick={refresh}>
          Try again
        </Button>
      ) : connected ? (
        <Button className={ACTION} variant="outline" onClick={disconnect} disabled={busy}>
          {busy ? "Disconnecting…" : "Disconnect Bluesky"}
        </Button>
      ) : (
        <ConnectButton writer={writer} />
      )}
    </div>
  )
}

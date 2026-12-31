import { ArrowLeft, Plus } from "lucide-react"
import { Column, Header, PageTitle, Title } from "@/components/chrome"
import { ProposalList } from "@/components/proposal-list"
import { SignedOut } from "@/components/signed-out"
import { Tabs } from "@/components/tabs"
import { Button, buttonVariants } from "@/components/ui/button"
import { ConnectButton } from "@/components/writer"
import { askPath } from "@/lib/asking"
import { useWriter } from "@/lib/proposals"
import { Link, usePlace } from "@/lib/router"
import { useTitle } from "@/lib/title"
import { PROPOSAL_HANDLE, PROPOSAL_TAG, type ProposalSort, proposalSorts } from "../../shared/proposals.ts"

const names = {
  popular: "Popular",
  recent: "Recent",
  discussed: "Discussed",
  integrated: "Integrated",
  yours: "Yours",
} satisfies Record<Exclude<ProposalSort, "open">, string>

const choices = proposalSorts
  .filter((value) => value !== "open")
  .map((value) => ({
    value,
    name: names[value],
    to: value === "popular" ? "/proposals" : `/proposals?sort=${value}`,
  }))

export function Proposals() {
  const { query } = usePlace()
  const uri = query.get("uri")
  const sort = choices.find(({ value }) => value === query.get("sort"))?.value ?? "popular"
  const writer = useWriter()
  const { me, state } = writer
  useTitle("Proposals")
  if (state && state !== "failed" && !state.enabled) {
    return (
      <>
        <Header title={<Title>Proposals</Title>} />
        <Column className="py-8">
          <div data-rise className="px-5 lg:max-w-lg">
            <PageTitle>Proposals</PageTitle>
            <p className="mt-3 mb-5 text-sm text-pretty text-muted-foreground">
              Proposals are unavailable until Cohere is connected to Bluesky. You can still draft a statement.
            </p>
            <Link to={askPath()} className={buttonVariants({ size: "main" })}>
              Propose a statement
            </Link>
          </div>
        </Column>
      </>
    )
  }

  const account = (
    <>
      {state === "failed" ? (
        <Button className="mt-3" variant="outline" onClick={writer.refresh}>
          Retry connection
        </Button>
      ) : (
        state &&
        !state.connected && (
          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2">
            <ConnectButton writer={writer} />
            <p className="flex-[1_1_14rem] text-2sm text-pretty text-muted-foreground">
              Connect to post, like and reply here. These actions are public on Bluesky.
            </p>
          </div>
        )
      )}
      {state && state !== "failed" && state.connected && me && (
        <p className="mt-2 text-2sm wrap-anywhere text-muted-foreground">
          {`Likes and replies are public on Bluesky as @${me.handle}. `}
          <Link to="/you" className="underline">
            Settings
          </Link>
        </p>
      )}
    </>
  )

  return (
    <>
      <Header back={!!uri} title={<Title>Proposals</Title>} />
      <Column className="pb-10 lg:pt-8">
        <div data-moves data-rise className="px-5 pt-1 lg:max-w-2xl">
          {uri ? (
            <>
              <PageTitle>Proposals</PageTitle>
              <Link to="/proposals" className="inline-flex items-center gap-2 py-2 text-sm hover:underline max-lg:mt-2">
                <ArrowLeft className="size-4" aria-hidden /> All proposals
              </Link>
            </>
          ) : (
            <>
              <div className="flex flex-wrap items-center justify-between gap-3">
                <PageTitle>Proposals</PageTitle>
                <p className="hidden text-lg font-semibold lg:block">Public proposals on Bluesky</p>
                {state && state !== "failed" && (
                  <Link
                    to={askPath()}
                    className={buttonVariants({
                      size: "main",
                      className: "h-auto min-h-9 max-w-full py-2 whitespace-normal max-lg:hidden",
                    })}
                  >
                    <Plus aria-hidden /> Propose on Bluesky
                  </Link>
                )}
              </div>
              <p className="mt-3 max-w-lg text-sm text-pretty text-muted-foreground">
                These proposals are public Bluesky posts. Like one to support adding it or reply to suggest changes. The
                Cohere team can see the discussion and decides which statements to add to our main list.
              </p>
              {state && state !== "failed" && (
                <p className="mt-2 text-sm text-pretty text-muted-foreground lg:text-2sm">
                  On Bluesky, start a post with{" "}
                  <strong className="font-medium text-foreground">{`@${PROPOSAL_HANDLE} #${PROPOSAL_TAG}`}</strong>{" "}
                  followed by your statement.
                </p>
              )}
              {account}
              <Tabs
                label="Show proposals"
                current={sort}
                choices={choices}
                className="choices no-scrollbar -mx-2 mt-3 overflow-x-auto px-0.5 py-2"
              />
            </>
          )}
        </div>
        <div className="px-5 lg:max-w-2xl">
          {!uri && sort === "yours" && !me ? (
            <SignedOut title="Your proposals">Sign in to see what you’ve proposed on Bluesky.</SignedOut>
          ) : (
            <ProposalList
              key={`${me?.did ?? "visitor"}/${uri || sort}`}
              writer={writer}
              query={uri ? { uri } : { sort }}
            >
              {uri && account}
            </ProposalList>
          )}
        </div>
      </Column>
    </>
  )
}

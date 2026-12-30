import { type ReactNode, useRef } from "react"
import { Avatar } from "@/components/avatar"
import { Column, Header, PageTitle, Title } from "@/components/chrome"
import { Filter } from "@/components/filter"
import { Meter } from "@/components/progress"
import { SignedOut } from "@/components/signed-out"
import { Tabs } from "@/components/tabs"
import { Button } from "@/components/ui/button"
import { match } from "@/lib/match"
import { percent, plural } from "@/lib/numbers"
import { nameOf, pageOf, relationOf } from "@/lib/people"
import { Link, navigate, usePlace } from "@/lib/router"
import { useRows } from "@/lib/rows"
import { shareSite } from "@/lib/sharing"
import { useTitle } from "@/lib/title"
import { cn } from "@/lib/utils"
import { useConnection, useDirectory, useMe } from "@/sync/client"
import { ENOUGH, GROUPS, type Group, type Neighbor, ORDERS, type Order } from "../../shared/people.ts"

const GROUP_NAMES: Record<Group, string> = {
  everyone: "Everyone",
  network: "Network",
  mutuals: "Mutuals",
  following: "Following",
  followers: "Followers",
}
const ORDER_NAMES: Record<Order, string> = {
  alike: "Most alike",
  different: "Most different",
  answers: "Most answers",
  newest: "Newest",
}

/** Who else is here, and how much you agree with each of them. */
export function People() {
  useTitle("People")
  const me = useMe()
  return (
    <>
      <Header title={<Title>People</Title>} />
      <Column>
        {me ? (
          <Directory />
        ) : (
          <SignedOut title="See who you agree with">
            Sign in to see everyone on Cohere, find people you know on Bluesky and compare your answers.
          </SignedOut>
        )}
      </Column>
    </>
  )
}

function Directory() {
  const { key, query } = usePlace()
  const group = GROUPS.find((each) => each === query.get("who")) ?? "everyone"
  const order = ORDERS.find((each) => each === query.get("order")) ?? "alike"
  const { state, ready, people, next, adding, more } = useDirectory(group, order)
  const list = useRef<HTMLOListElement>(null)
  const { current, handlers } = useRows(list, key)
  const address = (change: { who?: Group; order?: Order }) => {
    const next = { who: group, order, ...change }
    const params = new URLSearchParams()
    if (next.who !== "everyone") params.set("who", next.who)
    if (next.order !== "alike") params.set("order", next.order)
    const added = params.toString()
    return added ? `/people?${added}` : "/people"
  }
  const isLooking = state === "loading" || (group !== "everyone" && !ready)

  return (
    <>
      <div data-rise className="flex flex-wrap items-center justify-between gap-2 px-5 py-1 lg:hidden">
        <PageTitle>People</PageTitle>
        <div className="choices">
          <Filter
            label="Order"
            value={order}
            names={ORDER_NAMES}
            isChanged={order !== "alike"}
            onChange={(order) => navigate(address({ order }), { replace: true })}
          />
        </div>
      </div>
      <div data-rise className="choices flex flex-wrap items-center justify-between gap-2 px-3 py-2 lg:pt-6">
        <Tabs
          label="Who"
          current={group}
          choices={GROUPS.map((each) => ({ value: each, name: GROUP_NAMES[each], to: address({ who: each }) }))}
          className="flex-wrap gap-y-2 max-sm:[&>.tab]:px-1 lg:max-xl:[&>.tab]:px-2"
        />
        <Tabs
          label="Order"
          current={order}
          choices={ORDERS.map((each) => ({ value: each, name: ORDER_NAMES[each], to: address({ order: each }) }))}
          className="flex-wrap gap-y-2 max-lg:hidden"
        />
      </div>
      {people.length > 0 && people.every(({ both }) => both < ENOUGH) && (
        <Note>{`Once you both have taken a side on the same ${ENOUGH} questions, you’ll see how much you agree.`}</Note>
      )}
      <ol ref={list} {...handlers} aria-label="People" className="relative">
        {people.map((person) => (
          <PersonRow key={person.did} person={person} order={order} current={current === pageOf(person.did)} />
        ))}
      </ol>
      {people.length === 0 ? (
        <Nobody group={group} isLooking={isLooking} isLate={state === "offline"} />
      ) : (
        <div className="pb-6">
          {isLooking && <Note>Still looking up who you follow on Bluesky…</Note>}
          {state === "offline" && <Note>Couldn’t update the list. We’ll try again.</Note>}
          {next !== null && (
            <Button variant="outline" className="mx-auto mt-4 flex" disabled={adding} onClick={more}>
              {adding ? "Loading…" : "Show more"}
            </Button>
          )}
        </div>
      )}
    </>
  )
}

/** With large letters there may be no room for a name beside the numbers. Then they go below it. */
const ROW =
  "relative isolate mx-2 flex min-h-16 flex-wrap content-center items-center gap-x-3 gap-y-1 rounded-xl px-3 py-2 outline-none active:bg-lens lg:min-h-11 lg:flex-nowrap lg:rounded-lg lg:py-1.5 scroll-my-20 lg:scroll-mt-16 lg:scroll-mb-8"

function PersonRow({ person, order, current }: { person: Neighbor; order: Order; current: boolean }) {
  const { did, handle, both, same, answers } = person
  const score = match(both, same)
  const relation = relationOf(person)
  const to = pageOf(did)
  return (
    <li>
      <Link to={to} data-row={to} className={ROW}>
        {current && <span className="pill -z-1" aria-hidden />}
        <Avatar person={person} className="size-10 lg:size-7 lg:text-[0.6875rem]" />
        <span className="min-w-0 shrink grow basis-16 lg:flex lg:items-baseline lg:gap-2">
          <span data-shared={`u/${did}`} className="block max-w-max truncate text-md leading-5 font-medium lg:text-2sm">
            {nameOf(person)}
          </span>
          <span className="block truncate text-2sm leading-4.5 text-muted-foreground xl:hidden">
            {relation || `@${handle}`}
          </span>
          <span className="hidden truncate text-2sm text-muted-foreground xl:block">{`@${handle}`}</span>
          <span className="ml-auto hidden w-38 shrink-0 text-2sm text-muted-foreground xl:block">{relation}</span>
          <span
            className={cn(
              "block shrink-0 text-2sm leading-4.5 text-muted-foreground tabular-nums lg:w-24 lg:max-xl:ml-auto",
              order === "answers" && "font-semibold text-foreground",
            )}
          >
            {plural(answers, "answer")}
          </span>
        </span>
        <span className="ml-auto flex shrink-0 flex-col items-end text-2sm leading-4.5 text-muted-foreground tabular-nums lg:w-80 lg:flex-row lg:items-center lg:gap-3">
          <span className="order-2 text-right lg:order-none lg:mr-auto">
            {score === null ? (
              "Too early to say"
            ) : (
              <>
                {plural(both, "question")} <span className="max-sm:block">in common</span>
              </>
            )}
          </span>
          {score !== null && (
            <>
              <Meter part={score / 100} className="w-16 max-lg:hidden" />
              <span className="text-md leading-5 font-semibold text-foreground lg:w-9 lg:text-right lg:text-2sm">
                {percent(score)}
              </span>
            </>
          )}
        </span>
      </Link>
    </li>
  )
}

const Note = ({ children }: { children: string }) => (
  <p data-rise className="px-5 py-3 text-sm text-pretty text-muted-foreground lg:text-2sm">
    {children}
  </p>
)

function Nobody({ group, isLooking, isLate }: { group: Group; isLooking: boolean; isLate: boolean }) {
  const { online } = useConnection()
  if (isLate && online) return <Empty title="This is taking a while">They will show up here by themselves.</Empty>
  if (isLate) return <Empty title="Can’t reach Cohere">They will show up as soon as you’re back online.</Empty>
  if (isLooking) return <Empty title="Looking around…">We’re finding out who’s here.</Empty>
  if (group === "mutuals") return <Note>None of your Bluesky mutuals are here yet.</Note>
  if (group === "following") return <Note>Nobody you follow is here yet.</Note>
  if (group === "followers") return <Note>None of your followers is here yet.</Note>
  if (group === "network") return <Note>Nobody you follow on Bluesky or who follows you is here yet.</Note>
  return (
    <Empty
      title="You’re the first one here"
      action={
        <Button size="lg" onClick={shareSite} className="h-11 rounded-xl px-5 lg:h-9 lg:rounded-lg lg:px-3.5">
          Invite somebody
        </Button>
      }
    >
      Invite someone to answer the same questions and see how much you agree.
    </Empty>
  )
}

function Empty({ title, children, action }: { title: string; children: string; action?: ReactNode }) {
  return (
    <div data-rise role="status" className="px-6 py-16 text-center lg:pt-[16vh]">
      <p className="mb-1.5 text-lg font-semibold">{title}</p>
      <p className="mx-auto mb-5 max-w-sm text-sm text-pretty text-muted-foreground">{children}</p>
      {action}
    </div>
  )
}

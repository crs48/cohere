import { Globe, ListChecks, MessagesSquare } from "lucide-react"
import { Link } from "@/lib/router"
import { PROPOSAL_HANDLE, PROPOSAL_TAG } from "../../shared/proposals.ts"

export function ProposalSteps({ refining }: { refining: boolean }) {
  return (
    <ol className="grid gap-3 text-sm text-pretty wrap-anywhere text-muted-foreground lg:text-2sm">
      <li className="flex gap-3">
        <Globe className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden />
        <p>
          <strong className="font-medium text-foreground">You post publicly on Bluesky.</strong> Keep{" "}
          {`@${PROPOSAL_HANDLE} #${PROPOSAL_TAG}`} at the start so we can find it.{" "}
          {refining
            ? "Keep the link at the end so we know which statement you’re refining."
            : "The link takes people to your topic on Cohere."}
        </p>
      </li>
      <li className="flex gap-3">
        <MessagesSquare className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden />
        <p>
          <strong className="font-medium text-foreground">People can join the conversation.</strong> They can like your
          post, reply on Bluesky or suggest new wording. The discussion can also appear in{" "}
          <Link className="underline underline-offset-2" to="/proposals">
            Proposals
          </Link>{" "}
          on Cohere.
        </p>
      </li>
      <li className="flex gap-3">
        <ListChecks className="mt-0.5 size-4 shrink-0" strokeWidth={1.75} aria-hidden />
        <p>
          <strong className="font-medium text-foreground">Our team reviews the proposal.</strong> Likes help us gauge
          interest. We read the replies and decide whether to add your statement to Cohere’s main list. We may edit it
          or combine similar proposals.
        </p>
      </li>
    </ol>
  )
}

import type { Priority } from "./protocol.ts"
import type { Post } from "./talk.ts"

export const PROPOSAL_HANDLE = "cohere.fyi"
export const PROPOSAL_TAG = "proposal"
export const proposalLink = (topicId?: string, refines?: string) => {
  const path = refines ? `q/${refines}` : topicId ? `t/${topicId}` : null
  return path && `https://${PROPOSAL_HANDLE}/${path}`
}
export const proposalText = (body: string, topicId?: string, refines?: string) => {
  const link = proposalLink(topicId, refines)
  return `@${PROPOSAL_HANDLE} #${PROPOSAL_TAG}\n\n${body}${link ? `\n\n${link}` : ""}`
}

export const proposalSorts = ["popular", "recent", "discussed", "integrated", "yours", "open"] as const
export type ProposalSort = (typeof proposalSorts)[number]
export interface ProposalQuery {
  sort?: ProposalSort | undefined
  before?: string | undefined
  question?: string | undefined
  uri?: string | undefined
}

export interface ProposalPost extends Post {
  cid: string
  /** Omitted when no account is connected or Bluesky could not confirm it. */
  liked?: boolean
}
export interface Proposal extends ProposalPost {
  body: string
  topicId?: string
  /** The original statement linked in this post. */
  refines?: string
  replies: ProposalPost[]
  more: number
  /** The public statement that grew out of this post. */
  question?: string
}
export interface ProposalPage {
  proposals: Proposal[]
  next: string | null
  incomplete: boolean
  forMembers: boolean
}
export interface WriterState {
  enabled: boolean
  connected: boolean
}

export type ProposalAction =
  | { action: "propose"; body: string; topicId?: string; refines?: string; key: string }
  | { action: "reply"; uri: string; cid: string; body: string; key: string }
  | { action: "like" | "unlike"; uri: string; cid: string }
  | { action: "report"; uri: string }
export type ProposalResult =
  { ok: true; uri?: string } | { error: "connect" | "invalid" | "gone" | "unavailable" | "disabled" | "limit" }

export const MOST_SOURCES = 12
export interface ReviewProposals extends ProposalPage {
  announce: boolean
}
export type Integration = {
  sources: { uri: string; cid: string }[]
  announce: boolean
} & (
  | { action: "publish"; body: string; topicId: string; spicy: boolean; priority?: Priority }
  | { action: "attach"; into: string }
)

export type Integrated =
  { id: string } | { problem: "changed" | "topic" | "body" | "duplicate" | "missing" | "conflict" | "disabled" }

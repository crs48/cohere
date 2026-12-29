import type { ComponentProps, ReactNode } from "react"

/** Leads to some other site. What people link to is their business, and that site does not hear where they came from. */
export const Out = (props: ComponentProps<"a"> & { children: ReactNode }) => (
  <a target="_blank" rel="nofollow ugc noopener noreferrer" {...props} />
)

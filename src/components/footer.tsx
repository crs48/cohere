import { ArrowUpRight, ChevronDown, CodeXml, FileText, Mail, ShieldCheck } from "lucide-react"
import { Out } from "@/components/out"
import { Link, usePlace } from "@/lib/router"
import { cn } from "@/lib/utils"
import { store, useSubject } from "@/sync/client"

/** On a phone the links are tucked away under You, even before signing in. */
export function AboutCohere({ className }: { className?: string }) {
  return (
    <details
      className={cn(
        "group mx-auto max-w-sm scroll-mb-[calc(4rem+env(safe-area-inset-bottom))] px-5 lg:hidden",
        className,
      )}
      onToggle={({ currentTarget }) => {
        if (currentTarget.open) currentTarget.scrollIntoView({ block: "nearest" })
      }}
    >
      <summary className="mx-auto flex min-h-11 w-fit cursor-pointer list-none items-center gap-1.5 rounded-lg px-2 text-sm text-muted-foreground outline-none group-open:text-foreground focus-visible:ring-2 focus-visible:ring-ring-soft [&::-webkit-details-marker]:hidden">
        About Cohere
        <ChevronDown className="size-4 shrink-0 group-open:rotate-180" strokeWidth={1.75} aria-hidden />
      </summary>
      <SiteLinks />
    </details>
  )
}

const link =
  "flex items-center outline-none focus-visible:ring-2 focus-visible:ring-ring-soft max-lg:min-h-12 max-lg:gap-3 max-lg:rounded-lg max-lg:px-3 max-lg:py-1.5 max-lg:hover:bg-lens max-lg:active:bg-lens lg:min-h-7 lg:gap-0.5 lg:rounded-sm lg:underline-offset-4 lg:hover:text-foreground lg:hover:underline lg:aria-[current=page]:text-foreground lg:pointer-coarse:min-h-11"
const icon = "size-4.5 shrink-0 text-muted-foreground lg:hidden"

export function SiteLinks() {
  const { path } = usePlace()
  useSubject("catalogue")
  const { contact } = store
  return (
    <nav
      aria-label="About Cohere"
      className="max-lg:mt-1 max-lg:rounded-xl max-lg:p-1 max-lg:text-md max-lg:shadow-(--raised-edge) lg:mx-2 lg:mt-2 lg:flex lg:shrink-0 lg:flex-wrap lg:justify-between lg:gap-x-2 lg:border-t lg:pt-1.5 lg:text-xs lg:text-muted-foreground"
    >
      <Link to="/terms" aria-current={path === "/terms" ? "page" : undefined} className={link}>
        <FileText className={icon} strokeWidth={1.75} aria-hidden />
        <span>
          Terms<span className="lg:sr-only"> of Service</span>
        </span>
      </Link>
      <Link to="/privacy" aria-current={path === "/privacy" ? "page" : undefined} className={link}>
        <ShieldCheck className={icon} strokeWidth={1.75} aria-hidden />
        <span>
          Privacy<span className="lg:sr-only"> policy</span>
        </span>
      </Link>
      {contact && (
        <a href={`mailto:${contact}`} className={link}>
          <Mail className={icon} strokeWidth={1.75} aria-hidden />
          Contact
        </a>
      )}
      <Out href="https://github.com/crs48/cohere" title="Opens in a new tab" className={link}>
        <CodeXml className={icon} strokeWidth={1.75} aria-hidden />
        <span>
          Source<span className="lg:sr-only"> code</span>
        </span>
        <ArrowUpRight
          className="ml-auto size-4 shrink-0 text-muted-foreground lg:size-3"
          strokeWidth={1.75}
          aria-hidden
        />
      </Out>
    </nav>
  )
}

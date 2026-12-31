import { ArrowUpRight } from "lucide-react"
import { Out } from "@/components/out"
import { Link } from "@/lib/router"
import { store, useSubject } from "@/sync/client"

const group = "flex flex-wrap items-center justify-center gap-x-5"
const link =
  "inline-flex min-h-11 scroll-mb-[calc(4rem+env(safe-area-inset-bottom))] items-center gap-1 rounded-sm underline-offset-4 outline-none hover:text-foreground hover:underline focus-visible:ring-2 focus-visible:ring-ring-soft aria-[current=page]:text-foreground lg:scroll-mb-4 lg:pointer-fine:min-h-8"

export function Footer({ path }: { path: string }) {
  useSubject("catalogue")
  const { contact } = store
  return (
    <footer className="ruled mx-(--aside) flex flex-wrap justify-center gap-x-5 px-5 py-2 text-2sm text-muted-foreground sm:justify-between lg:py-3">
      <div className={group}>
        <Link to="/terms" aria-current={path === "/terms" ? "page" : undefined} className={link}>
          Terms of Service
        </Link>
        <Link to="/privacy" aria-current={path === "/privacy" ? "page" : undefined} className={link}>
          Privacy policy
        </Link>
      </div>
      <div className={group}>
        {contact && (
          <a href={`mailto:${contact}`} className={link}>
            Contact
          </a>
        )}
        <Out href="https://github.com/crs48/cohere" title="Opens in a new tab" className={link}>
          Source code
          <ArrowUpRight className="size-3.5" strokeWidth={1.75} aria-hidden />
        </Out>
      </div>
    </footer>
  )
}

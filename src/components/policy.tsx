import type { ReactNode } from "react"
import { Column, Header, PageTitle, Title } from "@/components/chrome"
import { Link } from "@/lib/router"
import { useTitle } from "@/lib/title"
import { store, useSubject } from "@/sync/client"

const link = "font-medium text-foreground underline underline-offset-2"

export function PolicyLinks() {
  return (
    <p className="flex flex-wrap justify-center gap-x-5 gap-y-2 px-5 py-3 text-sm">
      <Link to="/terms" className={link}>
        Terms of Service
      </Link>
      <Link to="/privacy" className={link}>
        Privacy policy
      </Link>
    </p>
  )
}

export function Policy({
  title,
  intro,
  children,
}: {
  title: "Privacy policy" | "Terms of Service"
  intro: string
  children: ReactNode
}) {
  useTitle(title)
  useSubject("catalogue")
  const { contact } = store
  return (
    <>
      <Header back title={<Title>{title}</Title>} />
      <Column>
        <article className="flex flex-col gap-7 px-5 pt-1 pb-12 lg:max-w-2xl lg:pt-9 lg:pb-16">
          <div data-rise>
            <PageTitle>{title}</PageTitle>
            <p className="mt-1.5 text-pretty lg:mt-0">{intro}</p>
            <p className="mt-2 text-sm text-muted-foreground">
              Updated <time dateTime="2026-12-28">December 28, 2026</time>
            </p>
          </div>
          {children}
          {contact && (
            <Part title="Questions or concerns?">
              For help, to flag a mistake or to ask about your data,{" "}
              <a href={`mailto:${contact}`} className={link}>
                write to us
              </a>{" "}
              at <span className="wrap-anywhere">{contact}</span>. If you can’t sign in, we can help you delete your
              account after we check it’s yours.
            </Part>
          )}
          <p className="text-sm">
            {title === "Privacy policy" ? (
              <Link to="/terms" className={link}>
                Terms of Service
              </Link>
            ) : (
              <Link to="/privacy" className={link}>
                Privacy policy
              </Link>
            )}
          </p>
        </article>
      </Column>
    </>
  )
}

export function Part({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section data-rise>
      <h2 className="mb-1.5 font-semibold lg:text-md">{title}</h2>
      <div className="space-y-2 text-md leading-6 text-pretty text-muted-foreground lg:text-sm lg:leading-5.5">
        {children}
      </div>
    </section>
  )
}

export function YouLink() {
  return (
    <Link to="/you" className={link}>
      You
    </Link>
  )
}

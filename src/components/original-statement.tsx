import { SpicyMark } from "@/components/spicy"
import { Link } from "@/lib/router"
import { store, useSubject } from "@/sync/client"

/** Like the duplicate search, the review queue has to include spicy statements. */
export function OriginalStatement({ id, review = false }: { id: string; review?: boolean }) {
  useSubject("catalogue")
  const original = store.questions.get(id)
  const hidden = original?.spicy && !review && !store.showSpicy
  return (
    <p className="mt-1 text-sm wrap-anywhere text-muted-foreground lg:text-2sm">
      {original ? (
        <>
          Refines{" "}
          <Link to={`/q/${id}`} className="underline underline-offset-2">
            {original.spicy && !hidden && <SpicyMark />}
            {hidden ? "a spicy statement" : original.body}
          </Link>
        </>
      ) : (
        "Original statement unavailable."
      )}
    </p>
  )
}

import { type RefObject, useLayoutEffect } from "react"

/**
 * Lets a field grow with what is written in it, between the least and the most that its style allows. Most browsers
 * do that by themselves where the style asks for it. In the others the field is as high as its text each time that
 * changes.
 */
export function useGrowing(field: RefObject<HTMLTextAreaElement | null>, text: string): void {
  // biome-ignore lint/correctness/useExhaustiveDependencies: the text is what it grows with
  useLayoutEffect(() => {
    const { current } = field
    if (!current || CSS.supports("field-sizing", "content")) return
    // Only from nothing does it say how much room the text takes.
    current.style.height = "auto"
    const { borderTopWidth, borderBottomWidth } = getComputedStyle(current)
    current.style.height = `${current.scrollHeight + Number.parseFloat(borderTopWidth) + Number.parseFloat(borderBottomWidth)}px`
  }, [field, text])
}

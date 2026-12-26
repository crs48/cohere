import { goTo } from "./part"
import { navigate } from "./router"

/** Which question somebody wants to talk about. Once the way to do that is there, it takes the focus. */
let wanted: string | null = null
export function takeWanted(question: string): boolean {
  const isWanted = wanted === question
  wanted = null
  return isWanted
}

/** Leads to what people say about a question, and to where one can join in. */
export function talkAbout(question: string): void {
  if (location.pathname !== `/q/${question}`) {
    wanted = question
    navigate(`/q/${question}#talk`)
    return
  }
  goTo("talk")
  document.querySelector<HTMLElement>("#talk .talk-begin")?.focus({ preventScroll: true })
}

import "./index.css"
import { StrictMode } from "react"
import { createRoot } from "react-dom/client"
import type { SyncResponse } from "../shared/protocol.ts"
import type { PostingNews } from "../shared/talk.ts"
import { App } from "./app.tsx"
import { Recover } from "./components/recover.tsx"
import { listenToAim } from "./lib/aim.ts"
import { allowing, readNews, takePlace } from "./lib/allowing.ts"
import { inPlace, landLater } from "./lib/answering.ts"
import { keepDraft, moveDraft } from "./lib/asking.ts"
import { follow } from "./lib/follow.ts"
import { listenToKeys } from "./lib/keys.ts"
import { notify } from "./lib/notice.ts"
import { close as closePeek, listenToRest, peek } from "./lib/peek.ts"
import { finishConnecting } from "./lib/proposals.ts"
import { navigate } from "./lib/router.tsx"
import { asking, comeBack, readProblem, signInProblem } from "./lib/signin.ts"
import { getUp, listenToTime, sitting } from "./lib/sitting.ts"
import { listenToSwipes } from "./lib/swipe.ts"
import { backTo, type Place } from "./lib/talking.ts"
import { ignoreSecondTaps } from "./lib/twice.ts"
import { keepCopy } from "./lib/updates.ts"
import { keepBackgrounds } from "./sync/backgrounds.ts"
import { backgrounds, before, circle, engine, posting, store } from "./sync/client.ts"
import { whenIdle } from "./sync/engine.ts"

/** Why somebody who is back from Bluesky is not signed in. They hear of it first of all, so this has to come first. */
const PROBLEMS = {
  failed: "Signing in didn’t work.",
  // It can happen with a site on the home screen, when the phone opens Bluesky somewhere else.
  "other-browser": "You began to sign in in another browser. Go back there, or try it here.",
}
/** They were signed in under the address the site had before, and the page there has brought them here. */
const MOVED = "Cohere has moved to this address, and everything you said is here. Sign in once more to go on."
/** What Bluesky's question came to, whether Cohere may post for them. */
const NEWS: Record<PostingNews, string> = {
  ready: "Bluesky said yes. You can post from here now.",
  cancelled: "You said no at Bluesky, so nothing has changed.",
  "other-account": "That was another Bluesky account than the one you’re signed in with here. Nothing was kept.",
  failed: "That didn’t work, and nothing was kept.",
}

await engine.load(sentAlong())
welcomeBack()
finishConnecting()

// Another tab can hide a question while its words or answer are open above this page.
store.watch("catalogue", () => {
  if (store.showSpicy) return
  const hidden = (id?: string) => id && store.questions.get(id)?.spicy
  if (hidden(peek.get()?.id)) closePeek()
  if (hidden(sitting.get()?.id)) getUp()
  if (hidden(asking.get()?.answer?.id)) asking.set(null)
})

// Safari only shows a button as pressed if something on the page listens for touches.
document.addEventListener("touchstart", () => {}, { passive: true })

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <Recover>
      <App />
    </Recover>
  </StrictMode>,
)
follow()
listenToRest()
listenToKeys()
listenToSwipes()
ignoreSecondTaps()
listenToAim()
listenToTime()
engine.start()
circle.start(inPlace)
keepCopy()
keepBackgrounds(backgrounds, whenIdle)

/** Somebody may have just been to Bluesky, to sign in or to say whether Cohere may post for them. */
function welcomeBack(): void {
  // The address says who has just signed in, so this has to come first.
  const back = comeBack(store.who)
  const here = location.pathname + location.search
  const withoutProblem = readProblem(here)
  const said = readNews(withoutProblem ?? here)
  const address = said?.address ?? withoutProblem
  if (address) {
    const place = navigate(address, { replace: true })
    // Only what they were writing right there. Something they had begun before that is still where they left it.
    if (location.pathname === "/ask") moveDraft(place)
  }
  // Where they were writing when they left. It is only good for the way back, so it goes in any case.
  const writing = takePlace()
  // The page that they left knew that they can write here, so the field is there again without waiting for the server.
  if (writing || back?.say) posting.assume("ask")
  if (said?.news) void hear(said.news, writing ?? placeHere())
  const problem = signInProblem.get()
  if (problem === "cancelled") {
    // Somebody may have signed in on another tab in the meantime.
    if (!store.who) notify("You’re not signed in.")
  } else if (problem === "moved") {
    // Whoever has been here before is signed in already, and has nothing to do.
    if (!store.who) notify(MOVED, { label: "Sign in", run: () => asking.set({}) })
  } else if (problem) notify(PROBLEMS[problem], { label: "Try again", run: () => asking.set({}) })
  // If they are not signed in after all, what they had tapped is gone.
  if (!back) return
  if (back.answer) landLater(back.answer)
  // A sign-in started on the old form can only restore a draft. Public posting needs a separate decision.
  if (back.question) {
    const { body, topicId } = back.question
    const place = navigate("/ask", { replace: true })
    keepDraft({ place, text: body, topicId })
  }
  // What they wrote is in its field again, and they are shown where that is. Sending it is up to them.
  if (back.say) backTo(back.say)
  void greet()
}

/** The question that this page is about, as a place to write about it. */
function placeHere(): Place | null {
  const [, first, question, more] = location.pathname.split("/")
  return first === "q" && question && !more ? { question, parent: null } : null
}

/**
 * Bluesky has asked them whether Cohere may post for them, and this is what came of it. Their text is where they left
 * it, and nothing is sent by itself: a public post is theirs to send.
 *
 * It is the address that says what came of it, and an address is easily made up. So the server has the last word:
 * where nobody can post from here there is nothing to say, and a yes that it does not know of was not one.
 */
async function hear(said: PostingNews, place: Place | null): Promise<void> {
  if (place) backTo(place)
  await posting.look()
  const now = posting.now.get()
  if (!posting.known.get() || now === "off" || now === "sign-in") return
  const news = said === "ready" && now !== "ready" ? "failed" : said
  const isWorthAnotherTry = (news === "other-account" || news === "failed") && place !== null
  notify(NEWS[news], isWorthAnotherTry ? { label: "Try again", run: () => allowing.set(place) } : undefined)
}

/** Says who they are now, and whether there is something from before that only they can decide about. */
async function greet(): Promise<void> {
  const old = await before()
  const say = () => {
    const me = store.me!
    // Until the server has said more, there is no name to call them by.
    if (me.handle === me.did) return
    stop()
    const text = `Signed in as @${me.handle}`
    if (!old) notify(text)
    else notify(`${text}. This browser has answers from before.`, { label: "Look", run: () => navigate("/you") })
  }
  const stop = store.watch("me", say)
  say()
}

/** The questions that came with the page, unless the connection broke off in the middle of them. */
function sentAlong(): SyncResponse | null {
  try {
    return JSON.parse(document.getElementById("snapshot")?.textContent ?? "null")
  } catch {
    return null
  }
}

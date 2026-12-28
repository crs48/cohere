import { Signal } from "./signal.ts"

function read(name: string, initial: boolean): boolean {
  try {
    const saved = localStorage.getItem(name)
    return initial ? saved !== "off" : saved === "on"
  } catch {
    return initial
  }
}

/** Something that stays the way you set it on this device. */
function remembered(name: string, initial = true): Signal<boolean> {
  const setting = new Signal(read(name, initial))
  setting.watch(() => {
    try {
      localStorage.setItem(name, setting.get() ? "on" : "off")
    } catch {
      // No storage, no memory. It still holds until the page is closed.
    }
  })
  return setting
}

/** Whether you go on to the next question after each answer. For whoever wants less motion, it is simply there at once. */
export const autoAdvance = remembered("cohere:auto-advance")
/** Whether a gong is to be heard when you sit with a question. */
export const sound = remembered("cohere:gong")
/** Only people who asked for them should see the more personal questions. */
export const spicy = remembered("cohere:spicy", false)

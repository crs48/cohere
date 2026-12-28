import { Signal } from "./signal.ts"

function read(name: string, initial: boolean): boolean | undefined {
  try {
    const saved = localStorage.getItem(name)
    return initial ? saved !== "off" : saved === "on"
  } catch {
    return undefined
  }
}

/** Something that stays the way you set it on this device. */
function remembered(name: string, { initial = true, acrossTabs = false } = {}): Signal<boolean> {
  let last = read(name, initial) ?? initial
  const setting = new Signal(last)
  setting.watch(() => {
    // A change seen in another tab must not be written back, especially after clearing the storage.
    if (last === setting.get()) return
    last = setting.get()
    try {
      localStorage.setItem(name, last ? "on" : "off")
    } catch {
      // No storage, no memory. It still holds until the page is closed.
    }
  })
  if (acrossTabs && typeof window !== "undefined") {
    // A restored page can have missed several changes. Always take the latest one.
    const restore = () => {
      last = read(name, initial) ?? last
      setting.set(last)
    }
    window.addEventListener("storage", ({ key }) => {
      if (key === name || key === null) restore()
    })
    window.addEventListener("pageshow", ({ persisted }) => {
      if (persisted) restore()
    })
  }
  return setting
}

/** Whether you go on to the next question after each answer. For whoever wants less motion, it is simply there at once. */
export const autoAdvance = remembered("cohere:auto-advance")
/** Whether a gong is to be heard when you sit with a question. */
export const sound = remembered("cohere:gong")
/** Only people who asked for them should see the more personal questions. */
export const spicy = remembered("cohere:spicy", { initial: false, acrossTabs: true })

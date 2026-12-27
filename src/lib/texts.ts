// What the page has to know at once about the background texts, which only come later. vite.config.ts puts it in here.
declare const OPEN_QUESTIONS: string[]
declare const EDITION: string

/** The starter questions that nobody has looked into yet. */
export const openQuestions = new Set(OPEN_QUESTIONS)
/** Another one whenever any of the texts has changed. */
export const edition = EDITION

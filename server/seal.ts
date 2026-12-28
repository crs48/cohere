import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"

/** What a sealed text begins with, so that another way of sealing could tell its own from these. */
const KIND = 1
const [NONCE, TAG] = [12, 16]

export type Seal = ReturnType<typeof createSeal>

/** The key as it stands in the settings: 64 hex characters, which are 32 bytes. Null if it is anything else. */
export const keyFrom = (written: string): Buffer | null =>
  /^[0-9a-f]{64}$/i.test(written) ? Buffer.from(written, "hex") : null

/**
 * Seals what nobody may read in the database, with a key that is not in there (AES-256-GCM). Each text gets a number
 * of its own that is never used twice, and it says whom it is `about`: in somebody else's row it does not open.
 */
export function createSeal(key: Uint8Array) {
  return {
    seal(text: string, about: string): Buffer {
      const nonce = randomBytes(NONCE)
      const cipher = createCipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(about))
      const sealed = Buffer.concat([cipher.update(text, "utf8"), cipher.final()])
      return Buffer.concat([Buffer.from([KIND]), nonce, cipher.getAuthTag(), sealed])
    },

    /** Null if it was sealed with another key, is about somebody else, or is not what was sealed. */
    open(sealed: Uint8Array, about: string): string | null {
      if (sealed[0] !== KIND || sealed.length < 1 + NONCE + TAG) return null
      const [nonce, tag, rest] = [
        sealed.subarray(1, 1 + NONCE),
        sealed.subarray(1 + NONCE, 1 + NONCE + TAG),
        1 + NONCE + TAG,
      ]
      try {
        const opener = createDecipheriv("aes-256-gcm", key, nonce).setAAD(Buffer.from(about)).setAuthTag(tag)
        return Buffer.concat([opener.update(sealed.subarray(rest)), opener.final()]).toString("utf8")
      } catch {
        return null
      }
    },
  }
}

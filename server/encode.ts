import { promisify } from "node:util"
import { brotliCompress, constants, gzip } from "node:zlib"

export type Encoding = "br" | "gzip" | "identity"

export function preferredEncoding(accepted = ""): Encoding {
  const names = accepted.split(",").map((part) => part.trim())
  return names.includes("br") ? "br" : names.includes("gzip") ? "gzip" : "identity"
}

const brotli = promisify(brotliCompress)
const zip = promisify(gzip)

/** More `effort` than usual is worth it for what is made once and sent many times. */
export async function encode(text: string, encoding: Encoding, effort = 5): Promise<Uint8Array<ArrayBuffer>> {
  if (encoding === "br") {
    const params = { [constants.BROTLI_PARAM_QUALITY]: effort, [constants.BROTLI_PARAM_SIZE_HINT]: text.length }
    return new Uint8Array(await brotli(text, { params }))
  }
  if (encoding === "gzip") return new Uint8Array(await zip(text))
  return new TextEncoder().encode(text)
}

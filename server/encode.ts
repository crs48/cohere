import { promisify } from "node:util"
import { brotliCompress, constants, gzip } from "node:zlib"

export type Encoding = "br" | "gzip" | "identity"

/** Whoever asks says what they can take, and may add how much they like it: "gzip;q=0.8". With "q=0", they cannot. */
export function preferredEncoding(accepted = ""): Encoding {
  const names = accepted
    .toLowerCase()
    .split(",")
    .filter((part) => !/;\s*q=0(\.0*)?\s*$/.test(part))
    .map((part) => part.split(";")[0]!.trim())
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

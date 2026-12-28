import assert from "node:assert/strict"
import { once } from "node:events"
import { createServer } from "node:http"
import type { AddressInfo } from "node:net"
import { test } from "node:test"
import { get, offline, prepare } from "../scripts/background/web.ts"

test("what asks other sites is installed and knows this Node, and says so plainly if it is not", async () => {
  await prepare()
  const missing = Promise.reject(new Error("Cannot find package"))
  await assert.rejects(
    prepare(missing),
    /^Error: The commands that ask other sites cannot start\. Has “npm install” run\? \(Cannot find package\)\nIf it cannot run here, open each page with a reader of your own, and say so in the pull request\.$/,
  )
})

test("where the one way out is a proxy, it says that the commands do not use it", () => {
  assert.equal(
    offline({}),
    "If this computer keeps the commands off the network, open each page with a reader of your own, and say so in the pull request.",
  )
  for (const name of ["HTTPS_PROXY", "https_proxy", "HTTP_PROXY", "ALL_PROXY"])
    assert.match(
      offline({ [name]: "http://127.0.0.1:3128" }),
      /pull request\. A proxy is set here, and the commands do not use it/,
    )
  assert.equal(offline({ HTTPS_PROXY: "" }), offline({}))
})

test("the tool asks nothing of this computer, under whatever name a page sends it there", async () => {
  let asked = 0
  const server = createServer((_, response) => {
    asked++
    response.end("What only this computer should see.")
  }).listen(0, "127.0.0.1")
  await once(server, "listening")
  const { port } = server.address() as AddressInfo
  try {
    for (const name of ["localhost", "127.0.0.1", "[::1]", "2130706433"])
      await assert.rejects(get(`http://${name}:${port}/inside`), /not a public address/, name)
    // With its dot it is a name like any other, and leads to the same place. Not every computer knows it, though.
    await assert.rejects(get(`http://localhost.:${port}/inside`), /not a public address|ENOTFOUND|fetch failed/)
    assert.equal(asked, 0)
  } finally {
    server.close()
  }
  // An address that some networks keep for themselves, and that the rule for names does not know. Nothing is sent.
  await assert.rejects(get("http://100.64.0.1/inside"), /^Error: not a public address$/)
})

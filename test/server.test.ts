import assert from "node:assert/strict"
import { test } from "node:test"
import { presence, serverName } from "../gui/server.ts"

const builtIn = { id: "opencode.agent", source: { type: "builtin" }, state: { status: "active" } }

test("a server without the plugin is told from one that is still loading it", () => {
  assert.equal(presence({ data: [] }), "loading")
  assert.equal(presence({ data: [builtIn] }), "absent")
  assert.equal(presence({ data: [builtIn, { id: "agents-panel", source: { type: "local", path: "/x" } }] }), "present")
  // As OpenCode 2.6.7 lists a plugin that failed: no id.
  assert.equal(presence({ data: [builtIn, { source: { type: "local", path: "/p/opencode-agents-panel" }, state: { status: "failed" } }] }), "present")
  assert.equal(presence(undefined), "unknown")
  assert.equal(presence({ data: "no" }), "unknown")
})

test("a server's name never shows what an address holds to sign in", () => {
  assert.equal(serverName("Atelier"), "Atelier")
  assert.equal(serverName("127.0.0.1:4096"), "127.0.0.1:4096")
  assert.equal(serverName("http://127.0.0.1:4096/"), "127.0.0.1:4096")
  assert.equal(serverName("https://opencode:s3cret@box.example:4096/a?token=abc#x"), "box.example:4096")
  assert.equal(serverName("https://opencode:s3/cr@et@box.example/a"), "box.example")
  assert.equal(serverName("opencode:s3cret@box"), "box")
  assert.equal(serverName(undefined), "")
})

import assert from "node:assert/strict"
import { test } from "node:test"
import { BUILT_IN_LOOK, contrast, DEFAULT_ICON, ICONS, lookOf, shown } from "../gui/look.ts"
import { guides, type SpentRow } from "../gui/spending.ts"
import { editAgent, parseAgent, removeField } from "../src/document.ts"

const FILE = "---\n# mon relecteur\ndescription: Relit # court\nmode: all\ncolor: \"#4493f8\"\n---\nTu relis.\n"

test("the icon is a comment, never a field OpenCode would send to the model", () => {
  const withIcon = editAgent(FILE, { icon: "shield" })
  assert.equal(withIcon, FILE.replace("---\n", "---\n# agents-panel icon: shield\n"))
  assert.equal(parseAgent(withIcon).icon, "shield")
  assert.equal(parseAgent(FILE).icon, undefined)
  assert.equal(editAgent(withIcon, { icon: "shield" }), withIcon)
  assert.equal(editAgent(withIcon, { icon: "flask" }), withIcon.replace("shield", "flask"))
  assert.equal(editAgent(withIcon, { icon: null }), FILE)
})

test("the icon outlives any other change", () => {
  const file = "---\n# agents-panel icon: flask\ndescription: x\nname: y\nmode: all\n---\nTexte\n"
  assert.equal(parseAgent(editAgent(file, { description: null })).icon, "flask")
  assert.equal(parseAgent(editAgent(file, { prompt: "autre" })).icon, "flask")
  assert.equal(parseAgent(removeField(file, "name")).icon, "flask")
  assert.equal(parseAgent(removeField(editAgent(file, { description: null }), "name")).icon, "flask")
  const windows = editAgent(FILE.replace(/\n/g, "\r\n"), { icon: "eye" })
  assert.equal(parseAgent(windows).icon, "eye")
  assert.ok(!/[^\r]\n/.test(windows))
  assert.equal(parseAgent("---\nmode: all\n---\n# agents-panel icon: eye\n").icon, undefined)
})

test("every agent has an icon, and OpenCode's own differ from each other", () => {
  assert.deepEqual(lookOf("x"), { icon: DEFAULT_ICON })
  assert.deepEqual(lookOf("x", { icon: "gone", color: "red" }), { icon: DEFAULT_ICON })
  assert.deepEqual(lookOf("constructor"), { icon: DEFAULT_ICON })
  assert.deepEqual(lookOf("build", { color: "#112233" }), { icon: BUILT_IN_LOOK.build!.icon, color: "#112233" })
  const own = Object.values(BUILT_IN_LOOK)
  assert.equal(new Set(own.map((l) => l.icon)).size, own.length)
  assert.equal(new Set(own.map((l) => l.color)).size, own.length)
  assert.equal(new Set(ICONS).size, ICONS.length)
})

test("any color can be seen on a light and on a dark theme", () => {
  for (const background of ["#ffffffff", "#fafafa", "#1c1c1c", "#000000"])
    for (const color of ["#e5534b", "#f0883e", "#d4a72c", "#3fb950", "#2dbdb6", "#4493f8", "#a371f7", "#db61a2", "#ffffff", "#000000", "#ffff00"]) {
      const { ink, line, tile } = shown(color, background)
      assert.ok(contrast(ink, tile) >= 4.4, `${color} on ${background}`)
      assert.ok(contrast(line, background) >= 3, `${color} line on ${background}`)
    }
})

test("the tree's lines stop at the last agent called", () => {
  const row = (agent: string, depth: number) => ({ id: agent, agent, depth }) as SpentRow
  const seen = guides([row("a", 0), row("b", 1), row("c", 2), row("d", 1), row("e", 2)])
  assert.deepEqual(seen.map((r) => r.guides.map((g) => `${g.caller}:${g.line}`)), [[], ["a:branch"], ["a:through", "b:last"], ["a:last"], ["a:none", "d:last"]])
  assert.deepEqual(seen.map((r) => r.calls), [true, true, false, true, false])
  assert.deepEqual(guides([]), [])
})

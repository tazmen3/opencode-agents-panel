import assert from "node:assert/strict"
import { chmod, lstat, mkdir, mkdtemp, readdir, readFile, stat, symlink, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { test } from "node:test"
import { NAME, slug } from "../gui/names.ts"
import { outcome, plain, taskTitle } from "../gui/tasks.ts"
import { editAgent, parseAgent, type Fields } from "../src/document.ts"
import { broadEffect, DETOURS, ENV_RULES, ownRules, RIGHT_IDS, rightState, setRight, surroundings, type Effect, type Rule } from "../src/permissions.ts"
import { configured, folderFor, projectDirs, Refused, remove, save, scan, type Live, type Place } from "../src/store.ts"

const rule = (action: string, resource: string, effect: Effect): Rule => ({ action, resource, effect })
const DEFAULTS = [rule("*", "*", "allow"), ...ENV_RULES]
const TAIL = [rule("browser", "*", "deny"), rule("skill", "browser", "deny")]
const BASE = [...DEFAULTS, ...TAIL]
const entries = (rules: Rule[]) => rules.map((r) => ({ rule: r }))
const rules = (list: { rule?: Rule }[]) => list.flatMap((e) => (e.rule ? [e.rule] : []))
const live = (id: string, permissions: Rule[] = BASE, extra: Partial<Live> = {}): Live => ({ id, mode: "primary", permissions, ...extra })
const LIVE = ["build", "compaction"].map((id) => live(id))
const refused = (code: string) => (e: unknown) => e instanceof Refused && e.code === code

async function place(): Promise<Place> {
  const root = await mkdtemp(join(tmpdir(), "agents-panel-"))
  const at = { global: join(root, "config"), directory: join(root, "repo", "sub"), project: join(root, "repo") }
  await mkdir(at.directory, { recursive: true })
  return at
}
async function put(path: string, text: string) {
  await mkdir(join(path, ".."), { recursive: true })
  await writeFile(path, text)
}
const only = async (at: Place, id: string) => (await scan(at)).find((f) => f.id === id)!

const FILE = `---
# mon relecteur
description: Relit le code # court
mode: subagent
steps: 8
request:
  body: { temperature: 0.1 }
permissions:
  # jamais de modification
  - action: edit
    resource: "*"
    effect: deny
  - action: edit
    resource: "docs/**"
    effect: allow # sauf la doc
  - { action: "forge_*", resource: "*", effect: ask }
---

Relis le code.

---

Un trait dans le texte.
`

test("the last matching rule wins", () => {
  assert.equal(broadEffect([rule("*", "*", "deny"), rule("edit", "*", "allow")], "edit"), "allow")
  assert.equal(broadEffect([rule("edit", "*", "allow"), rule("*", "*", "deny")], "edit"), "deny")
  assert.equal(broadEffect([rule("web*", "**", "ask")], "webfetch"), "ask")
  assert.equal(broadEffect([rule("edit", "src/*", "deny")], "edit"), "ask")
  assert.equal(broadEffect([rule("e.it", "*", "deny"), ], "edit"), "ask")
})
test("setting a right always gives that right, whatever the rules around it", () => {
  const effects: Effect[] = ["allow", "ask", "deny"]
  const pool = [rule("*", "*", "deny"), rule("*", "*", "allow"), rule("edit", "*", "ask"), rule("read", "*", "deny"), rule("web*", "*", "deny"), rule("shell", "git *", "allow"), rule("edit", "a/*", "deny"), rule("grep", "*", "ask")]
  const lists = [[], ...pool.map((r) => [r]), ...pool.flatMap((a) => pool.map((b) => [a, b])), pool, [...pool].reverse()]
  for (const own of lists)
    for (const before of [DEFAULTS, [...DEFAULTS, rule("*", "*", "deny")]])
      for (const right of RIGHT_IDS)
        for (const effect of effects) {
          const next = setRight(entries(own), right, effect, before, TAIL)
          assert.equal(rightState(right, rules(next), before, TAIL).effect, effect)
          for (const other of RIGHT_IDS) if (other !== right) assert.deepEqual(rightState(other, rules(next), before, TAIL).effect, rightState(other, own, before, TAIL).effect)
          for (const r of own.filter((r) => r.resource !== "*")) assert.ok(rules(next).includes(r), "narrower rules stay")
        }
})
test("exceptions survive a change and are reported", () => {
  const own = [rule("edit", "*", "deny"), rule("edit", "docs/**", "allow")]
  assert.deepEqual(rightState("edit", own, DEFAULTS).exceptions, [own[1]])
  assert.deepEqual(rules(setRight(entries(own), "edit", "ask", DEFAULTS)), [rule("edit", "*", "ask"), own[1]])
  assert.deepEqual(rightState("edit", [own[1]!, own[0]!], DEFAULTS).exceptions, [], "a later broad rule cancels them")
  assert.deepEqual(rules(setRight(entries([own[1]!]), "edit", "deny", DEFAULTS)), [own[0], own[1]])
})
test("allowing reads never opens .env files", () => {
  assert.deepEqual(rules(setRight([], "read", "allow", DEFAULTS)), [], "already allowed: nothing to write")
  const back = setRight(setRight([], "read", "deny", DEFAULTS), "read", "allow", DEFAULTS)
  assert.deepEqual(rules(back), [])
  const strict = rules(setRight([], "read", "allow", [rule("*", "*", "deny")]))
  const last = strict.filter((r) => r.action === "read").at(-3)
  assert.deepEqual(last, ENV_RULES[0])
  assert.deepEqual(rightState("read", strict).exceptions, [])
})
test("rights that disagree are shown as mixed", () => {
  assert.equal(rightState("web", [rule("webfetch", "*", "deny")], DEFAULTS).effect, "mixed")
})
test("no subagents also closes the ways around through other sessions", () => {
  const base: Rule[] = [{ action: "*", resource: "*", effect: "allow" }]
  const only: Rule[] = [{ action: "subagent", resource: "*", effect: "deny" }]
  assert.equal(rightState("subagent", only, base).open, true)
  for (const effect of ["deny", "ask"] as Effect[]) {
    const rules = setRight(only.map((rule) => ({ rule })), "subagent", effect, base).flatMap((e) => (e.rule ? [e.rule] : []))
    assert.deepEqual(rightState("subagent", rules, base), { effect, exceptions: [] })
    for (const action of DETOURS) assert.equal(broadEffect([...base, ...rules], action), "deny")
    // Allowing again leaves nothing behind.
    assert.deepEqual(setRight(rules.map((rule) => ({ rule })), "subagent", "allow", base), [])
  }
})
test("an agent's own rules are found inside what OpenCode reports", () => {
  const own = [rule("edit", "*", "deny")]
  assert.deepEqual(surroundings([...DEFAULTS, ...own, ...TAIL], own, BASE), { before: DEFAULTS, after: TAIL })
  assert.deepEqual(surroundings(undefined, [], BASE), { before: DEFAULTS, after: TAIL })
  assert.deepEqual(ownRules([...DEFAULTS, ...own, ...TAIL], BASE), own)
  assert.deepEqual(ownRules(BASE, BASE), [])
})

test("reading a file", () => {
  const a = parseAgent(FILE)
  assert.equal(a.description, "Relit le code")
  assert.equal(a.mode, "subagent")
  assert.equal(a.rules.length, 3)
  assert.match(a.prompt, /^Relis le code\.[\s\S]*Un trait dans le texte\.$/)
  assert.equal(parseAgent("juste du texte").prompt, "juste du texte")
  assert.equal(parseAgent("---\nmodel: {providerID: a, model: b/c, variant: high}\n---\n").model, "a/b/c#high")
  assert.equal(parseAgent("---\nmodel: a/b\nvariant: high\n---\n").model, "a/b#high")
  assert.equal(parseAgent("---\n---\nx").prompt, "x")
  assert.throws(() => parseAgent("---\ndescription: [oops\n---\n"))
})
test("an unchanged form leaves the file byte for byte", () => {
  const a = parseAgent(FILE)
  assert.equal(editAgent(FILE, { description: a.description, mode: a.mode, prompt: a.prompt, rights: { edit: "deny" } }, { before: DEFAULTS, after: TAIL }), FILE)
})
test("a change keeps comments, unknown fields, other rules and the prompt", () => {
  const next = editAgent(FILE, { description: "Nouveau: test", color: "#ff0000", model: "p/m#high", rights: { edit: "ask", shell: "deny" } }, { before: DEFAULTS, after: TAIL })
  for (const kept of ["# mon relecteur", "steps: 8", "temperature: 0.1", "# jamais de modification", "# sauf la doc", "forge_*", "Un trait dans le texte."]) assert.ok(next.includes(kept), kept)
  const a = parseAgent(next)
  assert.deepEqual([a.description, a.color, a.model, a.mode], ["Nouveau: test", "#ff0000", "p/m#high", "subagent"])
  assert.deepEqual(a.rules, [rule("edit", "*", "ask"), rule("edit", "docs/**", "allow"), rule("forge_*", "*", "ask"), rule("shell", "*", "deny")])
  assert.equal(next.slice(next.indexOf("\nRelis")), FILE.slice(FILE.indexOf("\nRelis")), "the prompt is untouched")
})
test("text is only ever text", () => {
  const nasty = ["---", 'a: "b"\n---\npermissions: []', "<script>alert(1)</script>", "#fff", "- x\n- y", "null", "yes", "'", "é🙂 : #"]
  for (const value of nasty) {
    const a = parseAgent(editAgent("---\n---\n", { description: value, mode: "primary", prompt: value }))
    assert.deepEqual([a.description, a.prompt, a.rules], [value, value, []])
  }
})
test("windows line endings and removed fields", () => {
  const next = editAgent("---\r\ndescription: a\r\ncolor: \"#112233\"\r\n---\r\n\r\nun\r\ndeux\r\n", { color: null, description: "b" })
  assert.equal(next, "---\r\ndescription: b\r\n---\r\n\r\nun\r\ndeux\r\n")
  assert.equal(editAgent("---\ndescription: a\n---\nx\n", { description: null }), "---\n---\nx\n")
})
test("OpenCode 1 rights are left alone", () => {
  const old = "---\ndescription: a\nmodel: a/b\nvariant: high\npermission:\n  bash: ask\n---\nx\n"
  assert.equal(parseAgent(old).legacy, true)
  const next = editAgent(old, { model: "c/d#low", rights: { edit: "deny" } })
  assert.equal(next, "---\ndescription: a\nmodel: c/d\nvariant: low\npermission:\n  bash: ask\n---\nx\n")
})

test("names become safe file names", () => {
  assert.equal(slug("Relecteur de code"), "relecteur-de-code")
  assert.equal(slug("  Œuvre d'été !  "), "oeuvre-d-ete")
  for (const evil of ["../../x", "a/b", "/etc/passwd", "..", "C:\\x", "a\u0000b", "."]) assert.ok(slug(evil) === "" || NAME.test(slug(evil)), evil)
  for (const evil of ["../x", "a/b", "", ".", "-a", "a-", "A", "é", "a\n", "x".repeat(65)]) assert.equal(NAME.test(evil), false, JSON.stringify(evil))
})
test("creating writes a standard file and never replaces one", async () => {
  const at = await place()
  const fields: Fields = { description: "Relit", mode: "subagent", prompt: "Relis.", rights: { edit: "deny" } }
  const { path } = await save(at, LIVE, { id: "relecteur", scope: "global", fields })
  assert.equal(path, join(at.global, "agents", "relecteur.md"))
  assert.equal(await readFile(path, "utf8"), '---\ndescription: Relit\nmode: subagent\npermissions:\n  - action: edit\n    resource: "*"\n    effect: deny\n---\n\nRelis.\n')
  assert.deepEqual(await readdir(join(at.global, "agents")), ["relecteur.md"])
  for (const id of ["relecteur", "build", "title"]) await assert.rejects(save(at, LIVE, { id, scope: "project", fields }), refused("taken"))
  for (const id of ["../evil", "a/b", "", "/tmp/x"]) await assert.rejects(save(at, LIVE, { id, scope: "global", fields }), refused("name"))
  const own = await save(at, LIVE, { id: "local", scope: "project", fields })
  assert.equal(own.path, join(at.project!, ".opencode", "agents", "local.md"))
})
test("changing keeps a backup, the mode, the symlink, and refuses a file changed elsewhere", async () => {
  const at = await place()
  const real = join(at.global, "dotfiles", "r.md")
  await put(real, FILE)
  await chmod(real, 0o600)
  await mkdir(join(at.global, "agents"))
  await symlink(real, join(at.global, "agents", "r.md"))
  const file = await only(at, "r")
  const done = await save(at, LIVE, { path: file.path, hash: file.hash, id: "r", scope: "global", fields: { description: "neuf" } })
  assert.ok((await lstat(file.path)).isSymbolicLink())
  assert.equal((await stat(real)).mode & 0o777, 0o600)
  assert.equal(await readFile(done.backup!, "utf8"), FILE)
  assert.equal(parseAgent(await readFile(real, "utf8")).description, "neuf")
  await assert.rejects(save(at, LIVE, { path: file.path, hash: file.hash, id: "r", scope: "global", fields: { description: "x" } }), refused("changed"))
  await assert.rejects(save(at, LIVE, { path: join(at.global, "opencode.json"), hash: "", id: "r", scope: "global", fields: {} }), refused("missing"))
})
test("renaming moves the agent and keeps the old file in backup", async () => {
  const at = await place()
  await put(join(at.global, "agents", "a.md"), "---\nname: chef\ndescription: d\n---\nx\n")
  await put(join(at.global, "agents", "team", "b.md"), "---\ndescription: d\n---\nx\n")
  const a = await only(at, "chef")
  const done = await save(at, LIVE, { path: a.path, hash: a.hash, id: "patron", scope: "global", fields: {} })
  assert.ok(done.backup)
  const b = await only(at, "team/b")
  await save(at, LIVE, { path: b.path, hash: b.hash, id: "c", scope: "global", fields: {} })
  assert.deepEqual((await scan(at)).map((f) => f.id).sort(), ["c", "patron"])
})
test("copying keeps what the form does not show", async () => {
  const at = await place()
  await put(join(at.global, "agents", "a.md"), FILE)
  await save(at, LIVE, { id: "b", scope: "project", copyOf: "a", fields: { rights: { shell: "deny" } } })
  const text = (await only(at, "b")).text
  for (const kept of ["steps: 8", "docs/**", "# mon relecteur", "Relis le code."]) assert.ok(text.includes(kept), kept)
  const plan = live("plan", [...DEFAULTS, rule("edit", "*", "deny"), rule("edit", "/home/me/.opencode/plan/*", "allow"), ...TAIL])
  await save(at, [...LIVE, plan], { id: "p", scope: "global", copyOf: "plan", fields: { mode: "primary" } })
  assert.deepEqual((await only(at, "p")).parsed!.rules, [rule("edit", "*", "deny"), rule("edit", "/home/me/.opencode/plan/*", "allow")])
})
test("deleting keeps a backup and only touches agent files", async () => {
  const at = await place()
  await put(join(at.global, "agents", "a.md"), FILE)
  await put(join(at.global, "opencode.json"), "{}")
  await assert.rejects(remove(at, join(at.global, "opencode.json"), ""), refused("missing"))
  const a = await only(at, "a")
  await assert.rejects(remove(at, a.path, "old"), refused("changed"))
  assert.equal(await readFile((await remove(at, a.path, a.hash)).backup, "utf8"), FILE)
  assert.deepEqual(await scan(at), [])
})
test("project files win over global ones, and broken files are reported", async () => {
  const at = await place()
  await put(join(at.global, "agents", "a.md"), "---\ndescription: global\n---\n")
  await put(join(at.project!, ".opencode", "agents", "a.md"), "---\ndescription: projet\n---\n")
  await put(join(at.directory, ".opencode", "agent", "bad.md"), "---\ndescription: [x\n---\n")
  const files = await scan(at)
  assert.deepEqual(files.filter((f) => f.id === "a").map((f) => f.scope), ["global", "project"])
  assert.ok(files.find((f) => f.id === "bad")!.error)
  assert.deepEqual(projectDirs("/a/b"), ["/.opencode", "/a/.opencode", "/a/b/.opencode"])
})
test("configuration files are read, comments included, and never written", async () => {
  const at = await place()
  const text = '{\n // note\n "agents": { "x": { "mode": "all" }, "constructor": {} }, }\n'
  await put(join(at.global, "opencode.jsonc"), text)
  const found = await configured(at)
  assert.deepEqual(found.x, [join(at.global, "opencode.jsonc")])
  await assert.rejects(save(at, LIVE, { id: "x", scope: "global", fields: {} }), refused("taken"))
  assert.equal(await readFile(join(at.global, "opencode.jsonc"), "utf8"), text)
})
test("a folder outside any project keeps its own agents", () => {
  assert.equal(folderFor({ global: "/g", directory: "/data/x", project: "/" }, "project"), "/data/x/.opencode/agents")
  assert.equal(folderFor({ global: "/g", directory: "/data/x", project: "/other" }, "project"), "/data/x/.opencode/agents")
})

test("a task's result is its last reply with words", () => {
  const reply = (text: string) => ({ type: "assistant", content: [{ type: "reasoning", text: "hmm" }, { type: "text", text }] })
  const over = (result: string) => ({ outcome: result, time: { created: 1, busy: 2, idle: 3 } })
  assert.deepEqual(outcome({ time: { created: 1 } }, [], 0), { state: "running", text: "" })
  assert.deepEqual(outcome({ time: { created: 1, busy: 2 } }, [reply("je lis")], 1), { state: "waiting", text: "je lis" })
  assert.equal(outcome({ outcome: "succeeded", time: { created: 1, busy: 5, idle: 3 } }, [], 0).state, "running")
  assert.equal(outcome({ time: { created: 1, busy: 5 } }, [], 0, true).state, "running")
  assert.equal(outcome({ time: { created: 1, busy: 5 } }, [], 0, false).state, "stopped")
  assert.equal(outcome({ time: { created: 1 } }, [], 0, false).state, "running")
  assert.deepEqual(outcome(over("succeeded"), [{ type: "idle" }, reply("fini"), reply("avant"), { type: "user" }], 0), { state: "done", text: "fini" })
  assert.deepEqual(outcome(over("failed"), [{ type: "assistant", error: { message: "panne" }, content: [] }, reply("avant")], 0), { state: "failed", text: "avant", error: "panne" })
  assert.equal(outcome(over("interrupted"), [reply("avant")], 0).state, "stopped")
  assert.equal(plain("## Titre\n\n- **a** `b`\n```ts\nx\n```\n[lien](http://x)"), "Titre a b x lien")
  assert.equal([...taskTitle(`${"é".repeat(100)}\nsuite`)].length, 60)
})
test("both languages have the same texts and placeholders", async () => {
  const read = async (l: string) => JSON.parse(await readFile(new URL(`../gui/locales/${l}.json`, import.meta.url), "utf8")) as Record<string, string>
  const [en, fr] = await Promise.all([read("en"), read("fr")])
  assert.deepEqual(Object.keys(en).sort(), Object.keys(fr).sort())
  const holes = (s: string) => (s.match(/\{\{\w+\}\}/g) ?? []).sort()
  for (const key of Object.keys(en)) assert.deepEqual(holes(en[key]!), holes(fr[key]!), key)
})

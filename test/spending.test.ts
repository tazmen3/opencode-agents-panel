import assert from "node:assert/strict"
import { test } from "node:test"
import { duration, fold, spending, total, workedFrom, workedOnce, type Known, type SpentSession } from "../gui/spending.ts"

const tokens = (input: number) => ({ input, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
function make(id: string, parentID: string | undefined, over: Partial<SpentSession> & { active?: boolean; pending?: number; worked?: number } = {}): [string, Known] {
  const { active = false, pending = 0, worked = 1000, ...rest } = over
  return [id, { active, pending, worked, session: { id, parentID, agent: id, cost: 0.01, tokens: tokens(100), outcome: "succeeded", time: { created: 1, busy: 1, idle: 1001 }, model: { providerID: "p", id: "paid" }, ...rest } }]
}
const priced = (s: SpentSession) => s.model?.id === "paid"
const ids = (rows: { id: string; depth: number }[]) => rows.map((r) => `${r.depth}${r.id}`)

test("the tree goes down every level, in the order agents were called", () => {
  const known = new Map([make("late", "root", { time: { created: 9 } }), make("deep", "mid"), make("root", undefined), make("mid", "root", { time: { created: 5 } }), make("other", undefined), make("fourth", "deep")])
  assert.deepEqual(ids(spending("root", known, 0, priced)), ["0root", "1mid", "2deep", "3fourth", "1late"])
})
test("a missing root gives nothing, and a loop ends", () => {
  assert.deepEqual(spending("x", new Map(), 0, priced), [])
  assert.deepEqual(ids(spending("a", new Map([make("a", "b"), make("b", "a")]), 0, priced)), ["0a", "1b"])
})
test("the total is the sum of the rows, each session once", () => {
  const known = new Map([make("root", undefined, { cost: 0.06, tokens: { input: 1, output: 2, reasoning: 4, cache: { read: 8, write: 16 } } }), make("a", "root", { cost: 0.045 }), make("b", "a", { cost: 0.015 })])
  const sum = total(spending("root", known, 0, priced))
  assert.equal(sum.tokens, 31 + 200)
  assert.ok(Math.abs(sum.cost - 0.12) < 1e-9)
  assert.equal(sum.ms, 3000)
  assert.equal(sum.unpriced, false)
})
test("a model without a price is not free, and says so in the total", () => {
  const known = new Map([make("root", undefined), make("local", "root", { cost: 0, model: { providerID: "p", id: "local" } }), make("unused", "root", { cost: 0, tokens: tokens(0), model: { providerID: "p", id: "local" } })])
  const rows = spending("root", known, 0, priced)
  assert.deepEqual(rows.map((r) => r.unpriced), [false, true, false])
  assert.equal(total(rows).unpriced, true)
})
test("states: at work, waiting for the person or for helpers, cut off by a crash", () => {
  const cut = { time: { created: 1, busy: 2000 }, outcome: undefined }
  const state = (...all: [string, Known][]) => Object.fromEntries(spending("root", new Map(all), 5000, priced).map((r) => [r.id, r.state]))
  assert.deepEqual(state(make("root", undefined), make("a", "root"), make("b", "a", { ...cut, active: true })), { root: "helpers", a: "helpers", b: "running" })
  assert.deepEqual(state(make("root", undefined, { ...cut, active: true, pending: 1 })), { root: "waiting" })
  assert.deepEqual(state(make("root", undefined, cut)), { root: "stopped" })
  assert.deepEqual(state(make("root", undefined, { outcome: "failed" }), make("a", "root", { outcome: "interrupted" })), { root: "failed", a: "stopped" })
  assert.deepEqual(state(make("root", undefined, { outcome: null, time: { created: 1 } })), { root: "idle" })
})
test("time runs only while the agent works", () => {
  const at = (active: boolean) => spending("root", new Map([make("root", undefined, { active, worked: 500, time: { created: 1, busy: 2000 } })]), 5000, priced)[0]!.ms
  assert.equal(at(true), 3500)
  assert.equal(at(false), 500)
})
test("working time leaves out the rests between runs", () => {
  const mark = (type: string, created: number) => ({ type, time: { created } })
  assert.equal(workedFrom([mark("idle", 9000), mark("user", 100), mark("synthetic", 150), mark("idle", 1100), mark("synthetic", 8000), mark("user", 9500)]), 2000)
  assert.equal(workedOnce(make("a", undefined, { time: { created: 0, busy: 10, idle: 510 } })[1].session), 500)
  assert.equal(workedOnce(make("a", undefined, { time: { created: 0 } })[1].session), 0)
  assert.equal(workedOnce(make("a", undefined, { time: { created: 0, busy: 90000, idle: 95000 } })[1].session), undefined)
})
test("many agents: the ones at work stay in view, with the agents above them", () => {
  const known = new Map([make("root", undefined), ...Array.from({ length: 20 }, (_, i) => make(`h${i}`, "root", { time: { created: i, busy: i, idle: i } })), make("deep", "h2", { active: true })])
  assert.deepEqual(ids(fold(spending("root", known, 0, priced), 5)), ["0root", "1h2", "2deep", "1h18", "1h19"])
  assert.equal(fold(spending("root", known, 0, priced), 50).length, 22)
})
test("durations", () => {
  assert.deepEqual([0, 45_900, 185_000, 7_440_000].map(duration), ["0 s", "45 s", "3 min 05 s", "2 h 04 min"])
})

test("an agent at rest whose helpers were stopped was stopped with them, unless it went on afterwards", () => {
  const time = (busy: number, idle: number) => ({ time: { created: 0, busy, idle } })
  const state = (...all: [string, Known][]) => spending("root", new Map(all), 9000, priced).map((r) => r.state)
  const over = (idle: number) => ({ ...time(1, idle), outcome: "interrupted" })
  assert.deepEqual(state(make("root", undefined, { ...time(1, 100), outcome: "succeeded" }), make("a", "root", { ...time(1, 90), outcome: "succeeded" }), make("b", "a", over(500))), ["stopped", "stopped", "stopped"])
  assert.deepEqual(state(make("root", undefined, { ...time(600, 700), outcome: "succeeded" }), make("a", "root", over(500))), ["done", "stopped"])
})

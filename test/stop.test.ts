import assert from "node:assert/strict"
import { test } from "node:test"
import { Stopper } from "../src/stop.ts"

/** A server like OpenCode's: helpers run on their own, and one that stops wakes its caller, which asks its model again. */
function server(parents: Record<string, string | null>, busy: string[]) {
  const parent = new Map(Object.entries(parents))
  const running = new Set(busy)
  const calls: string[] = []
  const stopper: Stopper = new Stopper({
    get: async (id) => {
      if (!parent.has(id)) throw new Error("no such session")
      return { parentID: parent.get(id) }
    },
    children: async (id) => [...parent].filter(([, p]) => p === id).map(([x]) => x),
    interrupt: async (id) => {
      if (!running.delete(id)) return false
      const caller = parent.get(id)
      if (caller) setTimeout(() => void wake(caller), 5)
      return true
    },
  })
  async function wake(id: string) {
    if (running.has(id)) return
    running.add(id)
    await stopper.step(id)
    if (running.delete(id)) calls.push(id)
  }
  const launch = (id: string, by: string) => {
    parent.set(id, by)
    return wake(id)
  }
  return { stopper, running, calls, wake, launch }
}
const settle = (ms = 100) => new Promise((done) => setTimeout(done, ms))
const TREE = { main: null, mid: "main", a: "mid", b: "mid", other: "main" }

test("a leaf stops alone, and its caller goes on", async () => {
  const s = server(TREE, ["a", "b", "other"])
  assert.equal(await s.stopper.stop("a"), 1)
  await settle()
  assert.deepEqual([...s.running].sort(), ["b", "other"])
  assert.deepEqual(s.calls, ["mid"])
})

test("an agent at rest stops with its helpers, without asking its model again", async () => {
  const s = server(TREE, ["a", "b", "other"])
  assert.ok((await s.stopper.stop("mid")) >= 2)
  await settle(400)
  assert.deepEqual([...s.running], ["other"])
  assert.ok(!s.calls.includes("mid"))
  assert.ok(s.calls.includes("main"), "the caller is told and goes on")
})

test("the main agent stops with every level", async () => {
  const s = server(TREE, ["main", "a", "b", "other"])
  await s.stopper.stop("main")
  await settle(400)
  assert.deepEqual([[...s.running], s.calls], [[], []])
})

test("a helper launched during the stop is stopped too", async () => {
  const s = server(TREE, ["mid", "a", "b"])
  const work = s.stopper.stop("mid")
  await settle(20)
  void s.launch("late", "mid")
  await work
  await settle(400)
  assert.deepEqual([...s.running], [])
  assert.ok(!s.calls.includes("late") && !s.calls.includes("mid"))
})

test("clicking twice stops once; one that had finished says so; an unknown one fails", async () => {
  const s = server(TREE, ["a"])
  const first = s.stopper.stop("a")
  assert.equal(s.stopper.stop("a"), first)
  assert.equal(await first, 1)
  assert.equal(await s.stopper.stop("a"), 0)
  await assert.rejects(s.stopper.stop("nope"))
})

test("an agent just stopped answers when the person writes to it", async () => {
  const s = server(TREE, ["a"])
  await s.stopper.stop("a")
  s.stopper.prompted("a")
  await s.wake("a")
  assert.ok(s.calls.includes("a"))
})

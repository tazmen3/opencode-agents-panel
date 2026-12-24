/** What each agent of a conversation spent. The server counts a session's own spending only: its helpers' sessions, which name it as their parent, are never in it. */
export interface Tokens { input: number; output: number; reasoning: number; cache: { read: number; write: number } }
/** A session as `/api/session` gives it. */
export interface SpentSession {
  id: string; parentID?: string | null; agent?: string; title?: string
  model?: { providerID: string; id: string; variant?: string }
  cost: number; tokens: Tokens; outcome?: string | null
  time: { created: number; busy?: number; idle?: number }
}
export interface Known {
  session: SpentSession
  /** Its server is running it now. A session cut off by a crash looks busy forever, and is not. */
  active: boolean
  /** Questions and permissions waiting for the person. */
  pending: number
  /** Milliseconds of its finished runs. */
  worked: number
}
/** `helpers`: at rest until the agents it called are done. */
export type SpentState = "running" | "waiting" | "helpers" | "done" | "stopped" | "failed" | "idle"
export interface Spent { tokens: number; cost: number; unpriced: boolean; ms: number }
export interface SpentRow extends Spent { id: string; depth: number; agent: string; title: string; model?: SpentSession["model"]; detail: Tokens; state: SpentState }

export const LIVE: readonly SpentState[] = ["running", "waiting", "helpers"]
export const countTokens = (x: Tokens) => x.input + x.output + x.reasoning + x.cache.read + x.cache.write

export interface Mark { type: string; time: { created: number } }
/** Working time of the finished runs: from what set each one off to the moment it came to rest. */
export function workedFrom(marks: readonly Mark[]): number {
  let start: number | undefined
  let sum = 0
  for (const mark of [...marks].sort((a, b) => a.time.created - b.time.created)) {
    if (mark.type !== "idle") start ??= mark.time.created
    else if (start !== undefined) {
      sum += mark.time.created - start
      start = undefined
    }
  }
  return sum
}
/** The working time when the session ran once, which is what most helpers do; `undefined` when its messages must tell. */
export function workedOnce({ time }: SpentSession): number | undefined {
  if (time.busy === undefined) return 0
  if (time.busy - time.created > 2000) return undefined
  return time.idle !== undefined && time.idle >= time.busy ? time.idle - time.busy : 0
}

/** The session and all it called, each parent before its helpers, helpers in the order they were called. */
export function spending(root: string, known: ReadonlyMap<string, Known>, now: number, priced: (session: SpentSession) => boolean): SpentRow[] {
  const children = new Map<string, SpentSession[]>()
  for (const { session } of known.values()) if (session.parentID) children.set(session.parentID, [...(children.get(session.parentID) ?? []), session])
  const rows: SpentRow[] = []
  const seen = new Set<string>()
  /** Whether something in this branch still works, and when it was last stopped. */
  const visit = (id: string, depth: number): { busy: boolean; stopped: number } => {
    const it = known.get(id)
    if (!it || seen.has(id)) return { busy: false, stopped: 0 }
    seen.add(id)
    const { session, active, pending } = it
    const tokens = countTokens(session.tokens)
    const row: SpentRow = {
      id, depth, agent: session.agent ?? "", title: session.title ?? "", model: session.model, detail: session.tokens, state: "idle",
      tokens, cost: session.cost, unpriced: tokens > 0 && !priced(session),
      ms: it.worked + (active && session.time.busy !== undefined ? Math.max(0, now - session.time.busy) : 0),
    }
    rows.push(row)
    let busy = false
    let stopped = 0
    for (const child of (children.get(id) ?? []).sort((a, b) => a.time.created - b.time.created)) {
      const below = visit(child.id, depth + 1)
      busy ||= below.busy
      stopped = Math.max(stopped, below.stopped)
    }
    const { busy: began, idle } = session.time
    const cutOff = began !== undefined && (idle === undefined || began > idle)
    row.state = active ? (pending > 0 ? "waiting" : "running") : busy ? "helpers" : cutOff || session.outcome === "interrupted" ? "stopped" : session.outcome === "failed" ? "failed" : session.outcome === "succeeded" ? "done" : "idle"
    // A helper that ends wakes its caller. One stopped since the caller's last run means the caller, at rest, was stopped with it.
    if (row.state === "done" && stopped > (idle ?? Infinity)) row.state = "stopped"
    return { busy: active || busy, stopped: row.state !== "stopped" ? 0 : Math.max(stopped, idle ?? 0) }
  }
  visit(root, 0)
  return rows
}

/** The sum of the rows, and nothing else. */
export function total(rows: readonly SpentRow[]): Spent {
  return rows.reduce<Spent>((sum, r) => ({ tokens: sum.tokens + r.tokens, cost: sum.cost + r.cost, unpriced: sum.unpriced || r.unpriced, ms: sum.ms + r.ms }), { tokens: 0, cost: 0, unpriced: false, ms: 0 })
}

/** At most about `max` rows, in the same order: what is at work first, then the newest. A row never shows without the agents above it. */
export function fold(rows: readonly SpentRow[], max: number): SpentRow[] {
  if (rows.length <= max) return [...rows]
  const above = (at: number): number[] => {
    const line = [at]
    for (let i = at - 1, depth = rows[at]!.depth; i >= 0 && depth > 0; i--) if (rows[i]!.depth < depth) {
      line.push(i)
      depth = rows[i]!.depth
    }
    return line
  }
  const keep = new Set<number>([0])
  const wanted = [...rows.keys()].reverse().sort((a, b) => Number(LIVE.includes(rows[b]!.state)) - Number(LIVE.includes(rows[a]!.state)))
  for (const at of wanted) {
    const line = above(at).filter((i) => !keep.has(i))
    if (keep.size + line.length <= max) for (const i of line) keep.add(i)
  }
  return rows.filter((_, i) => keep.has(i))
}

/** 45 s, 3 min 05 s, 2 h 04 min. */
export function duration(ms: number): string {
  const s = Math.floor(ms / 1000)
  const two = (n: number) => String(n).padStart(2, "0")
  if (s < 60) return `${s} s`
  if (s < 3600) return `${Math.floor(s / 60)} min ${two(s % 60)} s`
  return `${Math.floor(s / 3600)} h ${two(Math.floor((s % 3600) / 60))} min`
}

/** One level of the tree beside a row: whose helpers it links, and where the line goes. */
export interface Guide { caller: string; line: "none" | "through" | "last" | "branch" }
/** The lines beside each of the rows on screen. `calls`: another row on screen was called by this one. */
export function guides(rows: readonly SpentRow[]): { guides: Guide[]; calls: boolean }[] {
  const base = rows[0]?.depth ?? 0
  const line: SpentRow[] = []
  return rows.map((row, at) => {
    const depth = row.depth - base
    line.length = depth
    /** Whether the agent at this level called another one further down. */
    const goesOn = (level: number) => {
      for (const next of rows.slice(at + 1)) {
        if (next.depth - base <= level) return false
        if (next.depth - base === level + 1) return true
      }
      return false
    }
    const beside = line.map((caller, level): Guide => ({ caller: caller.agent, line: level === depth - 1 ? (goesOn(level) ? "branch" : "last") : goesOn(level) ? "through" : "none" }))
    line.push(row)
    return { guides: beside, calls: (rows[at + 1]?.depth ?? 0) > row.depth }
  })
}

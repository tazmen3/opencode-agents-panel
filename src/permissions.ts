/** Plain-language rights on top of OpenCode's ordered rules, where the last match wins. */
export type Effect = "allow" | "ask" | "deny"
export interface Rule { action: string; resource: string; effect: Effect }
export type Right = "read" | "edit" | "shell" | "web" | "subagent"
export interface RightState {
  /** What applies to everything; "mixed" when the actions behind one right disagree. */
  effect: Effect | "mixed"
  /** Narrower rules that still apply on top, as written in the file. */
  exceptions: Rule[]
  /** Subagents are not allowed, yet the agent can still hand work to another session. */
  open?: boolean
}

export const RIGHTS: Record<Right, readonly string[]> = {
  read: ["read", "glob", "grep"],
  edit: ["edit"],
  shell: ["shell"],
  web: ["webfetch", "websearch"],
  subagent: ["subagent"],
}
/**
 * Tools that put another agent to work without asking for the "subagent" permission. OpenCode only
 * hides them when they are denied and never asks, so anything but "allowed" has to deny them.
 */
export const DETOURS: readonly string[] = ["opencode_session_create", "opencode_session_prompt", "automation_create", "automation_update"]
export const RIGHT_IDS = Object.keys(RIGHTS) as Right[]
export const EFFECTS: readonly Effect[] = ["allow", "ask", "deny"]

/** What OpenCode's base policy does for secrets; a later "read everything" rule would cancel it. */
export const ENV_RULES: readonly Rule[] = [
  { action: "read", resource: "*.env", effect: "ask" },
  { action: "read", resource: "*.env.*", effect: "ask" },
  { action: "read", resource: "*.env.example", effect: "allow" },
]

export const isRule = (value: unknown): value is Rule => {
  const r = value as Rule | null
  return typeof r === "object" && r !== null && typeof r.action === "string" && typeof r.resource === "string" && EFFECTS.includes(r.effect)
}
const matches = (pattern: string, value: string) =>
  new RegExp(`^${pattern.replace(/[.+^${}()|[\]\\]/g, "\\$&").replace(/\*/g, ".*").replace(/\?/g, ".")}$`, "s").test(value)
export const isBroad = (rule: Rule) => /^\*+$/.test(rule.resource)
export const covers = (rule: Rule, action: string) => matches(rule.action, action)
export const sameRule = (a: Rule, b: Rule) => a.action === b.action && a.resource === b.resource && a.effect === b.effect

/** The effect on a resource no narrower rule names. OpenCode asks when nothing matches. */
export function broadEffect(rules: readonly Rule[], action: string): Effect {
  for (let i = rules.length - 1; i >= 0; i--) if (isBroad(rules[i]!) && covers(rules[i]!, action)) return rules[i]!.effect
  return "ask"
}

/** `before` and `after` surround the agent's own rules: defaults and global rules, then what OpenCode adds last. */
export function rightState(right: Right, own: readonly Rule[], before: readonly Rule[] = [], after: readonly Rule[] = []): RightState {
  const all = [...before, ...own, ...after]
  const effects = new Set(RIGHTS[right].map((action) => broadEffect(all, action)))
  const effect = effects.size === 1 ? [...effects][0]! : "mixed"
  const exceptions = own.filter((rule, i) => {
    if (isBroad(rule)) return false
    if (right === "read" && ENV_RULES.some((r) => sameRule(r, rule))) return false
    // A later rule for everything cancels a narrower one.
    return RIGHTS[right].some((action) => covers(rule, action) && !own.slice(i + 1).some((later) => isBroad(later) && covers(later, action)))
  })
  const open = right === "subagent" && effect !== "allow" && DETOURS.some((action) => broadEffect(all, action) !== "deny")
  return { effect, exceptions, ...(open ? { open } : {}) }
}

/** One entry of the agent's list. Entries this plugin does not understand keep their place with no `rule`. */
export interface Entry<T> { rule?: Rule; source?: T; touched?: boolean }

/** Changes one right and leaves every other rule, and every narrower exception, where it was. */
export function setRight<T>(entries: readonly Entry<T>[], right: Right, effect: Effect, before: readonly Rule[] = [], after: readonly Rule[] = []): Entry<T>[] {
  let list = [...entries]
  const rulesOf = (l: Entry<T>[]) => l.flatMap((e) => (e.rule ? [e.rule] : []))
  const wanted = RIGHTS[right].map((action): [string, Effect] => [action, effect])
  if (right === "subagent") wanted.push(...DETOURS.map((action): [string, Effect] => [action, effect === "allow" ? "allow" : "deny"]))
  for (const [action, effect] of wanted) {
    if (broadEffect([...before, ...rulesOf(list), ...after], action) === effect) continue
    const exact = (e: Entry<T>) => e.rule !== undefined && e.rule.action === action && isBroad(e.rule)
    const without = list.filter((e) => !exact(e))
    if (broadEffect([...before, ...rulesOf(without), ...after], action) === effect) {
      list = without
      continue
    }
    const reuse = list.findLast(exact)
    let at = without.findLastIndex((e) => e.rule && isBroad(e.rule) && covers(e.rule, action)) + 1
    if (at === 0) {
      const narrow = without.findIndex((e) => e.rule && covers(e.rule, action))
      at = narrow < 0 ? without.length : narrow
      // Stay where the rule was when that changes nothing.
      const old = reuse ? list.indexOf(reuse) : -1
      if (old >= 0) at = Math.min(at, old)
    }
    const added: Entry<T>[] = [{ ...reuse, rule: { action, resource: "*", effect }, touched: true }]
    if (action === "read" && effect === "allow")
      for (const rule of ENV_RULES) if (!without.slice(at).some((e) => e.rule && e.rule.action === "read" && e.rule.resource === rule.resource)) added.push({ rule: { ...rule }, touched: true })
    list = [...without.slice(0, at), ...added, ...without.slice(at)]
  }
  return list
}

/**
 * Finds the agent's own rules inside the full list OpenCode reports, to know what surrounds them.
 * `base` is what an agent without rules gets.
 */
export function surroundings(full: readonly Rule[] | undefined, own: readonly Rule[], base: readonly Rule[]): { before: Rule[]; after: Rule[] } {
  // OpenCode ends the list with its own rules for its browser tool.
  const tail = (rules: readonly Rule[]) => {
    let n = rules.length
    while (n > 0 && (rules[n - 1]!.action === "browser" || (rules[n - 1]!.action === "skill" && rules[n - 1]!.resource === "browser"))) n--
    return n
  }
  if (full && own.length > 0)
    for (let i = full.length - own.length; i >= 0; i--) if (own.every((r, j) => sameRule(r, full[i + j]!))) return { before: full.slice(0, i), after: full.slice(i + own.length) }
  const source = full && own.length === 0 ? full : base
  const n = tail(source)
  return { before: source.slice(0, n), after: source.slice(n) }
}

/** The rules an agent has beyond the ones every agent gets, to copy a built-in agent. */
export function ownRules(full: readonly Rule[], base: readonly Rule[]): Rule[] {
  let start = 0
  while (start < full.length && start < base.length && sameRule(full[start]!, base[start]!)) start++
  let end = 0
  while (end < full.length - start && end < base.length - start && sameRule(full[full.length - 1 - end]!, base[base.length - 1 - end]!)) end++
  return full.slice(start, full.length - end)
}

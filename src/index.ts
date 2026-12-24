import { Plugin } from "@opencode/plugin"
import { Rpc } from "@opencode/plugin/rpc"
import { RIGHT_IDS, rightState, surroundings, type Right, type RightState, type Rule } from "./permissions.ts"
import { BUILT_IN, configured, folderFor, globalDir, Refused, remove, save, scan, type AgentFile, type Live, type Place, type Save, type Scope } from "./store.ts"
import { Stopper } from "./stop.ts"

const object = { type: "object", additionalProperties: true } as const
const rejected = { rejected: { type: "object", properties: { reason: { type: "string" } }, additionalProperties: true } } as const
const text = { type: "string" } as const
export const AgentsPanel = Rpc.define({
  id: "agents-panel",
  methods: {
    list: { input: { type: "object", properties: {}, additionalProperties: false }, output: object },
    save: {
      input: {
        type: "object",
        properties: { path: text, hash: text, id: text, scope: { type: "string", enum: ["global", "project"] }, copyOf: text, fields: object },
        required: ["id", "scope", "fields"],
        additionalProperties: false,
      },
      output: object,
      errors: rejected,
    },
    remove: { input: { type: "object", properties: { path: text, hash: text }, required: ["path", "hash"], additionalProperties: false }, output: object, errors: rejected },
    stop: { input: { type: "object", properties: { sessionID: text }, required: ["sessionID"], additionalProperties: false }, output: object, errors: rejected },
  },
  events: {},
})

export type Origin = "built-in" | "file" | "config" | "plugin"
export interface AgentView {
  id: string
  origin: Origin
  scope?: Scope
  description?: string
  mode: "primary" | "subagent" | "all"
  /** `provider/model#variant`. */
  model?: string
  color?: string
  /** The chosen icon's name; the panel knows which ones there are. */
  icon?: string
  prompt: string
  rights: Record<Right, RightState>
  /** The file the form changes: the one that wins. */
  file?: { path: string; hash: string; legacy: boolean }
  /** Other places that also define it. */
  also: string[]
}
export interface Listing {
  agents: AgentView[]
  broken: { path: string; id: string; error: string }[]
  folders: Record<Scope, string>
  /** What a new agent may do before any rule of its own. */
  rights: Record<Right, RightState>
}

const rightsOf = (own: readonly Rule[], before: readonly Rule[], after: readonly Rule[]) =>
  Object.fromEntries(RIGHT_IDS.map((r) => [r, rightState(r, own, before, after)])) as Record<Right, RightState>

export function describe(live: readonly (Live & { hidden?: boolean })[], files: readonly AgentFile[], config: Record<string, string[]>, place: Place): Listing {
  const base = live.find((a) => a.id === "compaction")?.permissions ?? []
  const agents = live.filter((a) => !a.hidden).map((a): AgentView => {
    const mine = files.filter((f) => f.id === a.id && f.parsed)
    const file = mine.at(-1)
    const inConfig = Object.hasOwn(config, a.id) ? config[a.id]! : []
    const own = file?.parsed?.rules ?? []
    const { before, after } = surroundings(a.permissions, own, base)
    return {
      id: a.id,
      origin: file ? "file" : BUILT_IN.includes(a.id) ? "built-in" : inConfig.length > 0 ? "config" : "plugin",
      ...(file ? { scope: file.scope, file: { path: file.path, hash: file.hash, legacy: file.parsed!.legacy } } : {}),
      ...(a.description ? { description: a.description } : {}),
      mode: a.mode,
      ...(a.model ? { model: `${a.model.providerID}/${a.model.id}${a.model.variant ? `#${a.model.variant}` : ""}` } : {}),
      ...(a.color ? { color: a.color } : {}),
      ...(file?.parsed?.icon ? { icon: file.parsed.icon } : {}),
      prompt: file?.parsed?.prompt ?? a.system ?? "",
      rights: rightsOf(own, before, after),
      also: [...mine.slice(0, -1).map((f) => f.path), ...inConfig],
    }
  })
  const shown = new Set(live.map((a) => a.id))
  return {
    agents,
    broken: files.filter((f) => f.error !== undefined || !shown.has(f.id)).map((f) => ({ path: f.path, id: f.id, error: f.error ?? "" })),
    folders: { global: folderFor(place, "global"), project: folderFor(place, "project") },
    rights: rightsOf([], ...split(base)),
  }
}
const split = (base: readonly Rule[]): [Rule[], Rule[]] => {
  const { before, after } = surroundings(undefined, [], base)
  return [before, after]
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms))

export default Plugin.define({
  id: "agents-panel",
  async setup(ctx) {
    const place: Place = { global: globalDir(), directory: ctx.location.directory, project: ctx.location.project?.directory }
    // The client answers either bare or as { data }.
    const live = async () => {
      const value = (await ctx.agent.list()) as unknown
      return (Array.isArray(value) ? value : ((value as { data?: unknown }).data ?? [])) as (Live & { hidden?: boolean })[]
    }
    const refuse = (error: unknown) => (error instanceof Refused ? error.code : "failed")
    /** OpenCode watches the files; waits until it has read them again. */
    const settled = async (ready: (agents: Live[]) => boolean) => {
      for (let i = 0; i < 24; i++) {
        if (ready(await live())) return true
        await wait(125)
      }
      return false
    }
    const stopper = new Stopper({
      get: (sessionID) => ctx.session.get({ sessionID }),
      children: async (parentID) => {
        const ids: string[] = []
        for (let cursor: string | undefined, i = 0; i < 20; i++) {
          const page = await ctx.session.list({ parentID, limit: 100, ...(cursor ? { cursor } : {}) })
          ids.push(...page.data.map((x) => x.id))
          cursor = page.cursor?.next ?? undefined
          if (page.data.length < 100 || !cursor) break
        }
        return ids
      },
      interrupt: async (sessionID) => (await ctx.session.interrupt({ sessionID })).interrupted,
    })
    await ctx.session.hook("experimental.step", (step) => stopper.step(step.sessionID))
    await ctx.session.hook("prompt", (prompt) => stopper.prompted(prompt.sessionID))
    await ctx.rpc.register(AgentsPanel, {
      list: async () => {
        const [agents, files, config] = await Promise.all([live(), scan(place), configured(place)])
        return { ...describe(agents, files, config, place) }
      },
      save: async (raw, context) => {
        try {
          const input = raw as unknown as Save
          const before = await live()
          const done = await save(place, before, input)
          const prompt = input.fields.prompt?.trim()
          const applied = await settled((agents) => {
            const agent = agents.find((a) => a.id === done.id)
            if (!agent) return false
            if (prompt !== undefined && (agent.system ?? "").trim() !== prompt) return false
            if (input.fields.mode && agent.mode !== input.fields.mode) return false
            if (input.fields.description !== undefined && (agent.description ?? null) !== input.fields.description) return false
            return RIGHT_IDS.every((r) => input.fields.rights?.[r] === undefined || rightEffect(agent.permissions, r) === input.fields.rights[r])
          })
          return { ...done, applied }
        } catch (error) {
          return context.error("rejected", error instanceof Error ? error.message : String(error), { reason: refuse(error) })
        }
      },
      remove: async (raw, context) => {
        try {
          const { path, hash } = raw as { path: string; hash: string }
          const id = (await scan(place)).find((f) => f.path === path)?.id
          const before = JSON.stringify((await live()).find((a) => a.id === id))
          const done = await remove(place, path, hash)
          await settled((agents) => JSON.stringify(agents.find((a) => a.id === id)) !== before)
          return { ...done }
        } catch (error) {
          return context.error("rejected", error instanceof Error ? error.message : String(error), { reason: refuse(error) })
        }
      },
      stop: async (raw, context) => {
        try {
          return { stopped: await stopper.stop((raw as { sessionID: string }).sessionID) }
        } catch (error) {
          return context.error("rejected", error instanceof Error ? error.message : String(error), { reason: "failed" })
        }
      },
    })
  },
})

const rightEffect = (rules: readonly Rule[], right: Right) => rightState(right, [], rules).effect

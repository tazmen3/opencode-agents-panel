import plugin from "@opencode/plugin"
import ui from "@opencode/ui"
import { DEFAULT_ICON, ICONS, lookOf, shown, type AgentIcon, type Look } from "./look"
import { NAME, slug } from "./names"
import { presence, serverName } from "./server"
import { duration, fold, guides, LIVE, spending, total, workedFrom, workedOnce, type Guide, type Known, type Mark, type Spent, type SpentRow, type SpentSession, type SpentState } from "./spending"
import { outcome, plain, taskTitle, type Outcome, type StoredMessage, type StoredSession } from "./tasks"

type Effect = "allow" | "ask" | "deny"
type Right = "read" | "edit" | "shell" | "web" | "subagent"
type Mode = "primary" | "subagent" | "all"
type Scope = "global" | "project"
interface RightState { effect: Effect | "mixed"; exceptions: { action: string; resource: string; effect: Effect }[]; open?: boolean }
interface Agent {
  id: string; origin: "built-in" | "file" | "config" | "plugin"; scope?: Scope; description?: string; mode: Mode; model?: string; color?: string; icon?: string; prompt: string
  rights: Record<Right, RightState>; file?: { path: string; hash: string; legacy: boolean }; also: string[]
}
interface Listing { agents: Agent[]; broken: { path: string; id: string; error: string }[]; folders: Record<Scope, string>; rights: Record<Right, RightState> }
interface Model { providerID: string; id: string; name: string; enabled?: boolean; status?: string; variants?: { id: string }[]; cost?: unknown[] }
/** Where the panel is shown: a session, or a draft that has none yet. */
interface Place { server?: string; directory: string }
interface Entry { data?: Listing; models: Model[]; providers: Record<string, string>; prices?: Map<string, boolean>; error?: string; loading: boolean }
interface Task { id: string; server?: string; directory: string; agent: string; title: string; created: number }
interface Form {
  /** The agent being changed; none while creating. */
  editing?: Agent
  copyOf?: string
  place: Place
  scope: Scope
  mode: Mode
  model: string
  color: string
  icon: AgentIcon
  rights: Record<Right, Effect | "mixed">
  /** What it held when it opened. */
  start: string
  startRights: Record<Right, Effect | "mixed">
  exceptions: Record<Right, RightState["exceptions"]>
  problem?: string
  saving: boolean
}
type Screen = { at: "list" } | { at: "form"; form: Form } | { at: "task"; agent: string; place: Place; sending: boolean; problem?: string }

const PANEL = "agents"
const RIGHTS: Right[] = ["read", "edit", "shell", "web", "subagent"]
const EFFECTS: Effect[] = ["allow", "ask", "deny"]
const COLORS = ["#e5534b", "#f0883e", "#d4a72c", "#3fb950", "#2dbdb6", "#4493f8", "#a371f7", "#db61a2"]
const FONT = { size: 13, lineHeight: 18 } as const
const TEMPLATES: Record<string, { mode: Mode; color: string; icon: AgentIcon; rights: Partial<Record<Right, Effect>> }> = {
  // Without commands or helpers, nothing gets around "no changes".
  reviewer: { mode: "all", color: "#4493f8", icon: "eye", rights: { edit: "deny", shell: "deny", subagent: "deny" } },
  writer: { mode: "all", color: "#d4a72c", icon: "pencil-line", rights: { shell: "deny", subagent: "deny" } },
  tester: { mode: "all", color: "#3fb950", icon: "flask", rights: { shell: "ask", subagent: "deny" } },
}
const BUILT_IN = ["build", "plan", "general", "explore"]
const MAX_TASKS = 20
/** Shown until asked for more, so that the agents stay in view. */
const FEW_TASKS = 3
const FEW_ROWS = 6
const FEW_TASK_ROWS = 4

export default plugin.defineWindow((ctx) => {
  const Server = ctx.GetService("Server")
  const Servers = ctx.GetService("Servers")
  const Sessions = ctx.GetService("Sessions")
  const Composer = ctx.GetService("Composer")
  const Models = ctx.GetService("Models")
  const Layout = ctx.GetService("Layout")
  const Dialog = ctx.GetService("Dialog")
  const Toast = ctx.GetService("Toast")
  const Menu = ctx.GetService("Menu")
  const Tabs = ctx.GetService("Tabs")
  const App = ctx.GetService("App")
  const I18n = ctx.GetService("I18n")
  const Theme = ctx.GetService("Theme")
  const changed = ctx.CreateSignal()
  const tasks = ctx.GetService("Store").Value<Task[]>("tasks", [])
  const t = (key: string, vars?: Record<string, string | number>) => I18n.T(key, vars)

  const nameField = ctx.CreateEditor()
  const descriptionField = ctx.CreateEditor()
  const promptField = ctx.CreateEditor()
  const taskField = ctx.CreateEditor()
  for (const editor of [nameField, descriptionField, promptField, taskField]) editor.Changed.Connect(() => changed.Fire())

  const entries = new Map<string, Entry>()
  const outcomes = new Map<string, Outcome>()
  /** Tasks being read; `true` once something new came in meanwhile. */
  const reading = new Map<string, boolean>()
  /** Sessions whose spending is shown, by id. */
  const known = new Map<string, Known>()
  /** The conversation a session belongs to: itself, or the one that called it. */
  const roots = new Map<string, string>()
  const growing = new Map<string, Promise<void>>()
  const unread = new Set<string>()
  /** Lists of agents shown whole. */
  const unfolded = new Set<string>()
  let ticking = false
  /** Tasks seen at work in this window: only those are announced when they end. */
  const running = new Set<string>()
  /** Agents being stopped, with all those they called. */
  const stopping = new Set<string>()
  let allTasks = false
  let screen: Screen = { at: "list" }
  /** Shown beside a draft, where the app has no side panel. */
  let aside = false

  const go = (next: Screen) => {
    screen = next
    changed.Fire()
  }
  /** Events of every server. A panel that comes from a remote server may only follow that one, and only ever shows it. */
  const events = (prefix: string) => {
    try {
      return Server.OnEvent(prefix, { allServers: true })
    } catch {
      return Server.OnEvent(prefix)
    }
  }
  const keyOf = (p: Place) => `${p.server ?? ""}\n${p.directory}`
  const target = (p: Place, timeout = 15) => ({ ...(p.server ? { server: p.server } : {}), directory: p.directory, timeout })

  // Reading -----------------------------------------------------------------------------------------

  /** An error that names the place's server when it has a name. */
  function blame(key: "error.absent" | "error.down", place: Place): string {
    const id = place.server ?? Servers.Current()
    const name = serverName(Servers.List().find((s) => s.key === id)?.name)
    return name ? t(key, { server: name }) : t(`${key}.unnamed`)
  }
  /** The agents, or why they cannot be read. */
  async function read(place: Place): Promise<Listing | string> {
    for (let tries = 0; ; tries++) {
      const list = await Server.RpcAsync("agents-panel", "list", {}, target(place))
      const data = (list.json?.output ?? list.json) as Listing | undefined
      if (list.ok && Array.isArray(data?.agents)) return data
      // Restarting OpenCode only brings back the server it runs itself.
      if (list.status === 0 && (place.server ?? Servers.Current() ?? "local") !== "local") return blame("error.down", place)
      if (list.json?.type !== "rpc.unavailable") return t("error.load")
      // The plugin is not there, or not yet: a server answers this too while it starts.
      const plugins = await Server.RequestAsync("GET", "/api/plugin", null, target(place))
      const found = presence(plugins.json)
      if (found === "absent") return blame("error.absent", place)
      if (found === "unknown" || tries >= (found === "loading" ? 40 : 2)) return t("error.load")
      await new Promise<void>((done) => setTimeout(done, 250))
    }
  }

  async function load(place: Place, force = false) {
    const key = keyOf(place)
    const known = entries.get(key)
    if (known?.loading || (known && !force)) return
    const entry: Entry = { data: known?.data, models: known?.models ?? [], providers: known?.providers ?? {}, prices: known?.prices, loading: true }
    entries.set(key, entry)
    changed.Fire()
    const [list, models] = await Promise.all([
      read(place),
      Server.RequestAsync("GET", "/api/model", null, target(place)),
    ])
    if (typeof list === "string") entry.error = list
    else entry.data = list
    if (models.ok && Array.isArray(models.json?.data)) {
      const all = models.json.data as Model[]
      entry.models = all.filter((m) => m.enabled !== false)
      // A free model has prices of zero; one OpenCode knows no price for has none.
      entry.prices = new Map(all.map((m) => [`${m.providerID}/${m.id}`, (m.cost?.length ?? 0) > 0]))
    }
    for (const m of Models.List()) if (m.providerName) entry.providers[m.providerId] = m.providerName
    entry.loading = false
    changed.Fire()
  }
  /** OpenCode says when it has read its agents again. */
  events("agent.updated").Connect((event) => {
    for (const [key, entry] of entries) if (!event.directory || key.endsWith(`\n${event.directory}`)) {
      const [server, directory] = key.split("\n") as [string, string]
      if (!entry.loading) void load({ server: server || undefined, directory }, true)
    }
  })
  I18n.Changed.Connect(() => changed.Fire())
  Theme.Changed.Connect(() => changed.Fire())

  const agentsOf = (place: Place) => entries.get(keyOf(place))?.data?.agents ?? []
  const findAgent = (place: Place, id: string) => agentsOf(place).find((a) => a.id === id)
  const cut = (model: string): [string, string] => {
    const at = model.lastIndexOf("#")
    return at < 0 ? [model, ""] : [model.slice(0, at), model.slice(at + 1)]
  }
  const refOf = (model: string) => {
    const [name, variant] = cut(model)
    const slash = name.indexOf("/")
    return { providerID: name.slice(0, slash), id: name.slice(slash + 1), variant }
  }
  function modelName(place: Place, model: string | undefined): string {
    if (!model) return t("model.inherit")
    const ref = refOf(model)
    const found = entries.get(keyOf(place))?.models.find((m) => m.providerID === ref.providerID && m.id === ref.id)
    const name = found?.name ?? Models.Get(ref.providerID, ref.id).modelName ?? ref.id
    return ref.variant ? `${name} · ${ref.variant}` : name
  }

  // Doing -------------------------------------------------------------------------------------------

  const fail = (title: string, detail?: string) => Toast.Show({ title, description: detail, variant: "error" })
  const reason = (res: { json?: any; error?: string; text: string }): string => {
    const code = res.json?.data?.reason ?? res.json?.reason
    if (typeof code === "string" && code !== "failed") return t(`refused.${code}`)
    return res.json?.message ?? res.json?.error?.message ?? res.error ?? t("error.unknown")
  }

  function use(place: Place, agent: Agent) {
    if (agent.mode === "subagent") return openTask(place, agent.id)
    if (!Composer.Active() || !Composer.SetAgent(agent.id)) return fail(t("use.failed", { name: agent.id }))
    // OpenCode keeps the conversation's model when the agent changes, so apply the agent's own.
    if (agent.model) {
      const ref = refOf(agent.model)
      Composer.SetModel(ref.providerID, ref.id, ref.variant || undefined)
    }
    Composer.Focus()
    changed.Fire()
  }

  function openTask(place: Place, id: string) {
    taskField.SetText("")
    go({ at: "task", agent: id, place, sending: false })
    taskField.Focus()
  }

  async function send() {
    if (screen.at !== "task" || screen.sending) return
    const now = screen
    const text = taskField.Text().trim()
    if (!text) return
    const problem = (value: string) => {
      now.sending = false
      now.problem = value
      changed.Fire()
    }
    now.sending = true
    now.problem = undefined
    changed.Fire()
    const agent = findAgent(now.place, now.agent)
    if (!agent) return problem(t("refused.missing"))
    // Without a model of its own, the agent takes the one picked in the conversation.
    const picked = Composer.Model()
    const own = agent.model ? refOf(agent.model) : undefined
    const model = own ?? (picked ? { providerID: picked.providerId, id: picked.modelId, variant: picked.variant ?? "" } : undefined)
    const title = taskTitle(text)
    const made = await Server.RequestAsync("POST", "/api/session", {
      agent: agent.id, title, location: { directory: now.place.directory },
      ...(model ? { model: { providerID: model.providerID, id: model.id, ...(model.variant ? { variant: model.variant } : {}) } } : {}),
    }, target(now.place))
    const session = made.json?.data as { id?: string; agent?: string } | undefined
    if (!made.ok || !session?.id) return problem(reason(made))
    const sent = session.agent === agent.id ? await Server.RequestAsync("POST", `/api/session/${session.id}/prompt`, { text }, target(now.place)) : undefined
    if (!sent?.ok) {
      await Server.RequestAsync("DELETE", `/api/session/${session.id}`, null, target(now.place))
      return problem(sent ? reason(sent) : t("error.unknown"))
    }
    tasks.Set([{ id: session.id, server: now.place.server, directory: now.place.directory, agent: agent.id, title, created: Date.now() }, ...tasks.Get()].slice(0, MAX_TASKS))
    running.add(session.id)
    follow()
    taskField.SetText("")
    if (screen === now) go({ at: "list" })
  }

  const openTaskSession = (task: Task) => Tabs.Open({ ...(task.server ? { server: task.server } : {}), sessionId: task.id })

  /** Stops an agent and all those it called. OpenCode would only stop the one: the plugin's server part does the rest. */
  async function stop(place: Place, id: string, name: string) {
    if (stopping.has(id)) return
    stopping.add(id)
    changed.Fire()
    // Long enough for a double click to end on the button, not on what replaces it.
    const [res] = await Promise.all([Server.RpcAsync("agents-panel", "stop", { sessionID: id }, target(place, 20)), new Promise<void>((done) => setTimeout(done, 700))])
    const stopped = (res.json?.output ?? res.json)?.stopped as unknown
    await growing.get(id)
    await grow(place.server, id)
    const handed = tasks.Get().find((x) => x.id === id)
    if (handed) {
      // The person knows: they stopped it.
      if (res.ok) running.delete(id)
      await readOutcome(handed)
    }
    stopping.delete(id)
    changed.Fire()
    if (!res.ok || typeof stopped !== "number") fail(t("stop.failed", { name }), res.status !== 0 ? t("stop.failed.help") : reason(res))
    else if (stopped === 0) Toast.Show({ title: t("stop.late", { name }) })
  }

  // Spending ----------------------------------------------------------------------------------------

  // `Sessions` does not follow a session that no tab shows, so all of this is read from the server when its events tell.
  const ask = (server: string | undefined, path: string) => Server.RequestAsync("GET", `/api/session${path}`, null, { ...(server ? { server } : {}), timeout: 15 })
  async function activeOn(server: string | undefined): Promise<Set<string> | undefined> {
    const res = await ask(server, "/active")
    return res.ok && res.json?.data ? new Set(Object.keys(res.json.data)) : undefined
  }
  async function pendingOf(server: string | undefined, ids: string[]): Promise<number> {
    const all = await Promise.all(ids.flatMap((id) => [ask(server, `/${id}/permission`), ask(server, `/${id}/form`)]))
    return all.reduce((n, res) => n + (res.ok && Array.isArray(res.json?.data) ? res.json.data.length : 0), 0)
  }
  /** Every page of a list, up to a bound no conversation should reach. */
  async function pages<T>(server: string | undefined, path: string): Promise<T[]> {
    const out: T[] = []
    let next = ""
    for (let i = 0; i < 20; i++) {
      const res = await ask(server, `${path}${path.includes("?") ? "&" : "?"}limit=100${next ? `&cursor=${Server.EncodeUri(next)}` : ""}`)
      const data = res.json?.data
      if (!res.ok || !Array.isArray(data)) throw new Error("unread")
      out.push(...data)
      next = res.json?.cursor?.next ?? ""
      if (data.length < 100 || !next) break
    }
    return out
  }

  async function learn(server: string | undefined, session: SpentSession, active: Set<string> | undefined) {
    const { busy, idle } = session.time
    const working = busy !== undefined && (idle === undefined || busy > idle) && (active?.has(session.id) ?? true)
    const before = known.get(session.id)
    const pending = working ? await pendingOf(server, [session.id]) : 0
    let worked = workedOnce(session) ?? (before && before.session.time.idle === idle ? before.worked : undefined)
    if (worked === undefined) {
      const marks = await Promise.all(["idle", "user", "synthetic"].map((type) => pages<Mark>(server, `/${session.id}/message?type=${type}`))).catch(() => [])
      worked = workedFrom(marks.flat())
    }
    known.set(session.id, { session, active: working, pending, worked })
  }

  /** Reads the conversation `id` belongs to: up to the one a person started, then down to every agent called. */
  function grow(server: string | undefined, id: string): Promise<void> {
    const now = growing.get(id)
    if (now) return now
    const work = async () => {
      const active = await activeOn(server)
      const read = async (one: string) => (await ask(server, `/${one}`)).json?.data as SpentSession | undefined
      let top = await read(id)
      if (!top) throw new Error("unread")
      for (let i = 0; top.parentID && i < 50; i++) {
        const parent = await read(top.parentID)
        if (!parent) break
        top = parent
      }
      const seen = new Set([top.id])
      let level = [top]
      while (level.length) {
        const below: SpentSession[] = []
        for (let i = 0; i < level.length; i += 8) {
          const found = await Promise.all(level.slice(i, i + 8).map(async (session) => {
            await learn(server, session, active)
            return pages<SpentSession>(server, `?parentID=${session.id}`)
          }))
          for (const child of found.flat()) if (!seen.has(child.id)) {
            seen.add(child.id)
            below.push(child)
          }
        }
        level = below
      }
      roots.set(id, top.id)
      unread.delete(id)
    }
    const done = work().catch(() => void unread.add(id)).then(() => {
      growing.delete(id)
      changed.Fire()
    })
    growing.set(id, done)
    return done
  }
  const ensure = (server: string | undefined, id: string) => {
    if (!roots.has(id) && !unread.has(id)) void grow(server, id)
  }

  const rereading = new Map<string, boolean>()
  async function reread(server: string | undefined, id: string) {
    if (rereading.has(id)) return void rereading.set(id, true)
    rereading.set(id, false)
    const active = await activeOn(server)
    const res = await ask(server, `/${id}`)
    if (res.ok && res.json?.data) await learn(server, res.json.data as SpentSession, active)
    const again = rereading.get(id)
    rereading.delete(id)
    changed.Fire()
    if (again) await reread(server, id)
  }
  /** The handed over task a session works for, itself or through the agents that called it. */
  function taskOf(id: string | undefined | null): Task | undefined {
    for (let i = 0; id && i < 50; i++) {
      const found = tasks.Get().find((x) => x.id === id)
      if (found) return found
      id = known.get(id)?.session.parentID
    }
    return undefined
  }
  for (const prefix of ["session.created", "session.usage.updated", "session.execution.", "session.agent.selected", "session.model.selected", "session.renamed", "session.deleted", "permission.", "form."])
    events(prefix).Connect(async (event) => {
      const data = event.data as { sessionID?: string; parentID?: string; cost?: number; tokens?: SpentSession["tokens"] } | undefined
      const id = data?.sessionID
      if (!id) return
      const here = known.get(id)
      if (prefix === "session.usage.updated") {
        if (!here || data.cost === undefined || !data.tokens) return
        known.set(id, { ...here, session: { ...here.session, cost: data.cost, tokens: data.tokens } })
        return changed.Fire()
      }
      const mine = taskOf(id) ?? taskOf(data.parentID)
      if (prefix === "session.deleted") {
        known.delete(id)
        changed.Fire()
      } else if (here || (data.parentID && known.has(data.parentID))) await reread(event.serverId, id)
      if (mine && !["session.created", "session.agent.selected", "session.model.selected", "session.renamed"].includes(prefix)) void readOutcome(mine)
    })
  // What happened while nothing was heard is only known by reading again.
  const forget = () => {
    roots.clear()
    unread.clear()
    changed.Fire()
  }
  Server.Connected.Connect((up) => {
    if (!up) return
    forget()
    follow()
  })
  Sessions.RoutedChanged.Connect((session) => {
    if (!session) return
    roots.delete(session.id)
    unread.delete(session.id)
  })

  const rowsOf = (place: Place, root: string): SpentRow[] => {
    const prices = entries.get(keyOf(place))?.prices
    return spending(root, known, Date.now(), ({ model, cost }) => !prices || !model || (prices.get(`${model.providerID}/${model.id}`) ?? cost > 0))
  }

  // Tasks -------------------------------------------------------------------------------------------

  // `task` names a handed over task below.
  const pause = (seconds: number) => task.wait(seconds)
  async function readOutcome(task: Task) {
    if (reading.has(task.id)) return void reading.set(task.id, true)
    reading.set(task.id, false)
    const active = await activeOn(task.server)
    const asking = [task.id, ...rowsOf(task, task.id).filter((r) => r.depth > 0 && LIVE.includes(r.state)).map((r) => r.id)]
    const [session, messages, pending] = await Promise.all([ask(task.server, `/${task.id}`), ask(task.server, `/${task.id}/message?limit=20&order=desc`), pendingOf(task.server, asking)])
    const before = outcomes.get(task.id)
    if (session.ok && messages.ok && Array.isArray(messages.json?.data)) {
      const now = outcome(session.json.data as StoredSession, messages.json.data as StoredMessage[], pending, active?.has(task.id))
      // Its helpers may be the ones with a question.
      outcomes.set(task.id, now.state === "done" && pending > 0 ? { ...now, state: "waiting" } : now)
    } else if (session.status === 404) outcomes.set(task.id, { state: "failed", text: before?.text ?? "", error: t("task.gone") })
    const again = reading.get(task.id)
    reading.delete(task.id)
    changed.Fire()
    if (again) return void readOutcome(task)
    const now = outcomes.get(task.id)
    if (!now || now.cutOff) return
    if (now.state === "running" || now.state === "waiting") {
      running.add(task.id)
      return ensure(task.server, task.id)
    }
    if (!running.has(task.id)) return
    if (now.state === "done") {
      // An agent rests while its helpers work, then goes on with what they found: only the last rest is the end.
      await pause(1.5)
      await grow(task.server, task.id)
      if (outcomes.get(task.id) !== now || LIVE.includes(rowsOf(task, task.id)[0]?.state ?? "done")) return
    }
    if (stopping.has(task.id) || !running.delete(task.id) || Sessions.Routed()?.id === task.id) return
    const ended = now.state === "done" && rowsOf(task, task.id)[0]?.state === "stopped" ? "stopped" : now.state
    Toast.Show({ title: t(`task.toast.${ended}`, { name: task.agent }), description: task.title, variant: ended === "failed" ? "error" : ended === "done" ? "success" : "default", duration: 10, actions: [{ label: t("task.open"), run: () => void openTaskSession(task) }] })
  }
  const follow = () => {
    for (const task of tasks.Get()) void readOutcome(task)
  }
  task.defer(follow)

  // The form ----------------------------------------------------------------------------------------

  const effectsOf = (rights: Record<Right, RightState>) => Object.fromEntries(RIGHTS.map((r) => [r, rights[r].effect])) as Record<Right, Effect | "mixed">
  const exceptionsOf = (rights?: Record<Right, RightState>) => Object.fromEntries(RIGHTS.map((r) => [r, rights?.[r].exceptions ?? []])) as Record<Right, RightState["exceptions"]>
  const snapshot = (f: Form) => JSON.stringify([nameField.Text(), descriptionField.Text(), promptField.Text(), f.scope, f.mode, f.model, f.color, f.icon, f.rights])

  function openForm(place: Place, from: { editing?: Agent; copy?: Agent; template?: string }) {
    const data = entries.get(keyOf(place))?.data
    if (!data) return
    const source = from.editing ?? from.copy
    const template = from.template ? TEMPLATES[from.template] : undefined
    const rights = { ...effectsOf(source?.rights ?? data.rights), ...template?.rights }
    // Half closed: left for the person to settle, so that choosing "denied" really closes it.
    if (from.editing?.rights.subagent.open) rights.subagent = "mixed"
    nameField.SetText(from.editing ? from.editing.id : from.copy ? freeName(place, `${slug(from.copy.id)}-${t("copy.suffix")}`) : from.template ? freeName(place, t(`template.${from.template}.id`)) : "")
    descriptionField.SetText(source ? (source.description ?? "") : from.template ? t(`template.${from.template}.description`) : "")
    promptField.SetText(source ? source.prompt : from.template ? t(`template.${from.template}.prompt`) : "")
    const look = source && lookOf(source.id, source)
    const form: Form = {
      editing: from.editing, copyOf: from.copy?.id, place,
      scope: source?.scope ?? "global", mode: source?.mode ?? template?.mode ?? "all", model: source?.model ?? "", color: (from.editing ? from.editing.color : look?.color) ?? template?.color ?? "", icon: look?.icon ?? template?.icon ?? DEFAULT_ICON,
      rights, startRights: { ...rights }, exceptions: exceptionsOf(source?.rights), start: "", saving: false,
    }
    form.start = snapshot(form)
    go({ at: "form", form })
    if (!from.editing) nameField.Focus()
  }
  function freeName(place: Place, wanted: string): string {
    const taken = new Set(agentsOf(place).map((a) => a.id))
    let name = wanted
    for (let i = 2; taken.has(name); i++) name = `${wanted}-${i}`
    return name
  }
  const idOf = (f: Form) => (f.editing && nameField.Text().trim() === f.editing.id ? f.editing.id : slug(nameField.Text()))

  const fileOf = (f: Form, id: string) => (f.editing?.file && id === f.editing.id ? f.editing.file.path.split("/").pop()! : `${id}.md`)

  async function leave(f: Form) {
    if (snapshot(f) !== f.start && !(await Dialog.ConfirmAsync({ title: t("form.discard.title"), body: t("form.discard.body"), confirmLabel: t("form.discard.confirm"), cancelLabel: t("form.discard.cancel"), destructive: true }))) return
    if (screen.at === "form" && screen.form === f) go({ at: "list" })
  }

  async function submit(f: Form) {
    if (f.saving) return
    const id = idOf(f)
    const stop = (problem: string) => {
      f.saving = false
      f.problem = problem
      changed.Fire()
    }
    if (id !== f.editing?.id && !NAME.test(id)) return stop(t("refused.name"))
    if (f.mode !== "primary" && !descriptionField.Text().trim()) return stop(t("form.needDescription"))
    if (id !== f.editing?.id && f.editing && !(await Dialog.ConfirmAsync({ title: t("rename.title", { from: f.editing.id, to: id }), body: t("rename.body"), confirmLabel: t("rename.confirm"), cancelLabel: t("cancel") }))) return
    const before = f.editing
    const rights: Partial<Record<Right, Effect>> = {}
    for (const r of RIGHTS) {
      const effect = f.rights[r]
      if (effect !== "mixed" && (!before || effect !== f.startRights[r])) rights[r] = effect
    }
    const changedOnly = <T,>(value: T, old: T) => (before && value === old ? undefined : value)
    const fields = {
      description: changedOnly(descriptionField.Text().trim() || null, before?.description ?? null),
      mode: changedOnly(f.mode, before?.mode),
      model: changedOnly(f.model || null, before?.model ?? null),
      color: changedOnly(f.color || null, before?.color ?? null),
      icon: before && f.icon === lookOf(before.id, before).icon ? undefined : f.icon === DEFAULT_ICON ? null : f.icon,
      prompt: changedOnly(promptField.Text().trim(), before?.prompt.trim()),
      rights,
    }
    f.saving = true
    f.problem = undefined
    changed.Fire()
    const res = await Server.RpcAsync("agents-panel", "save", JSON.parse(JSON.stringify({ ...(before?.file ? { path: before.file.path, hash: before.file.hash } : {}), id, scope: f.scope, ...(f.copyOf ? { copyOf: f.copyOf } : {}), fields })), target(f.place, 30))
    if (!res.ok) return stop(reason(res))
    const done = res.json?.output ?? res.json
    await load(f.place, true)
    if (screen.at === "form" && screen.form === f) go({ at: "list" })
    if (done?.applied === false) Toast.Show({ title: t("saved.partly", { name: id }), description: t("saved.partly.detail"), duration: 12 })
    else Toast.Success(t(before ? "saved" : "created", { name: id }))
  }

  async function erase(place: Place, agent: Agent) {
    if (!agent.file) return
    const ok = await Dialog.ConfirmAsync({ title: t("delete.title", { name: agent.id }), body: t(agent.also.length > 0 ? "delete.body.also" : "delete.body", { path: agent.file.path.split("/").pop()! }), confirmLabel: t("delete.confirm"), cancelLabel: t("cancel"), destructive: true })
    if (!ok) return
    const res = await Server.RpcAsync("agents-panel", "remove", { path: agent.file.path, hash: agent.file.hash }, target(place, 30))
    if (!res.ok) return fail(t("delete.failed"), reason(res))
    const kept = (res.json?.output ?? res.json)?.backup as string | undefined
    Toast.Show({ title: t("deleted", { name: agent.id }), description: kept ? t("deleted.detail", { path: kept.split("/").slice(-2).join("/") }) : undefined, variant: "success", duration: 8 })
    await load(place, true)
  }

  async function pickModel(f: Form) {
    const entry = entries.get(keyOf(f.place))
    const options = (entry?.models ?? []).map((m) => ({ value: `${m.providerID}/${m.id}`, label: m.name, group: entry?.providers[m.providerID] ?? m.providerID })).sort((a, b) => a.group.localeCompare(b.group) || a.label.localeCompare(b.label))
    const [current, variant] = cut(f.model)
    const picked = await Dialog.SelectAsync({ title: t("model.pick"), placeholder: t("model.search"), value: current, options: [{ value: "", label: t("model.inherit"), description: t("model.inherit.help") }, ...options] })
    if (picked === null || picked === undefined || picked === current) return
    const has = entry?.models.find((m) => `${m.providerID}/${m.id}` === picked)?.variants?.some((v) => v.id === variant)
    f.model = picked && variant && has ? `${picked}#${variant}` : picked
    changed.Fire()
  }

  // Drawing -----------------------------------------------------------------------------------------

  const text = (value: string, props: Record<string, unknown> = {}) => ui.text(value, { ...FONT, color: "text-chrome", ...props })
  const hint = (value: string, props: Record<string, unknown> = {}) => text(value, { size: 12, lineHeight: 16, color: "text-muted", wrap: true, ...props })
  const gap = (h: number) => ui.box({ h, w: "full", shrink: false })
  const short = (path: string) => path.replace(/^\/(?:home|Users)\/[^/]+(?=\/)/, "~")
  const ink = (color?: string) => (color && /^#[0-9a-fA-F]{6}$/.test(color) ? ui.hex(color as `#${string}`) : "icon-weak")
  /** The agent's color as it can be seen on this theme. */
  const seen = (color: string) => shown(color, Theme.Resolve("bg-base"))
  const badge = ({ icon, color }: Look, size = 22) => {
    const c = color ? seen(color.toLowerCase()) : undefined
    return ui.box({ w: size, h: size, radius: Math.round(size * 0.27), shrink: false, align: "center", justify: "center", fill: c ? ui.hex(c.tile) : "surface-3" }, [ui.icon(icon, { size: Math.round(size * 0.7), color: c ? ui.hex(c.ink) : "icon-base" })])
  }
  const lookAt = (place: Place, id: string) => lookOf(id, findAgent(place, id))
  const dot = (color: string | undefined, size = 10) => ui.box({ w: size, h: size, radius: size / 2, shrink: false, fill: ink(color) })
  const title = (value: string) => text(value, { size: 12, color: "text-muted", weight: "medium" })

  /** OpenCode describes its own agents in English, for the model that reads it. */
  const describe = (a: Agent) => (a.origin === "built-in" && BUILT_IN.includes(a.id) ? t(`builtin.${a.id}`) : a.description)
  const originOf = (a: Agent) => (a.origin === "file" ? t(`scope.${a.scope}`) : t(`origin.${a.origin}`))

  async function agentMenu(place: Place, agent: Agent) {
    const locked = agent.origin !== "file"
    const why = agent.origin === "config" ? t("locked.config") : agent.origin === "built-in" ? t("locked.built-in") : t("locked.plugin")
    const picked = await Menu.OpenAsync({
      anchorKey: `agent-menu-${agent.id}`, align: "end", minWidth: 220,
      items: [
        { id: "use", title: t("use"), icon: "check", enabled: agent.mode !== "subagent", ...(agent.mode === "subagent" ? { detail: t("mode.subagent") } : {}) },
        { id: "task", title: t("task.give"), icon: "task" },
        { kind: "separator" },
        { id: "edit", title: t("edit"), icon: "edit", enabled: !locked, ...(locked ? { detail: why } : {}) },
        { id: "copy", title: t("duplicate"), icon: "copy" },
        { id: "delete", title: t("delete"), icon: "trash", danger: true, enabled: !locked },
      ],
    })
    // OpenCode does not report a change that leaves the agent the same, such as a comment: read the file again.
    const fresh = async () => {
      await load(place, true)
      const now = findAgent(place, agent.id)
      if (!now) fail(t("error.load"), t("refused.missing"))
      return now
    }
    if (picked === "use") use(place, agent)
    else if (picked === "task") openTask(place, agent.id)
    else if (picked === "edit" || picked === "copy" || picked === "delete") {
      const now = await fresh()
      if (!now) return
      if (picked === "delete") await erase(place, now)
      else openForm(place, picked === "edit" ? { editing: now } : { copy: now })
    }
  }

  async function newMenu(place: Place) {
    const picked = await Menu.OpenAsync({
      anchorKey: "agents-new", align: "end", minWidth: 220,
      items: [{ id: "blank", title: t("new.blank"), icon: "plus" }, { kind: "separator" }, ...Object.keys(TEMPLATES).map((id) => ({ id, title: t(`template.${id}.title`), icon: TEMPLATES[id]!.icon }))],
    })
    if (picked) openForm(place, picked === "blank" ? {} : { template: picked })
  }

  const defer = (run: () => void) => void task.defer(run)
  function agentRow(place: Place, agent: Agent, current: boolean) {
    const sub = agent.mode === "subagent"
    return ui.row(
      {
        key: `agent-${agent.id}`, w: "full", px: 10, py: 8, gap: 10, align: "start", radius: 8, hover: "surface-hover", ...(current ? { fill: "surface-selected" } : {}), role: "button", focusable: true,
        label: `${agent.id}. ${t(sub ? "task.give" : current ? "using" : "use")}`, onPress: () => use(place, agent),
      },
      [
        badge(lookAt(place, agent.id)),
        ui.col({ grow: 1, minW: 0, shrink: true, gap: 2 }, [
          ui.row({ w: "full", gap: 6, align: "center" }, [
            text(agent.id, { weight: "medium", truncate: true, shrink: true, minW: 0 }),
            ...(current ? [ui.icon("check-small", { size: 14, color: "icon-strong" })] : []),
          ]),
          ...(describe(agent) ? [hint(describe(agent)!, { maxLines: 2 })] : []),
          hint([t(`mode.${agent.mode}`), originOf(agent), modelName(place, agent.model)].join("  ·  "), { size: 11, color: "text-faint" }),
        ]),
        ui.button({ key: `agent-menu-${agent.id}`, icon: "outline-dots", label: t("more", { name: agent.id }), size: "small", variant: "ghost", onPress: () => void agentMenu(place, agent) }),
      ],
    )
  }

  const stateIcon = (state: SpentState, size = 12) => ({
    waiting: () => ui.icon("warning", { size, color: "status-warning" }),
    running: () => ui.loader({ size }),
    helpers: () => ui.loader({ size }),
    failed: () => ui.icon("circle-x", { size, color: "status-danger" }),
    stopped: () => ui.icon("stop", { size, color: "icon-weak" }),
    done: () => ui.icon("circle-check", { size, color: "status-success" }),
    idle: () => ui.icon("dash", { size, color: "icon-weak" }),
  })[state]()

  const tokens = (n: number) => I18n.Number(n, { notation: "compact", maxFraction: n >= 1e6 ? 1 : 0 })
  const money = (usd: number) => {
    const show = (n: number) => I18n.Number(n, { style: "currency", localePattern: true, maxFraction: n > 0 && n < 1 ? 3 : 2 }).replace(/\$US|US\$/, "$")
    return usd > 0 && usd < 0.001 ? `< ${show(0.001)}` : show(usd)
  }
  /** A price OpenCode does not know is never shown as free. */
  const cost = (x: Spent) => (x.tokens === 0 ? "–" : !x.unpriced ? money(x.cost) : x.cost > 0 ? `≥ ${money(x.cost)}` : t("cost.unknown"))
  const sums = (x: Spent) => [t("spent.tokens", { n: tokens(x.tokens) }), cost(x), duration(x.ms)].join("  ·  ")

  /** Time only moves on screen, so it is asked for by what is drawn. */
  const tick = (rows: readonly SpentRow[]) => {
    if (ticking || !rows.some((r) => r.state === "running" || r.state === "waiting")) return
    ticking = true
    task.delay(1, () => {
      ticking = false
      changed.Fire()
    })
  }

  /** What an agent is doing: a sign and a word, so that it never rests on a color, the agent's or its own. */
  const stateLine = (state: SpentState, more: string[], ending = false) => ui.row({ w: "full", gap: 4, align: "center" }, [
    ui.box({ shrink: false }, [stateIcon(ending ? "running" : state)]),
    text([t(ending ? "stop.now" : `task.${state}`), ...more].join("  ·  "), { size: 11, lineHeight: 16, color: state === "waiting" && !ending ? "status-warning" : "text-faint", truncate: true, minW: 0, shrink: true }),
  ])
  /** For an agent at work only. Never disabled: a press on it would then reach the row and open the conversation. */
  const stopButton = (place: Place, id: string, name: string, state: SpentState, ending: boolean, where = "spent"): UiNode[] => !LIVE.includes(state) || !Server.CanWrite() ? [] : [
    ui.iconButton({ key: `${where}-stop-${id}`, icon: "stop", color: "icon-base", label: t("stop", { name }), help: t("stop", { name }), size: "small", opacity: ending ? 0.4 : 1, onPress: () => void stop(place, id, name) }),
  ]

  /** Room at the right of the tree for the stop buttons, on every row while one works: the figures stay in line. */
  const STOPS = 24
  const BADGE = 20
  const THREAD = 2
  const ROW_TOP = 8
  /** The color of what links an agent to those it called. */
  const threadOf = (place: Place, agent: string) => {
    const { color } = lookAt(place, agent)
    return color ? ui.hex(seen(color.toLowerCase()).line) : "border-strong"
  }
  /** One level of the tree: its line runs under the middle of the caller's icon. */
  function guide(line: Guide["line"], fill: ReturnType<typeof threadOf>): UiNode {
    const before = (BADGE - THREAD) / 2
    const turn = ROW_TOP + BADGE / 2
    if (line === "none") return ui.box({ w: BADGE - 2, shrink: false })
    return ui.row({ w: BADGE - 2, shrink: false, align: "stretch" }, [
      ui.box({ w: before, shrink: false }),
      ui.col({ w: THREAD, shrink: false }, [line === "last" ? ui.box({ w: THREAD, h: turn + THREAD / 2, fill }) : ui.box({ w: THREAD, grow: 1, fill })]),
      ...(line === "through" ? [] : [ui.col({ w: BADGE - 2 - before - THREAD, shrink: false }, [ui.box({ h: turn - THREAD / 2, shrink: false }), ui.box({ w: "full", h: THREAD, fill })])]),
    ])
  }
  function spentRow(place: Place, row: SpentRow, here: boolean, beside: { guides: Guide[]; calls: boolean }, ending: boolean, stops: boolean) {
    const model = row.model ? modelName(place, `${row.model.providerID}/${row.model.id}${row.model.variant && row.model.variant !== "default" ? `#${row.model.variant}` : ""}`) : t("model.inherit")
    const d = row.detail
    const look = lookAt(place, row.agent)
    return ui.row({
      key: `spent-${row.id}`, w: "full", pl: 10, pr: stops ? 2 : 10, align: "stretch", radius: 8, hover: "surface-hover", role: "button", focusable: true, ...(here ? { fill: "surface-selected" } : {}),
      label: `${row.agent}. ${row.title}. ${t(`task.${row.state}`)}. ${sums(row)}. ${t("task.open")}`,
      help: [row.title, model, t("spent.detail", { input: tokens(d.input), output: tokens(d.output + d.reasoning), cache: tokens(d.cache.read + d.cache.write) })].filter(Boolean).join("\n"),
      onPress: () => void Tabs.Open({ ...(place.server ? { server: place.server } : {}), sessionId: row.id }),
    }, [
      ...beside.guides.slice(-6).map((g) => guide(g.line, threadOf(place, g.caller))),
      ui.col({ w: BADGE, shrink: false, align: "center" }, [ui.box({ h: ROW_TOP, shrink: false }), badge(look, BADGE), ...(beside.calls ? [ui.box({ w: THREAD, grow: 1, fill: threadOf(place, row.agent) })] : [])]),
      ui.box({ w: 8, shrink: false }),
      ui.col({ grow: 1, minW: 0, shrink: true, py: 6 }, [
        ui.row({ w: "full", gap: 6, align: "center" }, [
          text(taskTitle(row.agent, 24), { weight: "medium", truncate: true, minW: 0, shrink: true }),
          ...(row.depth > 0 && row.title ? [text(row.title, { size: 12, color: "text-faint", truncate: true, w: 0, grow: 1, minW: 0 })] : []),
        ]),
        stateLine(row.state, [model], ending),
      ]),
      ui.col({ shrink: false, align: "end", py: 6, pl: 8 }, [
        text(t("spent.tokens", { n: tokens(row.tokens) }), { size: 12 }),
        text(`${cost(row)}  ·  ${duration(row.ms)}`, { size: 11, lineHeight: 16, color: "text-muted" }),
      ]),
      ...(stops ? [ui.col({ w: STOPS, ml: 4, shrink: false, align: "center", justify: "center", onPress: () => {} }, stopButton(place, row.id, row.agent, row.state, ending))] : []),
    ])
  }
  const canStop = (rows: readonly SpentRow[]) => Server.CanWrite() && rows.some((r) => LIVE.includes(r.state))
  /** Itself, or an agent that called it. */
  const isStopping = (id: string | null | undefined): boolean => {
    for (let i = 0; id && stopping.size && i < 50; i++) {
      if (stopping.has(id)) return true
      id = known.get(id)?.session.parentID
    }
    return false
  }
  function spentRows(place: Place, rows: SpentRow[], few: number, here?: string): UiNode[] {
    if (!rows.length) return []
    const key = rows[0]!.id
    const all = unfolded.has(key)
    const some = all ? rows : fold(rows, few)
    const beside = guides(some)
    const stops = canStop(rows)
    tick(rows)
    return [
      ...some.map((r, i) => spentRow(place, r, r.id === here, beside[i]!, LIVE.includes(r.state) && isStopping(r.id), stops)),
      ...(rows.length > few ? [ui.row({ key: `spent-more-${key}`, w: "full", px: 6 }, [ui.button({ key: `spent-all-${key}`, text: all ? t("tasks.less") : t("spent.all", { count: rows.length }), size: "small", variant: "ghost", onPress: () => { if (!unfolded.delete(key)) unfolded.add(key); changed.Fire() } })])] : []),
    ]
  }
  function conversation(place: Place, id: string): UiNode[] {
    task.defer(ensure, place.server, id)
    const rows = rowsOf(place, roots.get(id) ?? id)
    if (!rows.length) return unread.has(id) ? [gap(14), title(t("section.spent")), gap(4), hint(t("spent.unread")), ui.button({ key: "spent-retry", text: t("retry"), size: "small", variant: "ghost", onPress: () => { unread.delete(id); changed.Fire() } })] : []
    if (rows.length === 1 && rows[0]!.tokens === 0 && !LIVE.includes(rows[0]!.state)) return []
    const sum = total(rows)
    return [
      gap(14), title(t("section.spent")), gap(4),
      ...(rows.length > 1 ? [ui.row({ key: "spent-total", w: "full", pl: 10, pr: canStop(rows) ? STOPS + 6 : 10, py: 6, gap: 8, justify: "between", help: t("spent.total.help") }, [
        ui.col({ shrink: false }, [text(t("spent.sum"), { weight: "medium" }), hint(t("spent.count", { count: rows.length }), { size: 11 })]),
        ui.col({ shrink: false, align: "end" }, [text(t("spent.tokens", { n: tokens(sum.tokens) }), { weight: "medium" }), text(`${cost(sum)}  ·  ${duration(sum.ms)}`, { size: 11, lineHeight: 16 })]),
      ])] : []),
      ...spentRows(place, rows, FEW_ROWS, rows.length > 1 ? id : undefined),
      ...(rows.length === 1 ? [hint(t("spent.alone"), { color: "text-faint", size: 11 })] : []),
    ]
  }

  function taskRow(task: Task) {
    const read = outcomes.get(task.id)
    const rows = rowsOf(task, task.id)
    defer(() => ensure(task.server, task.id))
    const lead: SpentState = read?.state ?? "running"
    const state: SpentState = lead === "done" && (rows[0]?.state === "helpers" || rows[0]?.state === "stopped") ? rows[0].state : lead
    if (rows.length === 1) tick(rows)
    return ui.col({ key: `task-group-${task.id}`, w: "full" }, [taskHead(task, state, read, rows), ...(rows.length > 1 ? [ui.box({ w: "full", pl: 14 }, [ui.col({ w: "full" }, spentRows(task, rows, FEW_TASK_ROWS + 1))])] : [])])
  }
  function taskHead(task: Task, state: SpentState, read: Outcome | undefined, rows: SpentRow[]) {
    const ending = LIVE.includes(state) && isStopping(task.id)
    return ui.row({ key: `task-${task.id}`, w: "full", px: 10, py: 8, gap: 10, align: "start", radius: 8, hover: "surface-hover", role: "button", focusable: true, label: `${task.title}. ${t(`task.${state}`)}. ${t("task.open")}`, onPress: () => void openTaskSession(task) }, [
      badge(lookAt(task, task.agent)),
      ui.col({ grow: 1, minW: 0, shrink: true, gap: 2 }, [
        text(task.title, { truncate: true, minW: 0, shrink: true }),
        stateLine(state, [task.agent], ending),
        ...(rows.length ? [text(rows.length > 1 ? `${t("spent.count", { count: rows.length })}  ·  ${sums(total(rows))}` : sums(rows[0]!), { size: 11, lineHeight: 16, color: "text-muted", wrap: true, help: t("spent.total.help") })] : []),
        ...(read?.error && state === "failed" ? [hint(read.error, { maxLines: 3, color: "status-danger" })] : read?.text && state === "done" ? [hint(plain(read.text), { maxLines: 2 })] : []),
      ]),
      ...stopButton(task, task.id, task.agent, state, ending, "task"),
      ui.button({ key: `task-hide-${task.id}`, icon: "close-small", label: t("task.hide"), help: t("task.hide"), size: "small", variant: "ghost", onPress: () => { tasks.Set(tasks.Get().filter((x) => x.id !== task.id)); changed.Fire() } }),
    ])
  }

  function list(place: Place, session?: string): UiNode[] {
    const entry = entries.get(keyOf(place))
    const data = entry?.data
    const head = ui.row({ w: "full", gap: 8, align: "center", justify: "between", shrink: false }, [
      text(t("title"), { size: 15, lineHeight: 20, weight: "medium" }),
      ui.button({ key: "agents-new", text: t("new"), icon: "plus-small", size: "small", disabled: !data || !Server.CanWrite(), onPress: () => void newMenu(place) }),
    ])
    if (!data) return [head, gap(12), hint(entry?.error ?? t("loading")), ...(entry?.error ? [gap(8), ui.button({ key: "agents-retry", text: t("retry"), size: "small", onPress: () => void load(place, true) })] : [])]
    const now = Composer.Agent()
    const direct = data.agents.filter((a) => a.mode !== "subagent")
    const helpers = data.agents.filter((a) => a.mode === "subagent")
    // Your own first: they are what this panel is for.
    const order = (a: Agent) => (a.origin === "file" ? 0 : a.origin === "config" ? 1 : 2)
    const sorted = (l: Agent[]) => [...l].sort((a, b) => order(a) - order(b))
    const mine = tasks.Get().filter((x) => (x.server ?? "local") === (place.server ?? "local") && x.directory === place.directory)
    return [
      head,
      ...(session ? conversation(place, session) : []),
      ...(mine.length ? [gap(14), title(t("section.tasks")), gap(4), ...(allTasks ? mine : mine.slice(0, FEW_TASKS)).map(taskRow),
        ...(mine.length > FEW_TASKS ? [ui.row({ w: "full", px: 6 }, [ui.button({ key: "agents-tasks-all", text: allTasks ? t("tasks.less") : t("tasks.all", { count: mine.length }), size: "small", variant: "ghost", onPress: () => { allTasks = !allTasks; changed.Fire() } })])] : []),
      ] : []),
      gap(14), title(t("section.direct")), hint(t("section.direct.help"), { color: "text-faint" }), gap(4),
      ...sorted(direct).map((a) => agentRow(place, a, a.id === now)),
      ...(helpers.length ? [gap(14), title(t("section.helpers")), hint(t("section.helpers.help"), { color: "text-faint" }), gap(4), ...sorted(helpers).map((a) => agentRow(place, a, false))] : []),
      ...(data.broken.length ? [gap(14), title(t("section.broken")), gap(4), ...data.broken.map((b) => ui.col({ key: `broken-${b.path}`, w: "full", px: 10, py: 6, gap: 2 }, [text(short(b.path), { size: 12, truncate: true, help: b.path }), hint(b.error ? t("broken.header") : t("broken.ignored"), { color: "status-warning" })]))] : []),
    ]
  }

  const back = (label: string, onPress: () => void) =>
    ui.row({ w: "full", gap: 6, align: "center", shrink: false }, [ui.button({ key: "agents-back", icon: "arrow-left", label: t("back"), size: "small", variant: "ghost", onPress }), text(label, { size: 15, lineHeight: 20, weight: "medium", truncate: true, minW: 0, shrink: true })])
  const field = (label: string, control: UiNode, help?: string | UiNode) => ui.col({ w: "full", gap: 6, shrink: false }, [text(label, { weight: "medium" }), control, ...(help ? [typeof help === "string" ? hint(help) : help] : [])])
  const choice = <T extends string>(key: string, items: { id: T; label: string }[], value: T | "", onPick: (id: T) => void) =>
    ui.segmented({ key, items: items.map((i) => ({ ...i, key: `${key}-${i.id}` })), value, showLabels: true, onChange: (ev) => { if (ev.value && ev.value !== value) { onPick(ev.value as T); changed.Fire() } } })

  function formView(f: Form): UiNode[] {
    const id = idOf(f)
    const entry = entries.get(keyOf(f.place))
    const [model, variant] = cut(f.model)
    const variants = entry?.models.find((m) => `${m.providerID}/${m.id}` === model)?.variants ?? []
    const legacy = f.editing?.file?.legacy === true
    const folder = f.editing?.file ? f.editing.file.path.replace(/\/[^/]*$/, "") : entry?.data?.folders[f.scope] ?? ""
    const around = (["shell", "subagent"] as const).filter((r) => f.rights[r] !== "deny")
    const readOnlyHole = f.rights.edit === "deny" && around.length > 0
    return [
      back(f.editing ? t("form.edit", { name: f.editing.id }) : f.copyOf ? t("form.copy", { name: f.copyOf }) : t("form.new"), () => void leave(f)),
      gap(16),
      ui.col({ w: "full", gap: 18, shrink: false }, [
        field(t("form.name"), ui.field({ key: "agents-name", w: "full", editor: nameField, label: t("form.name"), placeholder: t("form.name.placeholder") }), id ? hint(t("form.name.file", { file: fileOf(f, id), folder: short(folder) }), { wrap: false, truncate: true, help: `${folder}/${fileOf(f, id)}` }) : undefined),
        field(t("form.description"), ui.field({ key: "agents-description", w: "full", editor: descriptionField, label: t("form.description"), placeholder: t("form.description.placeholder") }), t("form.description.help")),
        field(t("form.prompt"), ui.field({ key: "agents-prompt", w: "full", minH: 120, maxH: 320, multiline: true, editor: promptField, label: t("form.prompt"), placeholder: t("form.prompt.placeholder") }), t("form.prompt.help")),
        field(t("form.mode"), choice<Mode>("agents-mode", (["all", "primary", "subagent"] as Mode[]).map((m) => ({ id: m, label: t(`mode.${m}`) })), f.mode, (m) => (f.mode = m)), t(`mode.${f.mode}.help`)),
        field(t("form.model"), ui.row({ w: "full", gap: 8, align: "center" }, [
          ui.button({ key: "agents-model", text: modelName(f.place, model || undefined), size: "normal", onPress: () => void pickModel(f) }),
          ...(variants.length ? [ui.select({ key: "agents-variant", w: 150, label: t("form.variant"), value: variant || "default", options: [{ value: "default", label: t("variant.default") }, ...variants.map((v) => ({ value: v.id, label: v.id }))], onChange: (ev) => { f.model = ev.value && ev.value !== "default" ? `${model}#${ev.value}` : model; changed.Fire() } })] : []),
        ]), variants.length ? t("form.variant.help") : undefined),
        ui.col({ w: "full", gap: 10, shrink: false }, [
          text(t("form.look"), { weight: "medium" }),
          ui.row({ key: "agents-preview", w: "full", px: 10, py: 8, gap: 10, align: "center", radius: 8, border: "border-weak" }, [
            badge({ icon: f.icon, color: f.color }, 32),
            ui.col({ grow: 1, minW: 0, shrink: true }, [text(id || t("form.name.placeholder"), { weight: "medium", truncate: true }), hint(t(`mode.${f.mode}`), { size: 11, color: "text-faint" })]),
          ]),
                  ui.row({ w: "full", gap: 8, align: "center", wrap: true, role: "group", label: t("form.color") }, ["", ...COLORS, ...(f.color && !COLORS.includes(f.color.toLowerCase()) ? [f.color] : [])].map((c) =>
          ui.box({ key: `agents-color-${c || "none"}`, w: 26, h: 26, radius: 13, pad: 4, shrink: false, border: (f.color.toLowerCase() === c.toLowerCase() ? "border-focus" : "border-weak"), borderWidth: f.color.toLowerCase() === c.toLowerCase() ? 2 : 1, hover: "surface-hover", role: "radio", selected: f.color.toLowerCase() === c.toLowerCase(), focusable: true, label: c || t("color.none"), help: c || t("color.none"), onPress: () => { f.color = c; changed.Fire() } }, [c ? dot(seen(c.toLowerCase()).line, 18) : ui.icon("dash", { size: 18, color: "icon-weak" })]))),
          ui.row({ w: "full", gap: 6, wrap: true, role: "group", label: t("form.icon") }, ICONS.map((icon) => {
            const on = f.icon === icon
            const c = on && f.color ? seen(f.color.toLowerCase()) : undefined
            return ui.box({ key: `agents-icon-${icon}`, w: 32, h: 32, radius: 8, shrink: false, align: "center", justify: "center", border: on ? "border-focus" : "border-weak", borderWidth: on ? 2 : 1, ...(c ? { fill: ui.hex(c.tile) } : {}), hover: "surface-hover", role: "radio", selected: on, focusable: true, label: t(`icon.${icon}`), help: t(`icon.${icon}`), onPress: () => { f.icon = icon; changed.Fire() } }, [ui.icon(icon, { size: 18, color: c ? ui.hex(c.ink) : on ? "icon-strong" : "icon-base" })])
          })),
        ]),
        ...(f.editing ? [] : [field(t("form.scope"), choice<Scope>("agents-scope", (["global", "project"] as Scope[]).map((s) => ({ id: s, label: t(`scope.${s}`) })), f.scope, (s) => (f.scope = s)), t(`scope.${f.scope}.help`))]),
        ui.col({ w: "full", gap: 10, shrink: false }, [
          text(t("form.rights"), { weight: "medium" }),
          ...(legacy ? [hint(t("rights.legacy"))] : RIGHTS.map((r) => ui.col({ key: `right-${r}`, w: "full", gap: 4 }, [
            ui.row({ w: "full", gap: 8, align: "center", justify: "between" }, [
              text(t(`right.${r}`), { shrink: true, minW: 0, wrap: true }),
              choice<Effect>(`agents-right-${r}`, EFFECTS.map((e) => ({ id: e, label: t(`effect.${e}`) })), f.rights[r] === "mixed" ? "" : (f.rights[r] as Effect), (e) => (f.rights[r] = e)),
            ]),
            ...(f.rights[r] === "mixed" ? [hint(t(r === "subagent" && f.editing?.rights.subagent.open ? "rights.open" : "rights.mixed"))] : []),
            ...(f.exceptions[r].length ? [hint(t("rights.exceptions", { list: f.exceptions[r].map((x) => `${x.resource} (${t(`effect.${x.effect}`).toLowerCase()})`).join(", ") }))] : []),
          ]))),
          ...(readOnlyHole && !legacy ? [ui.row({ w: "full", gap: 8, align: "start", pad: 10, radius: 8, fill: "status-warning-bg" }, [ui.box({ pt: 1 }, [ui.icon("warning", { size: 14, color: "status-warning" })]), hint(t(`rights.hole.${around.join("-")}`), { color: "text-chrome", shrink: true, minW: 0 })])] : []),
        ]),
        ...(f.editing?.also.length ? [hint(t("form.also", { list: f.editing.also.map(short).join(", ") }))] : []),
        ...(f.problem ? [text(f.problem, { color: "status-danger", wrap: true })] : []),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "agents-cancel", text: t("cancel"), variant: "ghost", disabled: f.saving, onPress: () => void leave(f) }),
          ui.button({ key: "agents-save", text: t(f.saving ? "saving" : f.editing ? "save" : "create"), variant: "primary", disabled: f.saving || !id || !Server.CanWrite() || (f.editing !== undefined && snapshot(f) === f.start), onPress: () => void submit(f) }),
        ]),
      ]),
    ]
  }

  function taskView(now: Extract<Screen, { at: "task" }>): UiNode[] {
    const agent = findAgent(now.place, now.agent)
    const picked = Composer.Model()
    return [
      back(t("task.title"), () => go({ at: "list" })),
      gap(16),
      ui.col({ w: "full", gap: 18, shrink: false }, [
        field(t("task.agent"), ui.row({ w: "full", gap: 8, align: "center" }, [badge(lookAt(now.place, now.agent), 28), ui.select({ key: "agents-task-agent", grow: 1, minW: 0, label: t("task.agent"), value: now.agent, options: agentsOf(now.place).map((a) => ({ value: a.id, label: a.id })), onChange: (ev) => { if (ev.value) now.agent = ev.value; changed.Fire() } })]), agent && describe(agent)),
        field(t("task.request"), ui.field({ key: "agents-task-text", w: "full", minH: 140, maxH: 360, multiline: true, editor: taskField, label: t("task.request"), placeholder: t("task.request.placeholder"), onSubmit: () => void send() }), t("task.help")),
        ...(agent ? [hint([
          t("task.model", { model: agent.model ? modelName(now.place, agent.model) : picked ? `${picked.name}${picked.variant ? ` · ${picked.variant}` : ""}` : t("model.inherit") }),
          ...RIGHTS.filter((r) => agent.rights[r].effect === "deny").map((r) => t(`right.${r}.no`)),
        ].join("  ·  "))] : []),
        ...(now.problem ? [text(now.problem, { color: "status-danger", wrap: true })] : []),
        ui.row({ w: "full", gap: 8, justify: "end" }, [
          ui.button({ key: "agents-task-cancel", text: t("cancel"), variant: "ghost", disabled: now.sending, onPress: () => go({ at: "list" }) }),
          ui.button({ key: "agents-task-send", text: t(now.sending ? "task.sending" : "task.send"), variant: "primary", disabled: now.sending || !agent || !taskField.Text().trim() || !Server.CanWrite(), onPress: () => void send() }),
        ]),
      ]),
    ]
  }

  function body(place: Place, width: number, session?: string) {
    // Follow the conversation, but never drop what is being written.
    const at = screen
    const content = at.at === "form" ? formView(at.form) : at.at === "task" ? taskView(at) : list(place, session)
    task.defer(load, place)
    // The host keeps the root's place on the page, so each screen scrolls one level down.
    return ui.col({ w: "full", h: "full" }, [ui.col({ key: `agents-${at.at}`, w: "full", h: "full", scrollY: true, pad: 16, align: "center", role: "region", label: t("title") }, [ui.col({ w: Math.min(640, Math.max(260, width - 32)), shrink: false }, content)])])
  }

  ctx.AddPanel({
    id: PANEL,
    title: t("title"),
    description: t("panel.description"),
    icon: "models",
    order: 80,
    width: 420,
    mobile: { title: t("title"), order: 80, kind: "menu", icon: "models" },
    render: (_view, props) => {
      changed.Version()
      return body({ server: Sessions.Get(props.sessionId)?.serverId, directory: props.directory }, props.width, props.sessionId)
    },
  })

  const ASIDE = 400
  ctx.AddSlot({
    id: "aside",
    at: "window.right",
    render: (_view, props) => {
      changed.Version()
      if (!aside || App.Route()?.kind !== "draft") return null
      const directory = Composer.Directory() || props.directory
      if (!directory) return null
      return ui.box({ w: ASIDE, h: "full", pr: 8, pb: 7 }, [ui.box({ w: "full", h: "full", fill: "bg-base", border: "border-weak", radius: 10 }, [body({ server: props.server, directory }, ASIDE - 8)])])
    },
  })

  function toggle() {
    if (Sessions.Routed()) return Layout.TogglePanel(PANEL)
    if (App.Route()?.kind !== "draft") return
    aside = !aside
    changed.Fire()
  }
  App.RouteChanged.Connect(() => changed.Fire())
  ctx.AddTitlebarItem({
    id: "open",
    alwaysInTitlebar: true,
    show: () => {
      changed.Version()
      const kind = App.Route()?.kind
      return kind === "session" || kind === "draft" ? { label: t("title"), icon: "models", pressed: kind === "draft" && aside } : null
    },
    run: toggle,
  })
  ctx.AddCommand({ id: "toggle", title: t("command"), description: t("panel.description"), slash: { name: t("slash") }, run: toggle })
})

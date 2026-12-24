import { createHash, randomBytes } from "node:crypto"
import { existsSync } from "node:fs"
import { chmod, link, mkdir, readdir, readFile, realpath, rename, stat, unlink, writeFile } from "node:fs/promises"
import { homedir } from "node:os"
import { dirname, isAbsolute, join, relative, sep } from "node:path"
import { parse, type ParseError } from "jsonc-parser"
import { NAME } from "../gui/names.ts"
import { editAgent, ICON, parseAgent, removeField, type Fields, type Parsed } from "./document.ts"
import { isRule, ownRules, surroundings, type Rule } from "./permissions.ts"

export type Scope = "global" | "project"
export interface AgentFile {
  id: string
  path: string
  scope: Scope
  hash: string
  text: string
  parsed?: Parsed
  /** Why the header cannot be read. OpenCode skips such a file. */
  error?: string
}
export interface Place { global: string; directory: string; project?: string }
/** An agent as OpenCode reports it. */
export interface Live { id: string; system?: string; description?: string; mode: "primary" | "subagent" | "all"; color?: string | null; model?: { providerID: string; id: string; variant?: string } | null; permissions: readonly Rule[] }

export class Refused extends Error {
  readonly code: string
  constructor(code: "name" | "taken" | "changed" | "missing" | "broken" | "fields", message: string = code) {
    super(message)
    this.code = code
  }
}

export const globalDir = (env = process.env) => env.OPENCODE_CONFIG_DIR || join(env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
export const BUILT_IN = ["build", "plan", "general", "explore", "compaction", "title", "summary"]
const FOLDERS = ["agent", "agents"]
const hashOf = (text: string) => createHash("sha256").update(text).digest("hex")

/** `.opencode` folders from the filesystem root down to the folder in use: the order OpenCode applies them in. */
export function projectDirs(directory: string): string[] {
  const dirs: string[] = []
  for (let dir = directory; ; dir = dirname(dir)) {
    dirs.unshift(join(dir, ".opencode"))
    if (dirname(dir) === dir) return dirs
  }
}

async function markdown(dir: string, depth = 0): Promise<string[]> {
  if (depth > 6) return []
  const entries = await readdir(dir).catch(() => [] as string[])
  const found: string[] = []
  for (const name of entries.sort()) {
    const path = join(dir, name)
    const info = await stat(path).catch(() => undefined)
    if (info?.isDirectory()) found.push(...(await markdown(path, depth + 1)))
    else if (info?.isFile() && name.endsWith(".md") && info.size < 2_000_000) found.push(path)
  }
  return found
}

/** Every agent file OpenCode would read here, lowest priority first. */
export async function scan(place: Place): Promise<AgentFile[]> {
  const roots: [string, Scope][] = [[place.global, "global"], ...projectDirs(place.directory).filter((d) => d !== place.global).map((d): [string, Scope] => [d, "project"])]
  const files: AgentFile[] = []
  for (const [root, scope] of roots)
    for (const folder of FOLDERS)
      for (const path of await markdown(join(root, folder))) {
        const text = await readFile(path, "utf8").catch(() => undefined)
        if (text === undefined) continue
        const fallback = relative(join(root, folder), path).slice(0, -3).split(sep).join("/")
        const file: AgentFile = { id: fallback, path, scope, hash: hashOf(text), text }
        try {
          file.parsed = parseAgent(text)
          file.id = file.parsed.name ?? fallback
        } catch (error) {
          file.error = error instanceof Error ? error.message : String(error)
        }
        files.push(file)
      }
  return files
}

/** Which configuration files also define each agent. They are only ever read. */
export async function configured(place: Place): Promise<Record<string, string[]>> {
  const dirs = [place.global, ...projectDirs(place.directory).flatMap((d) => [dirname(d), d])]
  const found: Record<string, string[]> = {}
  for (const dir of new Set(dirs))
    for (const name of ["opencode.json", "opencode.jsonc"]) {
      const text = await readFile(join(dir, name), "utf8").catch(() => undefined)
      if (text === undefined) continue
      const errors: ParseError[] = []
      const root = parse(text, errors, { allowTrailingComma: true })
      for (const id of new Set([...Object.keys(root?.agent ?? {}), ...Object.keys(root?.agents ?? {})])) if (typeof id === "string") (Object.hasOwn(found, id) ? found[id]! : (found[id] = [])).push(join(dir, name))
    }
  return found
}

/** Where a new agent of this scope goes. */
export function folderFor(place: Place, scope: Scope): string {
  if (scope === "global") return join(place.global, "agents")
  const inside = place.project && place.project !== "/" && place.project !== homedir() && !relative(place.project, place.directory).startsWith("..") && !isAbsolute(relative(place.project, place.directory))
  return join(inside ? place.project! : place.directory, ".opencode", "agents")
}

/** Keeps a copy outside the folders OpenCode reads agents from. */
async function backup(place: Place, file: AgentFile): Promise<string> {
  const dir = join(place.global, "agents-panel-backups")
  await mkdir(dir, { recursive: true, mode: 0o700 })
  const stamp = new Date().toISOString().replace(/[:.]/g, "-")
  const path = join(dir, `${stamp}-${randomBytes(2).toString("hex")}-${file.id.replace(/[^\p{L}\p{N}_-]+/gu, "_").slice(0, 80)}.md`)
  await writeFile(path, file.text, { flag: "wx", mode: 0o600 })
  return path
}

async function replace(path: string, text: string) {
  const real = await realpath(path) // Keep a symlinked dotfile a symlink.
  const temp = `${real}.${process.pid}.tmp`
  await writeFile(temp, text, { flag: "wx" })
  try {
    await chmod(temp, (await stat(real)).mode)
    await rename(temp, real)
  } catch (error) {
    await unlink(temp).catch(() => {})
    throw error
  }
}

/** Creates the file, or fails if one appeared meanwhile. */
async function create(path: string, text: string) {
  await mkdir(dirname(path), { recursive: true })
  const temp = `${path}.${process.pid}.tmp`
  await writeFile(temp, text, { flag: "wx" })
  try {
    await link(temp, path)
  } catch (error) {
    throw (error as NodeJS.ErrnoException).code === "EEXIST" ? new Refused("taken") : error
  } finally {
    await unlink(temp).catch(() => {})
  }
}

export interface Save {
  /** The file to change; none creates one. */
  path?: string
  /** What the file held when the form opened. */
  hash?: string
  id: string
  scope: Scope
  /** Creates it as a copy of this agent, with what the form does not show. */
  copyOf?: string
  fields: Fields
}

function check(fields: Fields) {
  const line = (v: unknown) => v === undefined || v === null || typeof v === "string"
  if (!line(fields.description) || !line(fields.model) || !line(fields.prompt)) throw new Refused("fields")
  if (fields.color != null && !/^#[0-9a-fA-F]{6}$/.test(fields.color)) throw new Refused("fields")
  if (fields.icon != null && !(typeof fields.icon === "string" && ICON.test(fields.icon))) throw new Refused("fields")
  if (fields.model != null && !/^[^/\s]+\/\S+$/.test(fields.model)) throw new Refused("fields")
  if (fields.mode !== undefined && !["primary", "subagent", "all"].includes(fields.mode)) throw new Refused("fields")
}

export async function save(place: Place, live: readonly Live[], input: Save): Promise<{ path: string; id: string; backup?: string }> {
  check(input.fields)
  const files = await scan(place)
  const base = live.find((a) => a.id === "compaction")?.permissions ?? []
  const current = input.path === undefined ? undefined : files.find((f) => f.path === input.path)
  if (input.path !== undefined && !current) throw new Refused("missing")
  if (current && !current.parsed) throw new Refused("broken", current.error)
  if (current && current.hash !== input.hash) throw new Refused("changed")

  const renamed = !current || current.id !== input.id
  if (renamed) {
    if (!NAME.test(input.id)) throw new Refused("name")
    const known = new Set([...BUILT_IN, ...live.map((a) => a.id), ...files.map((f) => f.id), ...Object.keys(await configured(place))])
    if (known.has(input.id)) throw new Refused("taken")
  }

  if (current) {
    const around = surroundings(live.find((a) => a.id === current.id)?.permissions, current.parsed!.rules, base)
    let text = editAgent(current.text, input.fields, around)
    if (!renamed) {
      if (text === current.text) return { path: current.path, id: input.id }
      const kept = await backup(place, current)
      await replace(current.path, text)
      return { path: current.path, id: input.id, backup: kept }
    }
    text = removeField(text, "name")
    const path = join(dirname(current.path), `${input.id}.md`)
    if (existsSync(path)) throw new Refused("taken")
    // In a subfolder, the folder is part of the name: spell the name out.
    const nested = (await folderDepth(place, path)) > 0
    if (nested) text = text.replace(/^(\uFEFF?---[ \t]*\r?\n)/, (_, open: string) => `${open}name: ${input.id}${open.endsWith("\r\n") ? "\r\n" : "\n"}`)
    const kept = await backup(place, current)
    await create(path, text)
    await unlink(current.path)
    return { path, id: input.id, backup: kept }
  }

  const path = join(folderFor(place, input.scope), `${input.id}.md`)
  let text = "---\n---\n"
  let around = surroundings(undefined, [], base)
  if (input.copyOf !== undefined) {
    const file = files.findLast((f) => f.id === input.copyOf && f.parsed)
    const agent = live.find((a) => a.id === input.copyOf)
    if (file) {
      text = removeField(file.text, "name")
      around = surroundings(undefined, file.parsed!.rules, base)
    } else if (agent) {
      const rules = ownRules(agent.permissions, base).filter(isRule).map(({ action, resource, effect }) => ({ action, resource, effect }))
      if (rules.length > 0) text = `---\npermissions:\n${rules.map((r) => `  - action: ${JSON.stringify(r.action)}\n    resource: ${JSON.stringify(r.resource)}\n    effect: ${r.effect}\n`).join("")}---\n`
    } else throw new Refused("missing")
  }
  await create(path, editAgent(text, input.fields, around))
  return { path, id: input.id }
}

async function folderDepth(place: Place, path: string): Promise<number> {
  for (const root of [place.global, ...projectDirs(place.directory)])
    for (const folder of FOLDERS) {
      const inside = relative(join(root, folder), path)
      if (!inside.startsWith("..") && !isAbsolute(inside)) return inside.split(sep).length - 1
    }
  return 0
}

export async function remove(place: Place, path: string, hash: string): Promise<{ backup: string }> {
  const file = (await scan(place)).find((f) => f.path === path)
  if (!file) throw new Refused("missing")
  if (file.hash !== hash) throw new Refused("changed")
  const kept = await backup(place, file)
  await unlink(file.path)
  return { backup: kept }
}

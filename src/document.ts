import { isMap, isSeq, parseDocument, type Document, type YAMLMap } from "yaml"
import { isRule, setRight, type Effect, type Entry, type Right, type Rule } from "./permissions.ts"

export type Mode = "primary" | "subagent" | "all"
/** What the form knows. A missing field stays as it is; `null` removes it. */
export interface Fields {
  description?: string | null
  mode?: Mode
  /** `provider/model`, optionally followed by `#variant`. */
  model?: string | null
  color?: string | null
  icon?: string | null
  prompt?: string
  rights?: Partial<Record<Right, Effect>>
}
export interface Parsed {
  name?: string
  description?: string
  mode?: Mode
  model?: string
  color?: string
  icon?: string
  prompt: string
  rules: Rule[]
  /** The rights use OpenCode 1 fields, which this plugin leaves alone. OpenCode ignores those once `permissions` exists. */
  legacy: boolean
}

export const COLOR = /^#[0-9a-fA-F]{6}$/
export const ICON = /^[a-z0-9-]{1,40}$/
/** The icon goes in a comment: OpenCode adds any field it does not know to what it sends to the model. */
const MARK = /^#[ \t]*agents-panel[ \t]+icon:[ \t]*([a-z0-9-]{1,40})[ \t]*(?:\n|$)/m
const markFor = (icon: string | undefined) => (icon ? `# agents-panel icon: ${icon}\n` : "")
/** The header without the icon's line, which must not go away with the field it stands next to. */
const unmark = (head: string) => ({ head: head.replace(MARK, ""), icon: MARK.exec(head)?.[1] })
const MODES = ["primary", "subagent", "all"]
const LEGACY = ["permission", "tools"]

interface Parts { head: string; body: string; eol: string; bom: string }
export function split(text: string): Parts {
  const bom = text.startsWith("\uFEFF") ? "\uFEFF" : ""
  const rest = text.slice(bom.length)
  const eol = /^[^\n]*\r\n/.test(rest) ? "\r\n" : "\n"
  const m = /^---[ \t]*\r?\n([\s\S]*?)(?:^|\r?\n)---[ \t]*(?:\r?\n|$)/m.exec(rest)
  if (!m || m.index !== 0) return { head: "", body: rest, eol, bom }
  return { head: m[1]!.replace(/\r\n/g, "\n"), body: rest.slice(m[0].length), eol, bom }
}

function open(head: string): Document {
  const doc = parseDocument(head)
  if (doc.errors.length > 0) throw new Error(doc.errors[0]!.message.split("\n")[0])
  if (doc.contents !== null && !isMap(doc.contents)) throw new Error("The header must be a list of fields")
  return doc
}
const str = (v: unknown) => (typeof v === "string" ? v : undefined)

export function parseAgent(text: string): Parsed {
  const { head, body } = split(text)
  const data = (open(head).toJS() ?? {}) as Record<string, unknown>
  const raw = data.model as { providerID?: unknown; model?: unknown; id?: unknown; variant?: unknown } | string | undefined
  let model = str(raw)
  if (raw && typeof raw === "object" && str(raw.providerID) && str(raw.model ?? raw.id)) model = `${raw.providerID}/${raw.model ?? raw.id}${str(raw.variant) ? `#${raw.variant}` : ""}`
  if (model && !model.includes("#") && str(data.variant)) model += `#${data.variant}`
  return {
    name: str(data.name),
    description: str(data.description),
    mode: MODES.includes(data.mode as string) ? (data.mode as Mode) : undefined,
    model,
    color: str(data.color),
    icon: unmark(head).icon,
    prompt: body.trim(),
    rules: Array.isArray(data.permissions) ? data.permissions.filter(isRule) : [],
    legacy: data.permissions === undefined && LEGACY.some((key) => data[key] !== undefined),
  }
}

/** Applies the form to a file. Unknown fields, comments and other rules keep their place. */
export function editAgent(text: string, fields: Fields, around: { before: Rule[]; after: Rule[] } = { before: [], after: [] }): string {
  const { head: marked, body, eol, bom } = split(text)
  const { head, icon: before } = unmark(marked)
  const doc = open(head)
  const now = parseAgent(text)
  let dirty = false
  const set = (key: string, value: string | null | undefined, current: string | undefined) => {
    if (value === undefined || (value ?? undefined) === current) return
    dirty = true
    if (value === null) doc.delete(key)
    else doc.set(key, value)
  }
  set("description", fields.description, now.description)
  set("mode", fields.mode, now.mode)
  if (fields.model !== undefined && (fields.model ?? undefined) !== now.model) {
    const [model, variant] = fields.model === null ? [null, undefined] : cut(fields.model)
    // OpenCode 1 files keep the variant in a field of its own.
    if (doc.has("variant")) {
      set("model", model, "\0")
      set("variant", variant ?? null, "\0")
    } else set("model", fields.model, "\0")
  }
  set("color", fields.color, now.color)

  const wanted = Object.entries(fields.rights ?? {}) as [Right, Effect][]
  if (wanted.length > 0 && !now.legacy) {
    const seq = doc.get("permissions", true)
    if (seq !== undefined && !isSeq(seq) && (seq as { value?: unknown }).value !== null) throw new Error("permissions must be a list")
    const items = isSeq(seq) ? seq.items : []
    const start: Entry<unknown>[] = items.map((source) => {
      const value = isMap(source) ? (source as YAMLMap).toJS(doc) : undefined
      return { source, rule: isRule(value) ? value : undefined }
    })
    let next = start
    for (const [right, effect] of wanted) next = setRight(next, right, effect, around.before, around.after)
    if (next.length !== start.length || next.some((e, i) => e !== start[i])) {
      dirty = true
      const nodes = next.map((e) => {
        if (!e.touched) return e.source
        if (!isMap(e.source)) return doc.createNode(e.rule)
        e.source.set("effect", e.rule!.effect)
        return e.source
      })
      if (nodes.length === 0) doc.delete("permissions")
      else if (isSeq(seq)) seq.items = nodes as typeof seq.items
      else doc.set("permissions", doc.createNode(next.map((e) => e.rule)))
    }
  }

  const promptChanged = fields.prompt !== undefined && fields.prompt.trim() !== now.prompt
  const icon = fields.icon === undefined ? before : (fields.icon ?? undefined)
  if (!dirty && !promptChanged && icon === before) return text
  // `doc.toString()` writes "{}" or "null" for an empty header.
  const fieldsText = !dirty ? head.replace(/\n$/, "") : isMap(doc.contents) && doc.contents.items.length > 0 ? doc.toString({ lineWidth: 0 }).replace(/\n$/, "") : ""
  const header = !dirty && icon === before ? marked.replace(/\n$/, "") : (markFor(icon) + fieldsText).replace(/\n$/, "")
  const written = promptChanged ? `\n${fields.prompt!.trim()}\n` : body.replace(/\r\n/g, "\n")
  return bom + `---\n${header}${header ? "\n" : ""}---\n${written}`.replace(/\n/g, eol)
}

export function cut(model: string): [model: string, variant: string | undefined] {
  const at = model.lastIndexOf("#")
  return at < 0 ? [model, undefined] : [model.slice(0, at), model.slice(at + 1) || undefined]
}

export function removeField(text: string, key: string): string {
  const { head: marked, body, eol, bom } = split(text)
  const { head, icon } = unmark(marked)
  const doc = open(head)
  if (!doc.has(key)) return text
  doc.delete(key)
  const header = isMap(doc.contents) && doc.contents.items.length > 0 ? doc.toString({ lineWidth: 0 }) : ""
  return bom + `---\n${markFor(icon)}${header}---\n`.replace(/\n/g, eol) + body
}

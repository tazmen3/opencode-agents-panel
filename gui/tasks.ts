/** What an agent answered, read from its session's newest messages. */
export interface StoredMessage {
  type: string
  time?: { created?: number; completed?: number }
  error?: { message?: string; type?: string } | string
  content?: { type: string; text?: string }[]
}
export interface StoredSession { outcome?: string; time: { created: number; busy?: number; idle?: number } }
export type TaskState = "running" | "waiting" | "done" | "stopped" | "failed"
export interface Outcome { state: TaskState; text: string; error?: string; cutOff?: boolean }

/** `messages` come newest first; `pending` counts the questions and permissions waiting for the person; `active` is whether the server runs it, once known. */
export function outcome(session: StoredSession, messages: readonly StoredMessage[], pending: number, active?: boolean): Outcome {
  const replies = messages.filter((m) => m.type === "assistant")
  const last = replies[0]?.error
  const words = (m: StoredMessage) => (m.content ?? []).filter((c) => c.type === "text").map((c) => c.text ?? "").join("\n").trim()
  const text = replies.map(words).find((t) => t) ?? ""
  const { busy, idle } = session.time
  // The server went away in the middle: nothing will ever end this run.
  if (active === false && busy !== undefined && (idle === undefined || busy > idle)) return { state: "stopped", text, cutOff: true }
  if (idle === undefined || (busy !== undefined && busy > idle)) return { state: pending > 0 ? "waiting" : "running", text }
  if (session.outcome === "interrupted") return { state: "stopped", text }
  if (session.outcome === "failed" || last) return { state: "failed", text, error: typeof last === "string" ? last : (last?.message ?? last?.type ?? "") }
  return { state: "done", text }
}

/** The request's first line, short enough for a session title. */
export function taskTitle(text: string, max = 60): string {
  const line = text.trim().split("\n")[0]!.trim().replace(/\s+/g, " ")
  const chars = [...line]
  return chars.length > max ? `${chars.slice(0, max - 1).join("").trimEnd()}…` : line
}

/** Markdown reduced to one line of words, for a preview. */
export function plain(markdown: string): string {
  return markdown
    .replace(/^\s*(```|~~~).*$/gm, "")
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, "")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|`)/g, "")
    .replace(/\s+/g, " ")
    .trim()
}

/** What a server's own list of plugins says of this one: still being read, there, or not there. */
export function presence(answer: { data?: unknown } | undefined): "loading" | "present" | "absent" | "unknown" {
  if (!Array.isArray(answer?.data)) return "unknown"
  // OpenCode has plugins of its own: an empty list means that it has not loaded them yet.
  if (!answer.data.length) return "loading"
  // A plugin that failed to load has no id, only the place it comes from.
  return answer.data.some((p) => p?.id === "agents-panel" || JSON.stringify(p?.source ?? "").includes("opencode-agents-panel")) ? "present" : "absent"
}

/** A server's name, fit to be shown. One added by address may be named after it, so whatever could sign someone in is left out. */
export function serverName(name: string | undefined): string {
  const bare = (name ?? "").trim()
  if (!bare.includes("://") && !bare.includes("@")) return bare
  const rest = bare.replace(/^.*?:\/\//, "")
  return rest.slice(rest.lastIndexOf("@") + 1).split(/[/?#]/)[0]!.trim()
}

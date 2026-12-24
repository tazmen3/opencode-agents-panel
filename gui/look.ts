/** How an agent is told from the others: an icon of OpenCode's own set, and a color. */
export const ICONS = [
  "models", "code-slash", "terminal", "checklist", "pencil-line", "eye", "magnifying-glass", "flask",
  "shield", "brain", "cube", "globe", "file-document", "graduation-cap", "server", "speech-bubble",
] as const
export type AgentIcon = (typeof ICONS)[number]
export const DEFAULT_ICON: AgentIcon = "models"
/** OpenCode's own agents have no file to hold a choice, so theirs is fixed. */
export const BUILT_IN_LOOK: Record<string, { icon: AgentIcon; color: string }> = {
  build: { icon: "code-slash", color: "#f0883e" },
  plan: { icon: "checklist", color: "#a371f7" },
  general: { icon: "cube", color: "#2dbdb6" },
  explore: { icon: "magnifying-glass", color: "#db61a2" },
}

const HEX = /^#[0-9a-f]{6}/i
export interface Look { icon: AgentIcon; color?: string }
/** What was chosen first, then what OpenCode's own agents get, then the icon of any agent. */
export function lookOf(id: string, agent?: { icon?: string; color?: string }): Look {
  const own = Object.hasOwn(BUILT_IN_LOOK, id) ? BUILT_IN_LOOK[id] : undefined
  const color = agent?.color && HEX.test(agent.color) ? agent.color : own?.color
  return { icon: ICONS.find((i) => i === agent?.icon) ?? own?.icon ?? DEFAULT_ICON, ...(color ? { color } : {}) }
}

type Rgb = [number, number, number]
const rgb = (hex: string): Rgb => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16)) as Rgb
const hex = (c: Rgb) => `#${c.map((v) => Math.round(v).toString(16).padStart(2, "0")).join("")}`
const mix = (a: Rgb, b: Rgb, part: number) => a.map((v, i) => v + (b[i]! - v) * part) as Rgb
const light = (c: Rgb) => {
  const [r, g, b] = c.map((v) => (v / 255 <= 0.04045 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4)) as Rgb
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}
export function contrast(a: string, b: string): number {
  const [x, y] = [light(rgb(a)), light(rgb(b))]
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05)
}

/** The same color, as much darker or lighter as it takes to be seen on `background`: for the thin strokes of an icon, for a line, and for the tile under the icon. */
export function shown(color: string, background: string): { ink: string; line: string; tile: string } {
  const paper = rgb(background)
  const bright = light(paper) > 0.18
  const tile = hex(mix(paper, rgb(color), bright ? 0.16 : 0.24))
  const end: Rgb = bright ? [0, 0, 0] : [255, 255, 255]
  const until = (wanted: number, on: string) => {
    for (let part = 0; ; part += 0.04) {
      const c = hex(mix(rgb(color), end, Math.min(part, 1)))
      if (part >= 1 || contrast(c, on) >= wanted) return c
    }
  }
  return { ink: until(4.5, tile), line: until(3, hex(paper)), tile }
}

// node install.mjs: copies the plugin into OpenCode's global folder. It changes no configuration file and no agent.
import { execFileSync } from "node:child_process"
import { cpSync, mkdirSync, rmSync } from "node:fs"
import { homedir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"

const here = dirname(fileURLToPath(import.meta.url))
const say = (en, fr) => (Intl.DateTimeFormat().resolvedOptions().locale.startsWith("fr") ? fr : en)
let version = ""
try {
  version = execFileSync("dpkg-query", ["-W", "-f=${Version}", "opencode"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] })
} catch {}
const [major = 0, minor = 0] = version.split(".").map(Number)
// Only Debian packages tell us their version.
if (!process.argv.includes("--force") && version && (major < 2 || (major === 2 && minor < 6))) {
  console.error(say(`OpenCode ${version}: version 2.6 or later is required. Update OpenCode, then try again.`, `OpenCode ${version} : il faut la 2.6 ou plus. Mets à jour OpenCode, puis relance.`))
  process.exit(1)
}
const config = process.env.OPENCODE_CONFIG_DIR || join(process.env.XDG_CONFIG_HOME || join(homedir(), ".config"), "opencode")
const target = join(config, "plugins", "opencode-agents-panel")
mkdirSync(target, { recursive: true })
for (const part of ["dist", "gui", "package.json"]) {
  rmSync(join(target, part), { recursive: true, force: true })
  cpSync(join(here, part), join(target, part), { recursive: true, filter: (f) => !f.endsWith("tsconfig.json") })
}
console.log(say(`Plugin installed: ${target}`, `Plugin installé : ${target}`))
console.log(say("Restart OpenCode and enable the “Agents Panel” plugin.", "Redémarre OpenCode et active le plugin « Agents Panel »."))

import { execFile } from "node:child_process"
import { manifestAgent, type ManifestAgent } from "./herdr"

const agents = {
  kilo: "kilo",
  kilo2: "kilo",
  "kilo2.exe": "kilo",
  kilocode: "kilo",
  pi: "pi",
  claude: "claude",
  "claude-code": "claude",
  codex: "codex",
  opencode: "opencode",
} as const
export type Agent = (typeof agents)[keyof typeof agents] | ManifestAgent

function identity(command: string) {
  const [exe = "", entry = ""] = command.split(/\s+/, 2)
  const name = exe.split("/").at(-1)?.toLowerCase() ?? ""
  if (Object.hasOwn(agents, name)) return agents[name as keyof typeof agents]
  if (name !== "node" && name !== "bun" && !name.startsWith("python")) return manifestAgent(name)
  const script =
    entry
      .split("/")
      .at(-1)
      ?.replace(/\.[cm]?js$/, "") ?? ""
  if (Object.hasOwn(agents, script)) return agents[script as keyof typeof agents]
  if (/\/@(?:earendil-works|mariozechner)\/pi-coding-agent\/dist\/(?:bundle\/)?cli\.[cm]?js$/.test(entry)) return "pi"
  if (entry.endsWith("/packages/kilo-cli/src/index.ts")) return "kilo"
  return manifestAgent(script)
}

export function foreground(output: string, pids: number[]) {
  const groups = new Map<number, number>()
  const jobs = new Map<number, { pid: number; agent: Agent }>()
  for (const line of output.split("\n")) {
    const row = /^\s*(\d+)\s+(\d+)\s+(-?\d+)\s+(\S+)\s+(.*)$/.exec(line)
    if (!row) continue
    const pid = Number(row[1])
    const group = Number(row[2])
    const foreground = Number(row[3])
    if (foreground <= 0) continue
    groups.set(pid, foreground)
    if (group !== foreground || /^[TZ]/.test(row[4]!)) continue
    const agent = identity(row[5]!)
    if (agent && (!jobs.has(group) || pid === group)) jobs.set(group, { pid, agent })
  }
  return new Map(
    pids.flatMap((pid) => {
      const group = groups.get(pid)
      return group === undefined ? [] : [[pid, jobs.get(group) ?? null] as const]
    }),
  )
}

export const nativeForeground = process.platform === "darwin" || process.platform === "linux"

type Probe = { kind: "ready"; jobs: ReturnType<typeof foreground> } | { kind: "unavailable" | "retry" }

export function sampleForeground(pids: number[], executable = "/bin/ps") {
  // One bounded process snapshot for all observed PTYs. Never infer foreground from a recent child or from output alone.
  return new Promise<Probe>((resolve) => {
    execFile(
      executable,
      ["-axww", "-o", "pid=,pgid=,tpgid=,stat=,command="],
      {
        timeout: 1_000,
        maxBuffer: 8 * 1024 * 1024,
      },
      (error, output) => {
        if (!error) return resolve({ kind: "ready", jobs: foreground(output, pids) })
        const retry = error.killed || error.code === "ERR_CHILD_PROCESS_STDIO_MAXBUFFER"
        resolve({ kind: retry ? "retry" : "unavailable" })
      },
    )
  })
}

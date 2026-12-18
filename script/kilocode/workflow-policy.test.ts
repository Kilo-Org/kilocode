import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"

const workflows = new URL("../../.github/workflows/", import.meta.url)
const actions = new URL("../../.github/actions/", import.meta.url)
const checkout = "useblacksmith/checkout@41cdeedae8edb2e684ba22896a5fd2a3cb85db6b"
const blacksmithRunner = /^blacksmith-[a-z0-9-]+$/
const localAction = /^[.$]\/(\.github\/actions\/.+)$/

const hostedRunners: Record<string, { label: string; reason: string }> = {
  "kilo-v2-publish.yml:publish": {
    label: "ubuntu-24.04",
    reason: "npm OIDC trusted publishing requires GitHub-hosted runners",
  },
  "kilo-v2-publish.yml:publish-client": {
    label: "ubuntu-24.04",
    reason: "npm OIDC trusted publishing requires GitHub-hosted runners",
  },
  "kilo-v2-publish.yml:publish-vscode": {
    label: "ubuntu-24.04",
    reason: "VS Code Marketplace OIDC trusted publishing requires GitHub-hosted runners",
  },
  "kilo-v2-publish.yml:oidc-check": {
    label: "ubuntu-24.04",
    reason: "VS Code Marketplace OIDC trusted publishing requires GitHub-hosted runners",
  },
  "kilo-v2-publish.yml:smoke:darwin-x64": {
    label: "macos-15-intel",
    reason: "No native Intel macOS runner on Blacksmith",
  },
  "native-key-custody.yml:proof:arm64": {
    label: "windows-11-arm",
    reason: "No native Windows ARM64 runner on Blacksmith",
  },
}

type Permissions = Record<string, string> | "read-all" | "write-all"
type Step = { uses?: string; with?: { lfs?: boolean | string; filter?: string }; env?: Record<string, string> }
type Action = { using: string; steps?: Step[] }
type Settings = { host?: string }
type Include = { target?: string; host?: string; settings?: Settings }
type Matrix = { include?: Include[]; host?: string[]; settings?: Settings[] | string }
type Job = {
  "runs-on"?: string
  uses?: string
  permissions?: Permissions
  strategy?: { matrix?: Matrix }
  steps?: Step[]
}
type Workflow = { permissions?: Permissions; env?: Record<string, string>; jobs: Record<string, Job> }

function settingsRows(settings: Matrix["settings"]): Settings[] {
  if (Array.isArray(settings)) return settings
  const branches = /^\$\{\{ fromJSON\(inputs\.release_gate && '(\[.*\])' \|\| '(\[.*\])'\) \}\}$/.exec(settings ?? "")
  if (!branches) return []
  return [...(JSON.parse(branches[1]) as Settings[]), ...(JSON.parse(branches[2]) as Settings[])]
}

function runnerRows(job: Job, location: string): { location: string; label?: string }[] {
  const matrix = job.strategy?.matrix
  switch (job["runs-on"]) {
    case "${{ matrix.settings.host }}": {
      const rows = settingsRows(matrix?.settings)
      if (!rows.length) return []
      const overrides = (matrix?.include ?? []).flatMap((row) => (row.settings ? [row.settings] : []))
      return [...rows, ...overrides].map(({ host }) => ({ location, label: host }))
    }
    case "${{ matrix.host }}":
      return [
        ...(matrix?.host ?? []).map((label) => ({ location, label })),
        ...(matrix?.include ?? []).map(({ target, host }) => ({ location: `${location}:${target}`, label: host })),
      ]
    default:
      return [{ location, label: job["runs-on"] }]
  }
}

function privilegedJob(workflow: Workflow, job: Job) {
  const permissions = job.permissions ?? workflow.permissions
  const writes = permissions === "write-all" || Object.values(permissions ?? {}).includes("write")
  const secrets = /\$\{\{[^}]*\bsecrets\s*(?:\.|\[)/i.test(JSON.stringify([workflow.env, job]))
  return writes || secrets
}

test("active workflows use the approved runners and isolate privileged jobs from Blacksmith caches", () => {
  const manifests = readdirSync(actions, { recursive: true })
    .filter((file) => /(^|\/)action\.ya?ml$/.test(file))
    .toSorted()
  const localActions = new Map(
    manifests.map((file) => {
      const { runs } = Bun.YAML.parse(readFileSync(new URL(file, actions), "utf8")) as { runs: Action }
      return [`.github/actions/${file.replace(/\/action\.ya?ml$/, "")}`, runs] as const
    }),
  )
  const violations: string[] = []
  function inspect(steps: Step[] | undefined, location: string, privileged: boolean, visited = new Set<string>()) {
    for (const { uses = "", with: inputs, env } of steps ?? []) {
      if (/^(?:actions|useblacksmith)\/checkout@/i.test(uses) && uses !== checkout) {
        violations.push(`${location}: unapproved checkout ${uses}`)
      }
      if (uses === checkout && privileged && env?.BLACKSMITH_VM_ID !== "") {
        violations.push(`${location}: privileged checkout must disable the Git mirror`)
      }
      if (uses === checkout && String(inputs?.lfs).toLowerCase() === "true" && inputs?.filter === "blob:none") {
        violations.push(`${location}: checkout must not combine LFS with a blob filter`)
      }
      if (privileged && /^useblacksmith\/stickydisk@/i.test(uses)) {
        violations.push(`${location}: privileged job must not mount a sticky disk`)
      }
      if (!/^[.$]\//.test(uses)) continue
      const actionPath = localAction.exec(uses)?.[1] ?? ""
      const action = localActions.get(actionPath)
      if (!action) violations.push(`${location}: unknown local action ${uses}`)
      else if (action.using === "composite" && !visited.has(actionPath)) {
        visited.add(actionPath)
        inspect(action.steps, location, privileged, visited)
      }
    }
  }
  const workflowFiles = readdirSync(workflows)
    .filter((name) => /\.ya?ml$/.test(name))
    .toSorted()
  for (const file of workflowFiles) {
    const workflow = Bun.YAML.parse(readFileSync(new URL(file, workflows), "utf8")) as Workflow
    for (const [name, job] of Object.entries(workflow.jobs)) {
      const location = `${file}:${name}`
      inspect(job.steps, location, privilegedJob(workflow, job))
      if (job.uses && job["runs-on"] === undefined) continue
      const rows = runnerRows(job, location)
      if (!rows.length) violations.push(`${location}: no auditable matrix runners`)
      for (const { location, label } of rows) {
        if (typeof label !== "string" || (!blacksmithRunner.test(label) && hostedRunners[location]?.label !== label)) {
          violations.push(`${location}: unapproved runner ${JSON.stringify(label)}`)
        }
      }
    }
  }
  for (const [location, action] of localActions) {
    if (action.using === "composite") inspect(action.steps, location, false)
  }
  expect(violations).toEqual([])
})

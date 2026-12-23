// kilocode_change - new file
import { expect, test } from "bun:test"
import { readdirSync, readFileSync } from "node:fs"

const workflows = new URL("../../.github/workflows/", import.meta.url)
const actions = new URL("../../.github/actions/", import.meta.url)
const yamlFile = /\.ya?ml$/
const manifestFile = /(?:^|\/)action\.ya?ml$/
const blacksmith = /^blacksmith-[a-z0-9-]+$/

type Step = { id?: string; uses?: string; run?: string; with?: Record<string, unknown> }
type MatrixRow = { runner: string; system?: string; target?: string; arch?: string }
type Job = {
  "runs-on"?: string
  uses?: string
  needs?: string[]
  if?: string
  outputs?: Record<string, string>
  strategy?: { matrix?: { include?: MatrixRow[]; settings?: string } }
  steps?: Step[]
}

// Blacksmith has no native Intel Mac or Windows Arm runners. Match the exact matrix leg.
const hosted: Record<string, string> = {
  "nix-hashes.yml:compute-hash:x86_64-darwin": "macos-15-intel",
  "publish.yml:validate-cli-unix:darwin-x64": "macos-15-intel",
  "validate-cli-smoke.yml:smoke:darwin-x64": "macos-15-intel",
  "publish.yml:validate-cli-windows:arm64": "windows-11-arm",
  "native-key-custody.yml:proof:windows-arm64": "windows-11-arm",
  // Temporary exception: org IP allowlist static egress.
  "docs-build.yml:publish": "ubuntu-24.04-8core-x64",
  "publish.yml:release-push": "ubuntu-24.04-8core-x64",
  "publish.yml:publish-build": "ubuntu-24.04-8core-x64",
  "publish.yml:publish": "ubuntu-24.04-8core-x64",
  "publish.yml:package-managers": "ubuntu-24.04-8core-x64",
  "publish.yml:jetbrains-pin": "ubuntu-24.04-8core-x64",
  // VS Code Marketplace OIDC trusted publishing requires GitHub-hosted runners.
  "publish.yml:oidc-check": "ubuntu-24.04",
}

function unitMatrixHosts(jobs: Record<string, Job>): string[] {
  const { outputs, steps } = jobs.changes
  if (outputs?.settings !== "${{ steps.matrix.outputs.settings }}") return []
  return (steps?.find((step) => step.id === "matrix")?.run ?? "")
    .split("\n")
    .filter((line) => line.includes("settings="))
    .flatMap((line) => {
      const json = /^\s*echo 'settings=(\[.*\])' >> "\$GITHUB_OUTPUT"\s*$/.exec(line)?.[1]
      if (!json) return [line]
      return (JSON.parse(json) as { host: string }[]).map((row) => row.host)
    })
}

test("active workflows use Blacksmith and avoid upstream checkout in jobs and local actions", () => {
  const violations: string[] = []
  const manifests = readdirSync(actions, { recursive: true }).filter((file) => manifestFile.test(file)).toSorted()
  const local = new Set(manifests.map((file) => `.github/actions/${file.replace(/\/action\.ya?ml$/, "")}`))
  const reusable = new Set(
    readdirSync(workflows)
      .filter((file) => yamlFile.test(file))
      .map((file) => `.github/workflows/${file}`),
  )
  const inspectSteps = (location: string, steps?: Step[]) => {
    const checkoutRoots = new Set<string>()
    for (const { uses = "", with: options } of steps ?? []) {
      if (/^actions\/checkout(?:@|$)/i.test(uses)) violations.push(`${location} uses ${uses}`)
      if (
        uses.startsWith("useblacksmith/checkout@") &&
        typeof options?.path === "string" &&
        (options.repository === undefined || options.repository === "Kilo-Org/kilocode")
      ) {
        checkoutRoots.add(`${options.path}/`)
      }
      if (/^(?:\.\/)?\.github\/workflows\/.+\.ya?ml$/.test(uses)) {
        const target = uses.replace(/^\.\//, "")
        if (!reusable.has(target)) violations.push(`${location} has unresolved local workflow ${uses}`)
        continue
      }
      if (/^(?:[.$]\/|\.github\/actions\/)/.test(uses)) {
        const match = /^(?:\.\/(.+\/)?|\$\/)(\.github\/actions\/.+)$/.exec(uses)
        if (!match || !local.has(match[2]) || (match[1] && !checkoutRoots.has(match[1]))) {
          violations.push(`${location} has unresolved local action ${uses}`)
        }
      }
    }
  }
  const inspectRunner = (location: string, runner?: string) => {
    if (typeof runner !== "string" || (!blacksmith.test(runner) && hosted[location] !== runner)) {
      violations.push(`${location} runs-on: ${JSON.stringify(runner)}`)
    }
  }
  for (const file of readdirSync(workflows).filter((name) => yamlFile.test(name)).toSorted()) {
    const { jobs } = Bun.YAML.parse(readFileSync(new URL(file, workflows), "utf8")) as { jobs: Record<string, Job> }
    for (const [name, job] of Object.entries(jobs)) {
      const location = `${file}:${name}`
      inspectSteps(location, job.steps)
      const runner = job["runs-on"]
      if (job.uses && runner === undefined) continue
      if (runner === "${{ matrix.runner }}") {
        const rows = job.strategy?.matrix?.include ?? []
        if (!rows.length) violations.push(`${location} has no explicit runner matrix`)
        for (const row of rows) inspectRunner(`${location}:${row.system ?? row.target ?? row.arch}`, row.runner)
      } else if (
        location === "test.yml:unit" &&
        runner === "${{ matrix.settings.host }}" &&
        job.strategy?.matrix?.settings === "${{ fromJSON(needs.changes.outputs.settings) }}"
      ) {
        const hosts = unitMatrixHosts(jobs)
        if (!hosts.length) violations.push(`${location} has no explicit unit hosts`)
        for (const host of hosts) inspectRunner(location, host)
      } else {
        const pair = /^\$\{\{ matrix\.language == 'swift' && '([^']+)' \|\| '([^']+)' \}\}$/.exec(runner ?? "")
        if (pair && location === "codeql.yml:analyze") {
          inspectRunner(location, pair[1])
          inspectRunner(location, pair[2])
        } else inspectRunner(location, runner)
      }
    }
  }
  for (const file of manifests) {
    const { runs } = Bun.YAML.parse(readFileSync(new URL(file, actions), "utf8")) as {
      runs: { using: string; steps?: Step[] }
    }
    if (runs.using === "composite") inspectSteps(`.github/actions/${file}`, runs.steps)
  }
  expect(violations).toEqual([])
})

test("docs publishing is keyless and confined to the publish job", () => {
  const docs = readFileSync(new URL("docs-build.yml", workflows), "utf8")
  const { on, permissions, concurrency, jobs } = Bun.YAML.parse(docs) as {
    on: { push?: { paths?: string[] }; pull_request?: { paths?: string[] } }
    permissions: Record<string, string>
    concurrency: { group?: string; queue?: string; "cancel-in-progress"?: boolean }
    jobs: Record<
      string,
      {
        if?: string
        concurrency?: unknown
        "runs-on"?: string
        permissions?: Record<string, string>
        steps?: Step[]
      }
    >
  }
  const tokenJobs = Object.entries(jobs)
    .filter(([, job]) => "id-token" in (job.permissions ?? {}))
    .map(([name]) => name)
  expect(tokenJobs).toEqual(["publish"])
  // Only the publish job may hold id-token; the workflow itself keeps read-only contents.
  expect(permissions).toEqual({ contents: "read" })
  expect(jobs.publish.permissions).toEqual({ contents: "read", "id-token": "write" })
  // A stored Vercel credential would bypass the OIDC policy and never expire.
  expect(docs).not.toMatch(/secrets\.VERCEL_/)
  expect(jobs.publish["runs-on"]).toBe("ubuntu-24.04-8core-x64")
  // The exchanged token reaches the CLI through the environment, never argv.
  for (const step of jobs.publish.steps ?? []) expect(step.run ?? "").not.toMatch(/--token\b/)
  const exchange = jobs.publish.steps?.find((step) => step.uses === "./.github/actions/vercel-oidc-token")
  expect(exchange?.with?.["policy-id"]).toMatch(/^pol_[A-Za-z0-9][A-Za-z0-9-]{7,79}$/)
  // Vercel must not build main from its Git integration; the workflow is the only publisher.
  expect(JSON.parse(readFileSync(new URL("../../packages/kilo-docs/vercel.json", import.meta.url), "utf8"))).toEqual({
    git: { deploymentEnabled: { main: false } },
  })
  // One production publish at a time, and a pull request run must never queue behind or evict a
  // pending production publish: only main pushes and dispatches share the production group.
  expect(concurrency.group).toContain("'production-vercel-docs'")
  expect(concurrency.group).toContain("format('docs-build-{0}', github.run_id)")
  expect(concurrency.queue).toBe("max")
  expect(concurrency["cancel-in-progress"]).toBe(false)
  expect(jobs.publish.concurrency).toBeUndefined()
  // A re-run of a failed publish is allowed; the revision gate still skips superseded commits.
  expect(jobs.publish.if).not.toContain("run_attempt")
  // Root build inputs change the deployed site, so they must trigger and supersede a publish.
  for (const input of ["package.json", "bun.lock", "turbo.json"]) {
    expect(on.push?.paths).toContain(input)
    expect(on.pull_request?.paths).toContain(input)
  }
  const revision = jobs.publish.steps?.find((step) => step.id === "revision")?.run ?? ""
  expect(revision).toContain("package.json bun.lock turbo.json")
})

test("VS Code pilot verification gates publication and audits published releases", () => {
  const publish = Bun.YAML.parse(readFileSync(new URL("publish.yml", workflows), "utf8")) as {
    jobs: Record<string, Job>
  }
  expect(publish.jobs["validate-vscode-pilot"]?.uses).toBe("./.github/workflows/validate-vscode-pilot.yml")
  expect(publish.jobs["validate-vscode-pilot"]?.needs).toEqual(
    expect.arrayContaining(["release-draft", "build-vscode"]),
  )
  for (const name of ["release-push", "release-assets", "notify-approval"]) {
    expect(publish.jobs[name]?.needs).toContain("validate-vscode-pilot")
  }

  const smoke = Bun.YAML.parse(readFileSync(new URL("validate-cli-smoke.yml", workflows), "utf8")) as {
    on: { workflow_dispatch?: { inputs?: Record<string, unknown> } }
    jobs: Record<string, Job>
  }
  expect(smoke.on.workflow_dispatch?.inputs?.release_tag).toBeDefined()
  expect(smoke.jobs["vscode-pilot"]?.uses).toBe("./.github/workflows/validate-vscode-pilot.yml")

  const gate = Bun.YAML.parse(readFileSync(new URL("validate-vscode-pilot.yml", workflows), "utf8")) as {
    on: { workflow_call?: unknown; release?: { types?: string[] } }
    permissions?: Record<string, string>
    jobs: Record<string, Job>
  }
  expect(gate.on.workflow_call).toBeDefined()
  expect(gate.on.release?.types).toEqual(["published"])
  expect(gate.permissions).toEqual({ contents: "read" })
  expect(gate.jobs.verify?.["runs-on"]).toBe("blacksmith-4vcpu-windows-2025")
  const runs = (gate.jobs.verify?.steps ?? []).map((step) => step.run ?? "").join("\n")
  expect(runs).toContain("verify-vscode-release.ts")
  expect(runs).toContain("--target win32-x64")
  expect(runs).toContain("release download")
})

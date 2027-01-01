import { existsSync } from "node:fs"
import { mkdir } from "node:fs/promises"
import { dirname, join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import { MANAGED_POLICY_CONTEXT_TOKENS } from "../src/managed-policy/context"
import {
  buildManagedPolicyManifest,
  buildManagedPolicyManifestDocument,
  checkManagedPolicyManifest,
  diffManagedPolicyManifest,
  managedPolicyJsonSchema,
  manifestLegacyContentDigest,
  type ManagedPolicyManifest,
} from "../src/managed-policy/manifest"
import { V1_SOURCE } from "../src/managed-policy/revision"
import type { ChatScenario, CloudHistoryScenario, UiScenario } from "../src/managed-policy/scenarios/types"

const packageRoot = resolve(import.meta.dir, "..")
const manifestPath = join(packageRoot, "manifest", "managed-policy.v1.json")
const baselinePath = join(packageRoot, "manifest", "managed-policy-baseline.v1.json")
const schemaPath = join(packageRoot, "schema", "managed-policy-manifest.v1.json")

function usage() {
  console.error(`Usage: bun script/managed-policy.ts [--write | --check | --snapshot <v1-dir> | --compare <v1-dir>]`)
  process.exit(2)
}

async function writeJsonFile(file: string, value: unknown) {
  await mkdir(dirname(file), { recursive: true })
  await Bun.write(file, `${JSON.stringify(value, null, 2)}\n`)
}

async function readJsonFile(file: string): Promise<unknown> {
  return JSON.parse(await Bun.file(file).text())
}

type V1Catalog = {
  chat: ChatScenario[]
  ui: UiScenario[]
  reload: readonly { id: string; title: string }[]
  history: CloudHistoryScenario[]
  selectors: readonly string[]
}

async function loadV1Catalog(sourceDir: string): Promise<V1Catalog> {
  const candidates = [
    join(sourceDir, "scenarios.ts"),
    join(sourceDir, "packages", "kilo-e2e", "src", "managed-policy", "scenarios.ts"),
  ]
  const path = candidates.find((candidate) => existsSync(candidate))
  if (!path) throw new Error(`No v1 managed-policy scenarios found under ${sourceDir}`)
  const module = (await import(pathToFileURL(path).href)) as Record<string, unknown>
  if (
    typeof module.buildChatScenarios !== "function" ||
    typeof module.buildUiScenarios !== "function" ||
    !Array.isArray(module.cloudHistoryScenarios) ||
    !Array.isArray(module.reload) ||
    !Array.isArray(module.ZSH_SCENARIO_SELECTORS)
  ) {
    throw new Error(`Invalid v1 managed-policy scenarios module at ${path}`)
  }
  return {
    chat: (module.buildChatScenarios as (context: typeof MANAGED_POLICY_CONTEXT_TOKENS) => ChatScenario[])(
      MANAGED_POLICY_CONTEXT_TOKENS,
    ),
    ui: (module.buildUiScenarios as () => UiScenario[])(),
    reload: module.reload as readonly { id: string; title: string }[],
    history: module.cloudHistoryScenarios as CloudHistoryScenario[],
    selectors: module.ZSH_SCENARIO_SELECTORS as readonly string[],
  }
}

function v1Manifest(catalog: V1Catalog): ManagedPolicyManifest {
  return buildManagedPolicyManifestDocument({
    chat: catalog.chat,
    ui: catalog.ui,
    reload: catalog.reload,
    history: catalog.history,
    selectors: catalog.selectors,
    source: V1_SOURCE,
  })
}

async function writeCommand() {
  const manifest = buildManagedPolicyManifest()
  await writeJsonFile(manifestPath, manifest)
  await writeJsonFile(schemaPath, managedPolicyJsonSchema())
  console.log(
    `Wrote manifest ${manifest.cases.length} cases, ${manifest.zsh.ids.length} zsh IDs, digest ${manifest.digest}`,
  )
}

async function snapshotCommand(sourceDir: string) {
  const baseline = v1Manifest(await loadV1Catalog(sourceDir))
  await writeJsonFile(baselinePath, baseline)
  console.log(
    `Wrote v1 baseline for ${baseline.source.recordedRevision}: ${baseline.cases.length} cases, ${baseline.zsh.ids.length} zsh IDs, digest ${baseline.digest}`,
  )
}

async function compareCommand(sourceDir: string) {
  const source = v1Manifest(await loadV1Catalog(sourceDir))
  const current = buildManagedPolicyManifest()
  const diff = diffManagedPolicyManifest(current, source)
  const legacyDigest = manifestLegacyContentDigest(current)
  if (diff.missing.length) console.log(`missing from port: ${diff.missing.join(", ")}`)
  if (diff.unexpected.length) console.log(`not in v1 source: ${diff.unexpected.join(", ")}`)
  if (diff.changed.length) console.log(`changed vs v1 source: ${diff.changed.join(", ")}`)
  if (legacyDigest !== source.digest) console.log(`digest differs: port ${legacyDigest}, v1 ${source.digest}`)
  if (diff.missing.length || diff.unexpected.length || diff.changed.length || legacyDigest !== source.digest) {
    process.exit(1)
  }
  console.log(`Catalog matches v1 source content (${source.cases.length} cases, ${source.zsh.ids.length} zsh IDs)`)
}

async function checkCommand() {
  const read = async (file: string) => {
    if (!existsSync(file)) return { missing: true, value: undefined }
    return { missing: false, value: await readJsonFile(file) }
  }
  const manifest = await read(manifestPath)
  const baseline = await read(baselinePath)
  const schema = await read(schemaPath)
  if (manifest.missing) {
    console.error(`invalid: missing ${manifestPath}`)
    process.exit(1)
  }
  if (baseline.missing) {
    console.error(`invalid: missing ${baselinePath}`)
    process.exit(1)
  }
  const issues = checkManagedPolicyManifest({
    manifest: manifest.value,
    baseline: baseline.value,
    schema: schema.missing ? undefined : schema.value,
    current: buildManagedPolicyManifest(),
  })
  if (schema.missing) issues.push({ code: "schema", message: `Missing JSON Schema at ${schemaPath}` })
  if (!issues.length) {
    console.log("Managed policy manifest, schema, and v1 baseline are current")
    return
  }
  for (const issue of issues) console.error(`${issue.code}: ${issue.message}`)
  process.exit(1)
}

const [command, argument, ...extra] = process.argv.slice(2)
if (!command || command === "--write" || command === "--check") {
  if (argument !== undefined || extra.length) usage()
  if (command === "--check") await checkCommand()
  else await writeCommand()
} else if ((command === "--snapshot" || command === "--compare") && argument && !extra.length) {
  if (command === "--snapshot") await snapshotCommand(resolve(argument))
  else await compareCommand(resolve(argument))
} else usage()

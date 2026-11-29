import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import { dirname, resolve } from "node:path"
import test from "node:test"
import { fileURLToPath } from "node:url"

import { readScopeList } from "./github-secrets-export.mjs"

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..")
const WORKFLOW = readFileSync(resolve(ROOT, ".github/workflows/step1-export-github-secrets.yml"), "utf8")
const LIST = readScopeList(readFileSync(resolve(ROOT, "script/github-secret-scopes.json"), "utf8"))

// Keys a job sets for control, not for copying.
const CONTROL = new Set([
  "STEP1_WRITER_TOKEN",
  "SCOPE_LIST",
  "SCOPE_REPOSITORY_ID",
  "SCOPE_ENVIRONMENT",
  "SCOPE_ENVIRONMENT_ID",
  "COPY_ORG",
])

function jobBlocks(text) {
  const start = text.indexOf("\njobs:\n")
  assert.notEqual(start, -1, "the workflow has a jobs section")
  const body = text.slice(start + "\njobs:\n".length)
  const blocks = []
  for (const chunk of body.split(/^  (?=[a-z0-9-]+:$)/m)) {
    const name = chunk.match(/^([a-z0-9-]+):\n/)?.[1]
    if (name) blocks.push({ name, text: chunk })
  }
  return blocks
}

function secretEnvKeys(block) {
  const keys = []
  for (const match of block.matchAll(/^ {10}([A-Za-z0-9_]+): \$\{\{ secrets\.([A-Za-z0-9_]+) \}\}$/gm)) {
    // Both sides of `NAME: ${{ secrets.NAME }}` agree; the debug guard's two keys are the exception
    // (they read the runner's own debug secrets, not a copy target).
    if (match[1] !== "STEP_DEBUG_SECRET" && match[1] !== "RUNNER_DEBUG_SECRET") {
      assert.equal(match[1], match[2], `${match[1]} passes secrets.${match[2]}`)
    }
    keys.push(match[1])
  }
  return keys
}

const JOBS = jobBlocks(WORKFLOW)

test("every node command in the workflow names a file in this repository", () => {
  const commands = [...WORKFLOW.matchAll(/^\s+node (\S+)\s*$/gm)].map((match) => match[1])
  assert.equal(commands.length > 0, true, "the workflow runs at least one node command")
  for (const command of commands) {
    assert.equal(existsSync(resolve(ROOT, command)), true, `${command} exists in the repository`)
  }
})

test("every job passes exactly its committed list and nothing else", () => {
  assert.equal(JOBS.length > 0, true)
  for (const job of JOBS) {
    const environment = job.text.match(/^ {10}SCOPE_ENVIRONMENT: (.+)$/m)?.[1]?.trim() ?? null
    const committed =
      environment === null
        ? job.text.includes("COPY_ORG: 'true'")
          ? [...LIST.repository, ...LIST.org]
          : LIST.repository
        : LIST.environments[environment.replaceAll("'", "")]
    assert.notEqual(committed, undefined, `${job.name} names a committed environment`)
    const copied = secretEnvKeys(job.text)
      .filter((key) => !CONTROL.has(key) && key !== "STEP_DEBUG_SECRET" && key !== "RUNNER_DEBUG_SECRET")
      .sort()
    assert.deepEqual(copied, [...committed].sort(), `${job.name} passes exactly its list`)
  }
})

test("every committed environment with a name has a job, and every job maps to one", () => {
  const jobEnvironments = JOBS.map((job) => job.text.match(/^ {10}SCOPE_ENVIRONMENT: (.+)$/m)?.[1]?.trim())
    .filter(Boolean)
    .map((value) => value.replaceAll("'", ""))
  for (const [environment, names] of Object.entries(LIST.environments)) {
    if (names.length === 0) {
      assert.equal(jobEnvironments.includes(environment), false, `${environment} has no name and no job`)
    } else {
      assert.equal(jobEnvironments.includes(environment), true, `${environment} has a job`)
    }
  }
  for (const environment of jobEnvironments) {
    assert.notEqual(LIST.environments[environment], undefined, `${environment} is a committed environment`)
  }
})

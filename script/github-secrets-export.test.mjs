import assert from "node:assert/strict"
import { execFileSync } from "node:child_process"
import { chmodSync, mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { dirname, join } from "node:path"
import { fileURLToPath } from "node:url"
import test from "node:test"

import { INFISICAL_ENVIRONMENT } from "./infisical-writer.mjs"
import {
  ORG_FOLDER,
  PREFIX_INCLUDE,
  SCOPE_ROOT,
  checkScopes,
  exclusionReason,
  exportScope,
  namesFor,
  orgPath,
  readScopeList,
  scopePath,
} from "./github-secrets-export.mjs"

const PROJECT_ID = "8cf601df-1c5a-4c8f-9e21-7e9af6728b06" // EU project "kilo"
const REPOSITORY_ID = "946087422"
const ENVIRONMENT_ID = "28584507736"
const TOKEN = "writer-token"
const SCOPE_PATH = `/migration-temp/ci/repo-${REPOSITORY_ID}-repo`
const ENV_PATH = `/migration-temp/ci/repo-${REPOSITORY_ID}-env-${ENVIRONMENT_ID}`

const LIST = readScopeList(
  JSON.stringify({
    repository: ["ALPHA", "BAD", "STS_WATCH_CLOUDFLARE_TOKEN"],
    environments: { production: ["BETA", "SHARED_WITH_REPO"], release: [], "scheduled-deploy-production": [] },
    nonProduction: ["staging"],
    org: ["ORG_ONE"],
  }),
)

function fakeInfisical({ exists = {}, folders = [], fail = {}, failFolders = [] } = {}) {
  const store = new Map(Object.entries(exists).map(([key, value]) => [key, value]))
  const createdFolders = new Set(folders)
  const calls = []

  async function fetchImpl(url, init = {}) {
    const { pathname, searchParams } = new URL(url)
    const name = decodeURIComponent(pathname.split("/").at(-1))
    const method = init.method ?? "GET"
    calls.push({ method, pathname, name, query: searchParams, body: init.body })

    const failure = fail[`${method} ${name}`]
    if (failure) return new Response("{}", { status: failure })

    if (pathname === "/api/v2/folders") {
      const body = JSON.parse(init.body)
      if (failFolders.includes(body.name)) return new Response("{}", { status: 403 })
      const full = `${body.path}/${body.name}`
      if (createdFolders.has(full)) return Response.json({ message: "exists" }, { status: 400 })
      createdFolders.add(full)
      return Response.json({ folder: { name: body.name } })
    }
    if (method === "POST") {
      const body = JSON.parse(init.body)
      const key = `${body.secretPath}/${name}`
      if (store.has(key)) return Response.json({ message: "exists" }, { status: 400 })
      store.set(key, body.secretValue)
      return Response.json({ secret: { secretKey: name, version: 1 } })
    }
    const key = `${searchParams.get("secretPath")}/${name}`
    if (!store.has(key)) return Response.json({ message: "nope" }, { status: 404 })
    return Response.json({ secret: { secretKey: name, secretValue: store.get(key) } })
  }

  return { fetchImpl, store, folders: createdFolders, calls }
}

const folderCalls = (calls) => calls.filter((call) => call.pathname === "/api/v2/folders")
const secretCalls = (calls) => calls.filter((call) => call.pathname !== "/api/v2/folders")
const byName = (receipts) => Object.fromEntries(receipts.map((row) => [row.name, row]))

test("scopePath uses the ci-copy-admission folder shape", () => {
  assert.equal(scopePath({ repositoryId: REPOSITORY_ID }), SCOPE_PATH)
  assert.equal(scopePath({ repositoryId: REPOSITORY_ID, environmentId: ENVIRONMENT_ID }), ENV_PATH)
  assert.equal(SCOPE_ROOT, "/migration-temp/ci")
  assert.equal(orgPath(), `${SCOPE_ROOT}/${ORG_FOLDER}`)
  for (const bad of [
    { repositoryId: "" },
    { repositoryId: " 42" },
    { repositoryId: REPOSITORY_ID, environmentId: "production" },
    { repositoryId: REPOSITORY_ID, environmentId: "" },
  ]) {
    assert.throws(() => scopePath(bad))
  }
})

test("exclusionReason refuses control names and STS_/UTS_ keys, with the committed include list", () => {
  assert.equal(exclusionReason("GITHUB_TOKEN"), "platform_injected")
  assert.equal(exclusionReason("STEP1_WRITER_TOKEN"), "writer_token")
  for (const name of ["STS_DEPLOY_TOKEN", "STS_ANYTHING_NEW", "UTS_SIGNING_KEY"]) {
    assert.equal(exclusionReason(name), "token_service_prefix")
  }
  // A deployment-watcher read credential on the explicit include list is copied.
  assert.deepEqual(PREFIX_INCLUDE, ["STS_WATCH_CLOUDFLARE_TOKEN"])
  assert.equal(exclusionReason("STS_WATCH_CLOUDFLARE_TOKEN"), null)
  assert.equal(exclusionReason("CLOUDFLARE_API_TOKEN"), null)
  assert.equal(exclusionReason("MY_STS_TOKEN"), null)
})

test("readScopeList accepts only the reviewed shape, including the org list", () => {
  assert.deepEqual(LIST, {
    repository: ["ALPHA", "BAD", "STS_WATCH_CLOUDFLARE_TOKEN"],
    environments: { production: ["BETA", "SHARED_WITH_REPO"], release: [], "scheduled-deploy-production": [] },
    nonProduction: ["staging"],
    org: ["ORG_ONE"],
  })
  assert.deepEqual(namesFor(LIST, null), LIST.repository)
  assert.deepEqual(namesFor(LIST, "production"), ["BETA", "SHARED_WITH_REPO"])
  assert.throws(() => namesFor(LIST, "staging"))
  for (const bad of [
    "{}",
    '{"repository":[],"environments":{},"org":[]}',
    '{"repository":{},"environments":{},"nonProduction":[],"org":[]}',
    '{"repository":[],"environments":{},"nonProduction":[],"org":[],"x":1}',
    '{"repository":["bad-name"],"environments":{},"nonProduction":[],"org":[]}',
    '{"repository":[1],"environments":{},"nonProduction":[],"org":[]}',
  ]) {
    assert.throws(() => readScopeList(bad), undefined, bad)
  }
})

test("the repository job copies its listed names and reports the rest", async () => {
  const { fetchImpl, store, calls } = fakeInfisical()
  const lines = []
  const { receipts, failing } = await exportScope({
    repositoryId: REPOSITORY_ID,
    names: LIST.repository,
    secrets: { ALPHA: "alpha-value", STS_WATCH_CLOUDFLARE_TOKEN: "watch-token" },
    accessToken: TOKEN,
    fetchImpl,
    log: (line) => lines.push(line),
  })

  const rows = byName(receipts)
  assert.equal(rows.ALPHA.outcome, "created_equal")
  assert.equal(rows.STS_WATCH_CLOUDFLARE_TOKEN.outcome, "created_equal")
  assert.equal(rows.BAD.outcome, "failed")
  assert.equal(rows.BAD.reason, "missing_source")
  assert.equal(store.get(`${SCOPE_PATH}/STS_WATCH_CLOUDFLARE_TOKEN`), "watch-token")
  assert.equal(failing, 1)
  // Both chains start at /migration-temp/ci; the second call finds it present.
  assert.equal(folderCalls(calls).filter((call) => JSON.parse(call.body).name === "ci").length >= 1, true)
  assert.equal(
    lines.every((line) => line.startsWith("RECEIPT ")),
    true,
  )
})

test("the organization list is copied to the org folder by one job", async () => {
  const { fetchImpl, store, calls } = fakeInfisical()
  const { receipts } = await exportScope({
    repositoryId: REPOSITORY_ID,
    names: [],
    orgNames: LIST.org,
    secrets: { ORG_ONE: "org-value" },
    accessToken: TOKEN,
    fetchImpl,
  })
  assert.deepEqual(receipts, [{ source: "github-actions", scope: "org", name: "ORG_ONE", outcome: "created_equal" }])
  assert.equal(store.get(`${orgPath()}/ORG_ONE`), "org-value")
  assert.equal(folderCalls(calls).filter((call) => JSON.parse(call.body).name === "ci").length >= 1, true)
})

test("an environment job copies its own list, including a name that shadows a repository name", async () => {
  const { fetchImpl, store } = fakeInfisical({
    exists: { [`${ENV_PATH}/SHARED_WITH_REPO`]: "repo-level-value" },
  })
  const { receipts } = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: ENVIRONMENT_ID,
    names: namesFor(LIST, "production"),
    secrets: { BETA: "beta-value", SHARED_WITH_REPO: "env-level-value" },
    accessToken: TOKEN,
    fetchImpl,
  })

  const rows = byName(receipts)
  assert.equal(rows.BETA.outcome, "created_equal")
  assert.equal(rows.BETA.scope, `env-${ENVIRONMENT_ID}`)
  assert.equal(store.get(`${ENV_PATH}/BETA`), "beta-value")
  assert.equal(rows.SHARED_WITH_REPO.outcome, "exists_differs")
  assert.equal(receipts.length, 2, "no name outside the environment list is touched")
})

test("excluded names are receipted and never written", async () => {
  const { fetchImpl, store } = fakeInfisical()
  const { receipts } = await exportScope({
    repositoryId: REPOSITORY_ID,
    names: ["GITHUB_TOKEN", "STEP1_WRITER_TOKEN", "STS_SIGNING_KEY"],
    secrets: {
      GITHUB_TOKEN: "t",
      STEP1_WRITER_TOKEN: "t",
      STS_SIGNING_KEY: "t",
    },
    accessToken: TOKEN,
    fetchImpl,
  })
  assert.deepEqual(
    receipts.map((row) => [row.name, row.outcome, row.reason]),
    [
      ["GITHUB_TOKEN", "excluded", "platform_injected"],
      ["STEP1_WRITER_TOKEN", "excluded", "writer_token"],
      ["STS_SIGNING_KEY", "excluded", "token_service_prefix"],
    ],
  )
  assert.deepEqual([...store.keys()], [])
})

test("exists_differs and failed rows make the scope fail", async () => {
  const differs = fakeInfisical({ exists: { [`${SCOPE_PATH}/ALPHA`]: "old" } })
  const first = await exportScope({
    repositoryId: REPOSITORY_ID,
    names: ["ALPHA"],
    secrets: { ALPHA: "new" },
    accessToken: TOKEN,
    fetchImpl: differs.fetchImpl,
  })
  assert.equal(byName(first.receipts).ALPHA.outcome, "exists_differs")
  assert.equal(first.failing, 1)

  const refused = fakeInfisical({ fail: { "POST ALPHA": 403 } })
  const second = await exportScope({
    repositoryId: REPOSITORY_ID,
    names: ["ALPHA"],
    secrets: { ALPHA: "new" },
    accessToken: TOKEN,
    fetchImpl: refused.fetchImpl,
  })
  assert.equal(byName(second.receipts).ALPHA.outcome, "failed")
  assert.equal(second.failing, 1)
})

test("an unreachable folder chain fails every copied row without a secret request", async () => {
  const { fetchImpl, calls } = fakeInfisical({ fail: { "POST folders": 403 } })
  const { receipts } = await exportScope({
    repositoryId: REPOSITORY_ID,
    names: ["ALPHA", "BAD"],
    secrets: { ALPHA: "a", BAD: "b" },
    accessToken: TOKEN,
    fetchImpl,
  })
  assert.deepEqual(
    receipts.map((row) => [row.name, row.reason]),
    [
      ["ALPHA", "folder_failed"],
      ["BAD", "folder_failed"],
    ],
  )
  assert.deepEqual(secretCalls(calls), [])
  // A 403 is not retried; one folder request is enough to fail the chain.
  assert.equal(folderCalls(calls).length, 1)
})

test("receipts carry names and fixed reasons only", async () => {
  const { fetchImpl } = fakeInfisical()
  const lines = []
  const secrets = { ALPHA: "alpha-secret-value", ORG_ONE: "org-secret-value" }
  await exportScope({
    repositoryId: REPOSITORY_ID,
    names: ["ALPHA"],
    orgNames: ["ORG_ONE"],
    secrets,
    accessToken: TOKEN,
    fetchImpl,
    log: (line) => lines.push(line),
  })
  assert.equal(lines.length, 2)
  for (const line of lines) {
    for (const value of Object.values(secrets)) {
      assert.equal(line.includes(value), false, "a receipt line carried a value")
    }
  }
  assert.equal(PROJECT_ID.length > 0, true)
  assert.equal(INFISICAL_ENVIRONMENT, "production")
})

function observedFile(doc) {
  const dir = mkdtempSync(join(tmpdir(), "scopes-"))
  const path = join(dir, "observed.json")
  writeFileSync(path, JSON.stringify(doc))
  return path
}

function capture(fn) {
  const lines = []
  const original = process.stdout.write
  process.stdout.write = (line) => lines.push(String(line).trim())
  try {
    return { code: fn(), lines }
  } finally {
    process.stdout.write = original
  }
}

test("--check-scopes compares every scope at once and fails on drift", () => {
  const matching = observedFile({
    repo: LIST.repository,
    org: LIST.org,
    envs: { production: LIST.environments.production, release: [] },
  })
  assert.equal(checkScopes(LIST, matching), 0)

  const missing = observedFile({
    repo: LIST.repository.filter((name) => name !== "ALPHA"),
    org: LIST.org,
    envs: { production: LIST.environments.production, release: [] },
  })
  const missingRun = capture(() => checkScopes(LIST, missing))
  assert.equal(missingRun.code, 1)
  assert.deepEqual(missingRun.lines, ["MISSING repo ALPHA"])

  // An environment that gained a secret without a committed list fails as EXTRA.
  const gained = observedFile({
    repo: LIST.repository,
    org: LIST.org,
    envs: { production: LIST.environments.production, release: [], mystery: ["NEW_SECRET"] },
  })
  const gainedRun = capture(() => checkScopes(LIST, gained))
  assert.equal(gainedRun.code, 1)
  assert.deepEqual(gainedRun.lines, ["EXTRA env:mystery NEW_SECRET"])

  // An org name the committed org list does not hold fails too.
  const orgExtra = observedFile({
    repo: LIST.repository,
    org: [...LIST.org, "ORG_TWO"],
    envs: { production: LIST.environments.production, release: [] },
  })
  assert.deepEqual(capture(() => checkScopes(LIST, orgExtra)).lines, ["EXTRA org ORG_TWO"])
})

test("an org folder failure does not block the repository rows", async () => {
  const { fetchImpl, store, calls } = fakeInfisical({ failFolders: ["org-kilo-org"] })
  const { receipts, failing } = await exportScope({
    repositoryId: REPOSITORY_ID,
    names: ["ALPHA"],
    orgNames: ["ORG_ONE"],
    secrets: { ALPHA: "alpha-value", ORG_ONE: "org-value" },
    accessToken: TOKEN,
    fetchImpl,
  })
  const rows = byName(receipts)
  assert.equal(rows.ALPHA.outcome, "created_equal")
  assert.equal(store.get(`${SCOPE_PATH}/ALPHA`), "alpha-value")
  assert.equal(rows.ORG_ONE.outcome, "failed")
  assert.equal(rows.ORG_ONE.reason, "folder_failed")
  assert.equal(failing, 1)
  assert.equal(
    folderCalls(calls).some((call) => JSON.parse(call.body).name === "ci"),
    true,
  )
})

// A fake `gh` on PATH: it answers the three calls the builder makes from one synthetic document, so
// the builder and the preflight can be exercised from a clean environment.
function fakeGh({ repo, org, envs }) {
  const dir = mkdtempSync(join(tmpdir(), "gh-"))
  const data = join(dir, "gh.json")
  writeFileSync(data, JSON.stringify({ repo, org, envs }))
  const gh = join(dir, "gh")
  writeFileSync(
    gh,
    `#!${process.execPath}
const { readFileSync } = require('node:fs');
const data = JSON.parse(readFileSync(process.env.FAKE_GH_DATA, 'utf8'));
const args = process.argv.slice(2);
const joined = args.join(' ');
if (joined.includes('/environments')) {
  process.stdout.write(data.envs.map(([name]) => name).join('\\n') + '\\n');
} else if (joined.includes('orgs/')) {
  process.stdout.write(data.org.join('\\n') + (data.org.length ? '\\n' : ''));
} else if (args.includes('--env')) {
  const name = args[args.indexOf('--env') + 1];
  const hit = data.envs.find(([environment]) => environment === name);
  const names = hit ? hit[1] : [];
  process.stdout.write(names.join('\\n') + (names.length ? '\\n' : ''));
} else {
  process.stdout.write(data.repo.join('\\n') + '\\n');
}
`,
  )
  chmodSync(gh, 0o755)
  return { dir, data }
}

const BUILDER = join(dirname(fileURLToPath(import.meta.url)), "observe-github-scopes.mjs")
function observe(fake) {
  return execFileSync(process.execPath, [BUILDER], {
    encoding: "utf8",
    env: { PATH: `${fake.dir}:/usr/bin:/bin`, FAKE_GH_DATA: fake.data },
  })
}

test("the builder and the preflight agree with the committed lists from a clean environment", () => {
  const fake = fakeGh({
    repo: LIST.repository,
    org: LIST.org,
    envs: [
      ["production", LIST.environments.production],
      ["release", LIST.environments.release],
    ],
  })
  const observed = JSON.parse(observe(fake))
  assert.deepEqual(observed.envs.production, LIST.environments.production)
  assert.deepEqual(observed.repo, [...LIST.repository].sort())
  const path = observedFile(observed)
  assert.equal(checkScopes(LIST, path), 0)

  // An environment that was omitted from the committed list but now holds a secret fails as EXTRA.
  const drift = fakeGh({
    repo: LIST.repository,
    org: LIST.org,
    envs: [
      ["production", LIST.environments.production],
      ["release", []],
      ["mystery", ["NEW_SECRET"]],
    ],
  })
  const drifted = observedFile(JSON.parse(observe(drift)))
  const run = capture(() => checkScopes(LIST, drifted))
  assert.equal(run.code, 1)
  assert.deepEqual(run.lines, ["EXTRA env:mystery NEW_SECRET"])
})

test("a non-production environment is ignored and an unknown one with a secret fails", () => {
  // Today's staging secret is not a migration scope.
  const staging = observedFile({
    repo: LIST.repository,
    org: LIST.org,
    envs: { production: LIST.environments.production, release: [], staging: ["POSTGRES_URL"] },
  })
  assert.equal(checkScopes(LIST, staging), 0)

  // An environment in neither list that holds a secret fails.
  const unknown = observedFile({
    repo: LIST.repository,
    org: LIST.org,
    envs: { production: LIST.environments.production, release: [], mystery: ["SOMETHING"] },
  })
  assert.deepEqual(capture(() => checkScopes(LIST, unknown)).lines, ["EXTRA env:mystery SOMETHING"])

  // The writer token installed in step1-export is a known control name there.
  const installed = observedFile({
    repo: LIST.repository,
    org: LIST.org,
    envs: {
      production: LIST.environments.production,
      release: [],
      "step1-export": ["STEP1_WRITER_TOKEN"],
    },
  })
  assert.equal(checkScopes(LIST, installed), 0)

  // ...but anything else in step1-export is still extra.
  const extra = observedFile({
    repo: LIST.repository,
    org: LIST.org,
    envs: {
      production: LIST.environments.production,
      release: [],
      "step1-export": ["STEP1_WRITER_TOKEN", "OTHER"],
    },
  })
  assert.deepEqual(capture(() => checkScopes(LIST, extra)).lines, ["EXTRA env:step1-export OTHER"])
})

test("a production environment with an empty list fails when a new secret appears", () => {
  const observed = observedFile({
    repo: LIST.repository,
    org: LIST.org,
    envs: { production: LIST.environments.production, release: [], "scheduled-deploy-production": ["NEW"] },
  })
  assert.deepEqual(capture(() => checkScopes(LIST, observed)).lines, ["EXTRA env:scheduled-deploy-production NEW"])
})

test("a repository that does not own the org scope ignores the observed org list", () => {
  const owned = { ...LIST, org: [] }
  const observed = observedFile({
    repo: owned.repository,
    org: ["ORG_ONE", "ORG_TWO"],
    envs: { production: owned.environments.production, release: [] },
  })
  const run = capture(() => checkScopes(owned, observed))
  assert.equal(run.code, 0)
  assert.deepEqual(run.lines, ["NOTE org scope owned by Kilo-Org/cloud (2 names ignored)"])
})

test("automation is a production scope: a secret there fails", () => {
  const observed = observedFile({
    repo: LIST.repository,
    org: LIST.org,
    envs: { production: LIST.environments.production, release: [], automation: ["NEW"] },
  })
  assert.deepEqual(capture(() => checkScopes(LIST, observed)).lines, ["EXTRA env:automation NEW"])
})

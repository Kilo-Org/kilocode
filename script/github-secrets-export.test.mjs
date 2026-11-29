import assert from "node:assert/strict"
import test from "node:test"

import { INFISICAL_ENVIRONMENT } from "./infisical-writer.mjs"
import {
  MAX_SECRETS_JSON_BYTES,
  ORG_FOLDER,
  SCOPE_ROOT,
  exclusionReason,
  exportScope,
  orgPath,
  readScopeList,
  scopePath,
  secretsJsonProblem,
} from "./github-secrets-export.mjs"

const PROJECT_ID = "8cf601df-1c5a-4c8f-9e21-7e9af6728b06" // EU project "kilo"
const REPOSITORY_ID = "946087422"
const ENVIRONMENT_ID = "28584507736"
const TOKEN = "writer-token"
const SCOPE_PATH = `/migration-temp/ci/repo-${REPOSITORY_ID}-repo`
const ENV_PATH = `/migration-temp/ci/repo-${REPOSITORY_ID}-env-${ENVIRONMENT_ID}`

const LIST = {
  repository: ["ALPHA", "BAD"],
  environments: { production: ["BETA", "SHARED_WITH_REPO"], release: [] },
}

// A stand-in for Infisical EU holding `{ "<path>/<name>": value }`, with folders tracked separately.
function fakeInfisical({ exists = {}, folders = [], fail = {} } = {}) {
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

test("exclusionReason covers the control names and every STS_/UTS_ name", () => {
  assert.equal(exclusionReason("GITHUB_TOKEN"), "platform_injected")
  assert.equal(exclusionReason("STEP1_WRITER_TOKEN"), "writer_token")
  for (const name of ["STS_DEPLOY_TOKEN", "STS_ANYTHING_NEW", "UTS_SIGNING_KEY"]) {
    assert.equal(exclusionReason(name), "token_service_prefix")
  }
  assert.equal(exclusionReason("CLOUDFLARE_API_TOKEN"), null)
  assert.equal(exclusionReason("MY_STS_TOKEN"), null)
})

test("readScopeList accepts only the reviewed shape", () => {
  assert.deepEqual(readScopeList(JSON.stringify(LIST)), {
    repository: ["ALPHA", "BAD"],
    environments: { production: ["BETA", "SHARED_WITH_REPO"], release: [] },
  })
  for (const bad of [
    "{}",
    '{"repository":[]}',
    '{"repository":{},"environments":{}}',
    '{"repository":[],"environments":[],"x":1}',
    '{"repository":["bad-name"],"environments":{}}',
    '{"repository":[1],"environments":{}}',
  ]) {
    assert.throws(() => readScopeList(bad), undefined, bad)
  }
})

test("secretsJsonProblem refuses an oversized or missing payload before parsing", () => {
  assert.equal(secretsJsonProblem('{"A":"b"}'), null)
  assert.equal(secretsJsonProblem(undefined), "missing")
  assert.equal(secretsJsonProblem("x".repeat(MAX_SECRETS_JSON_BYTES + 1)), "too_large")
  assert.equal(MAX_SECRETS_JSON_BYTES, 102_400)
})

test("the repository job copies only the reviewed repository names", async () => {
  const { fetchImpl, store, calls } = fakeInfisical()
  const lines = []
  const { receipts, failing } = await exportScope({
    repositoryId: REPOSITORY_ID,
    list: LIST,
    secrets: { ALPHA: "alpha-value", GITHUB_TOKEN: "t", STEP1_WRITER_TOKEN: "t", STS_SIGNING_KEY: "t" },
    accessToken: TOKEN,
    fetchImpl,
    log: (line) => lines.push(line),
  })

  const rows = byName(receipts)
  assert.equal(rows.ALPHA.outcome, "created_equal")
  assert.equal(rows.ALPHA.scope, "repo")
  assert.equal(rows.GITHUB_TOKEN.reason, "platform_injected")
  assert.equal(rows.STEP1_WRITER_TOKEN.reason, "writer_token")
  assert.equal(rows.STS_SIGNING_KEY.reason, "token_service_prefix")
  assert.equal(store.get(`${SCOPE_PATH}/ALPHA`), "alpha-value")
  // BAD is on the list but not in the context: fail closed.
  assert.equal(rows.BAD.outcome, "failed")
  assert.equal(rows.BAD.reason, "missing_source")
  assert.equal(failing, 1)
  assert.equal(folderCalls(calls).length, 2, "the exporter creates /migration-temp/ci and the scope folder")
  assert.equal(lines.filter((line) => line.startsWith("RECEIPT ")).length, receipts.length)
})

test("an organization name is skipped here and copied only by the cloud repository job", async () => {
  const skipped = fakeInfisical()
  const first = await exportScope({
    repositoryId: REPOSITORY_ID,
    list: LIST,
    secrets: { ORG_NAME: "org-value" },
    accessToken: TOKEN,
    fetchImpl: skipped.fetchImpl,
  })
  assert.equal(byName(first.receipts).ORG_NAME.outcome, "excluded")
  assert.equal(byName(first.receipts).ORG_NAME.reason, "org_inherited_skipped")
  assert.equal(secretCalls(skipped.calls).length, 0)

  const copied = fakeInfisical()
  const second = await exportScope({
    repositoryId: REPOSITORY_ID,
    list: LIST,
    secrets: { ORG_NAME: "org-value" },
    accessToken: TOKEN,
    fetchImpl: copied.fetchImpl,
    copyOrgInherited: true,
  })
  assert.equal(byName(second.receipts).ORG_NAME.outcome, "created_equal")
  assert.equal(byName(second.receipts).ORG_NAME.scope, "org")
  assert.equal(copied.store.get(`${orgPath()}/ORG_NAME`), "org-value")
})

test("an environment job copies its own names, including one that shadows a repository name", async () => {
  const { fetchImpl, store } = fakeInfisical({
    exists: { [`${ENV_PATH}/SHARED_WITH_REPO`]: "repo-level-value" },
  })
  const { receipts } = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: ENVIRONMENT_ID,
    environmentName: "production",
    list: LIST,
    secrets: {
      ALPHA: "alpha-value",
      BAD: "bad-value",
      BETA: "beta-value",
      SHARED_WITH_REPO: "env-level-value",
      ORG_NAME: "org-value",
    },
    accessToken: TOKEN,
    fetchImpl,
  })

  const rows = byName(receipts)
  assert.equal(rows.BETA.outcome, "created_equal")
  assert.equal(rows.BETA.scope, `env-${ENVIRONMENT_ID}`)
  assert.equal(store.get(`${ENV_PATH}/BETA`), "beta-value")
  // The environment value is what the job sees; it is written under the environment path.
  assert.equal(rows.SHARED_WITH_REPO.outcome, "exists_differs")
  assert.equal(rows.ALPHA.outcome, "excluded")
  assert.equal(rows.ALPHA.reason, "repository_scope")
  assert.equal(rows.ORG_NAME.reason, "org_inherited_skipped")
  assert.equal(store.get(`${ENV_PATH}/ALPHA`), undefined)
})

test("a listed name missing from the context fails closed", async () => {
  const { fetchImpl } = fakeInfisical()
  const { receipts, failing } = await exportScope({
    repositoryId: REPOSITORY_ID,
    list: LIST,
    secrets: { ALPHA: "alpha-value" },
    accessToken: TOKEN,
    fetchImpl,
  })
  const rows = byName(receipts)
  assert.equal(rows.BAD.outcome, "failed")
  assert.equal(rows.BAD.reason, "missing_source")
  assert.equal(failing >= 1, true)
})

test("exists_differs and failed rows make the scope fail", async () => {
  const differs = fakeInfisical({ exists: { [`${SCOPE_PATH}/ALPHA`]: "old" } })
  const first = await exportScope({
    repositoryId: REPOSITORY_ID,
    list: { repository: ["ALPHA"], environments: {} },
    secrets: { ALPHA: "new" },
    accessToken: TOKEN,
    fetchImpl: differs.fetchImpl,
  })
  assert.equal(byName(first.receipts).ALPHA.outcome, "exists_differs")
  assert.equal(first.failing, 1)

  const refused = fakeInfisical({ fail: { "POST ALPHA": 500 } })
  const second = await exportScope({
    repositoryId: REPOSITORY_ID,
    list: { repository: ["ALPHA"], environments: {} },
    secrets: { ALPHA: "new" },
    accessToken: TOKEN,
    fetchImpl: refused.fetchImpl,
  })
  assert.equal(byName(second.receipts).ALPHA.outcome, "failed")
  assert.equal(second.failing >= 1, true)
})

test("an unreachable folder chain fails every copied row without a secret request", async () => {
  const { fetchImpl, calls } = fakeInfisical({ fail: { "POST folders": 500 } })
  const { receipts } = await exportScope({
    repositoryId: REPOSITORY_ID,
    list: { repository: ["ALPHA", "BAD"], environments: {} },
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
})

test("receipts carry names and fixed reasons only", async () => {
  const { fetchImpl } = fakeInfisical()
  const lines = []
  const secrets = { ALPHA: "alpha-secret-value", ORG_NAME: "org-secret-value" }
  await exportScope({
    repositoryId: REPOSITORY_ID,
    list: { repository: ["ALPHA"], environments: {} },
    secrets,
    accessToken: TOKEN,
    fetchImpl,
    log: (line) => lines.push(line),
  })
  assert.equal(
    lines.every((line) => line.startsWith("RECEIPT ")),
    true,
  )
  for (const line of lines) {
    for (const value of Object.values(secrets)) {
      assert.equal(line.includes(value), false, "a receipt line carried a value")
    }
  }
})

import assert from "node:assert/strict"
import test from "node:test"

import { INFISICAL_ENVIRONMENT } from "./infisical-writer.mjs"
import {
  SCOPE_ROOT,
  exclusionReason,
  exportNames,
  exportScope,
  maskCommands,
  scopePath,
} from "./github-secrets-export.mjs"

const PROJECT_ID = "8cf601df-1c5a-4c8f-9e21-7e9af6728b06" // EU project "kilo"
const REPOSITORY_ID = "946087422"
const ENVIRONMENT_ID = "28584507736"
const TOKEN = "writer-token"
const SCOPE_PATH = `/migration-temp/ci/repo-${REPOSITORY_ID}-repo`
const ENV_PATH = `/migration-temp/ci/repo-${REPOSITORY_ID}-env-${ENVIRONMENT_ID}`

// A stand-in for Infisical EU holding `{ "<path>/<name>": value }`, with folders tracked separately.
// The shared writer owns the HTTP contract; this fake only has to answer it.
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
      const full = body.path === "/" ? `/${body.name}` : `${body.path}/${body.name}`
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

test("scopePath uses the ci-copy-admission folder shape", () => {
  // batch-copy/ci-copy-admission.mjs names its scopes repo-<repositoryId>-repo and
  // repo-<repositoryId>-env-<environmentId>; the reviewed copy's placement map is keyed on the same
  // strings, so both runtimes must write the same folders.
  assert.equal(scopePath({ repositoryId: REPOSITORY_ID }), SCOPE_PATH)
  assert.equal(scopePath({ repositoryId: REPOSITORY_ID, environmentId: ENVIRONMENT_ID }), ENV_PATH)
  assert.equal(SCOPE_ROOT, "/migration-temp/ci")
  assert.equal(scopePath({ repositoryId: "42" }), "/migration-temp/ci/repo-42-repo")
  assert.equal(scopePath({ repositoryId: "42", environmentId: "7" }), "/migration-temp/ci/repo-42-env-7")
  for (const bad of [
    { repositoryId: "" },
    { repositoryId: "0" },
    { repositoryId: " 42" },
    { repositoryId: "42a" },
    { repositoryId: "Kilo-Org/cloud" },
    { repositoryId: REPOSITORY_ID, environmentId: "production" },
    { repositoryId: REPOSITORY_ID, environmentId: "" },
    { repositoryId: REPOSITORY_ID, environmentId: "11812003975a" },
  ]) {
    assert.throws(() => scopePath(bad))
  }
})

test("exclusionReason covers the control names and every STS_/UTS_ name", () => {
  assert.equal(exclusionReason("GITHUB_TOKEN"), "platform_injected")
  assert.equal(exclusionReason("STEP1_WRITER_TOKEN"), "writer_token")
  // A prefix, not a list of guessed key names: an STS/UTS key we did not predict is still excluded.
  for (const name of ["STS_DEPLOY_TOKEN", "STS_LOGIN_KEY", "STS_SIGNING_KEY", "STS_ANYTHING_NEW"]) {
    assert.equal(exclusionReason(name), "token_service_prefix")
  }
  for (const name of ["UTS_DEPLOY_TOKEN", "UTS_SIGNING_KEY", "UTS_ANYTHING_NEW"]) {
    assert.equal(exclusionReason(name), "token_service_prefix")
  }
  assert.equal(exclusionReason("CLOUDFLARE_API_TOKEN"), null)
  assert.equal(exclusionReason("AWS_STS_TOKEN"), null)
  assert.equal(exclusionReason("MY_STS_TOKEN"), null)
})

test("exportNames keeps every listed name except the excluded ones", () => {
  assert.deepEqual(
    exportNames({
      ZED: "z",
      GITHUB_TOKEN: "t",
      STEP1_WRITER_TOKEN: "t",
      STS_DEPLOY_TOKEN: "t",
      ALPHA: "a",
      MIDDLE: "m",
    }),
    ["ALPHA", "MIDDLE", "ZED"],
  )
})

test("maskCommands redacts each line of each value", () => {
  assert.deepEqual(maskCommands({ A: "one\ntwo\r\nthree", B: "", C: 3 }), [
    "::add-mask::one",
    "::add-mask::two",
    "::add-mask::three",
  ])
})

test("a new name is created in the scope folder and reads back equal", async () => {
  const { fetchImpl, store, calls } = fakeInfisical()
  const lines = []
  const { receipts, counts, complete, failed } = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: null,
    secrets: { ALPHA: "alpha-value" },
    accessToken: TOKEN,
    fetchImpl,
    log: (line) => lines.push(line),
  })

  assert.deepEqual(receipts, [{ source: "github-actions", scope: "repo", name: "ALPHA", outcome: "created_equal" }])
  assert.deepEqual(counts, {
    created_equal: 1,
    exists_equal: 0,
    exists_differs: 0,
    failed: 0,
  })
  assert.equal(complete, true)
  assert.equal(failed, 0)
  assert.equal(store.get(`${SCOPE_PATH}/ALPHA`), "alpha-value")

  // The operator creates /migration-temp; the exporter creates the three folders below it.
  assert.deepEqual(
    folderCalls(calls).map((call) => JSON.parse(call.body)),
    [
      {
        projectId: PROJECT_ID,
        environment: INFISICAL_ENVIRONMENT,
        name: "ci",
        path: "/migration-temp",
      },
      {
        projectId: PROJECT_ID,
        environment: INFISICAL_ENVIRONMENT,
        name: `repo-${REPOSITORY_ID}-repo`,
        path: "/migration-temp/ci",
      },
    ],
  )

  const [create, read] = secretCalls(calls)
  assert.equal(create.method, "POST")
  assert.equal(create.pathname, "/api/v4/secrets/ALPHA")
  assert.deepEqual(JSON.parse(create.body), {
    projectId: PROJECT_ID,
    environment: INFISICAL_ENVIRONMENT,
    secretPath: SCOPE_PATH,
    secretValue: "alpha-value",
    type: "shared",
  })
  assert.equal(read.method, "GET")
  assert.equal(read.query.get("secretPath"), SCOPE_PATH)
  assert.equal(read.query.get("viewSecretValue"), "true")
  assert.equal(read.query.get("environment"), INFISICAL_ENVIRONMENT)

  assert.deepEqual(lines, [
    `RECEIPT ${JSON.stringify({
      source: "github-actions",
      scope: "repo",
      name: "ALPHA",
      outcome: "created_equal",
    })}`,
  ])
})

test("an existing equal value is reported and never rewritten", async () => {
  const { fetchImpl, store, calls } = fakeInfisical({
    exists: { [`${ENV_PATH}/BETA`]: "beta-value" },
  })
  const { receipts } = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: ENVIRONMENT_ID,
    secrets: { BETA: "beta-value" },
    accessToken: TOKEN,
    fetchImpl,
  })
  assert.equal(receipts[0].outcome, "exists_equal")
  assert.equal(receipts[0].scope, `env-${ENVIRONMENT_ID}`)
  assert.equal(store.get(`${ENV_PATH}/BETA`), "beta-value")
  assert.equal(
    secretCalls(calls).some((call) => call.method === "PUT" || call.method === "PATCH"),
    false,
  )
})

test("an existing different value is reported as exists_differs and left alone", async () => {
  const { fetchImpl, store } = fakeInfisical({
    exists: { [`${SCOPE_PATH}/GAMMA`]: "old-value" },
  })
  const { receipts, complete } = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: null,
    secrets: { GAMMA: "new-value" },
    accessToken: TOKEN,
    fetchImpl,
  })
  assert.equal(receipts[0].outcome, "exists_differs")
  assert.equal(complete, false)
  assert.equal(store.get(`${SCOPE_PATH}/GAMMA`), "old-value")
})

test("a refused value and a refused create are failed rows without a create", async () => {
  const trimmed = fakeInfisical()
  const first = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: null,
    secrets: { THETA: " trailing space" },
    accessToken: TOKEN,
    fetchImpl: trimmed.fetchImpl,
  })
  assert.equal(first.receipts[0].outcome, "failed")
  assert.equal(secretCalls(trimmed.calls).length, 0)

  const refused = fakeInfisical({ fail: { "POST EPSILON": 500 } })
  const second = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: null,
    secrets: { EPSILON: "v" },
    accessToken: TOKEN,
    fetchImpl: refused.fetchImpl,
  })
  assert.equal(second.receipts[0].outcome, "failed")
  assert.equal(second.failed, 1)
})

test("an unreachable folder chain fails every row without a secret request", async () => {
  const { fetchImpl, calls } = fakeInfisical({ fail: { "POST folders": 500 } })
  const { receipts, failed } = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: null,
    secrets: { ALPHA: "a", BETA: "b" },
    accessToken: TOKEN,
    fetchImpl,
  })

  assert.deepEqual(
    receipts.map((receipt) => [receipt.name, receipt.outcome, receipt.reason]),
    [
      ["ALPHA", "failed", "folder_failed"],
      ["BETA", "failed", "folder_failed"],
    ],
  )
  assert.equal(failed, 2)
  assert.deepEqual(secretCalls(calls), [])
  assert.equal(folderCalls(calls).length, 1)
})

test("a scope run receipts the excluded names, skips the repository names, and logs no value", async () => {
  const { fetchImpl, store, calls } = fakeInfisical({ fail: { "POST BAD": 500 } })
  const lines = []
  const secrets = {
    GITHUB_TOKEN: "ghs_platform",
    STEP1_WRITER_TOKEN: "writer-token-value",
    STS_SIGNING_KEY: "sts-key-value",
    BAD: "bad-value",
    GOOD: "good-value",
    OTHER: "other-value",
    COPIED_BY_REPOSITORY_JOB: "repo-value",
  }

  const { receipts } = await exportScope({
    repositoryId: REPOSITORY_ID,
    environmentId: ENVIRONMENT_ID,
    secrets,
    accessToken: TOKEN,
    fetchImpl,
    log: (line) => lines.push(line),
    skipNames: ["COPIED_BY_REPOSITORY_JOB"],
  })

  assert.deepEqual(
    receipts.map((receipt) => [receipt.name, receipt.outcome, receipt.reason]),
    [
      ["BAD", "failed", undefined],
      ["COPIED_BY_REPOSITORY_JOB", "excluded", "repository_scope"],
      ["GITHUB_TOKEN", "excluded", "platform_injected"],
      ["GOOD", "created_equal", undefined],
      ["OTHER", "created_equal", undefined],
      ["STEP1_WRITER_TOKEN", "excluded", "writer_token"],
      ["STS_SIGNING_KEY", "excluded", "token_service_prefix"],
    ],
  )
  assert.equal(store.get(`${ENV_PATH}/GOOD`), "good-value")
  assert.equal(store.get(`${ENV_PATH}/OTHER`), "other-value")
  for (const name of ["GITHUB_TOKEN", "STEP1_WRITER_TOKEN", "STS_SIGNING_KEY"]) {
    assert.equal(store.has(`${ENV_PATH}/${name}`), false, `${name} was written`)
    assert.equal(
      calls.some((call) => call.name === name || call.body?.includes(name)),
      false,
      `${name} reached a request`,
    )
  }
  assert.equal(
    calls.some((call) => call.body?.includes("COPIED_BY_REPOSITORY_JOB")),
    false,
    "a repository-scope name reached the environment scope",
  )

  const receiptLines = lines.filter((line) => line.startsWith("RECEIPT "))
  assert.equal(receiptLines.length, 7)
  for (const line of receiptLines) {
    for (const value of Object.values(secrets)) {
      assert.equal(line.includes(value), false, "a receipt line carried a value")
    }
  }
})

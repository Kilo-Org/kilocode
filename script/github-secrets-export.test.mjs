import assert from "node:assert/strict"
import test from "node:test"
import {
  API_BASE,
  INFISICAL_ENVIRONMENT,
  PROJECT_ID,
  copyOne,
  ensureFolders,
  exclusionReason,
  exportNames,
  exportScope,
  folderChain,
  maskCommands,
  scopePath,
  valueProblem,
} from "./github-secrets-export.mjs"

const REPO = "kilocode"
const TOKEN = "writer-token"
const SCOPE_PATH = "/migration-temp/ci/kilocode/repo"
const ENV_PATH = "/migration-temp/ci/kilocode/env-production"
const FOLDER_CALLS = new Set(["/api/v2/folders"])

// A fake Infisical EU API: folder create (idempotent), one Create-only secret endpoint per name and
// one value readback. Requests are recorded without their values, so a test can assert what was
// sent and how often.
function fakeInfisical({ exists = {}, folders = [], fail = {} } = {}) {
  const store = new Map(Object.entries(exists).map(([key, value]) => [key, value]))
  const createdFolders = new Set(folders)
  const calls = []
  const id = (path, name) => `${path}\u0000${name}`

  async function fetchImpl(url, init = {}) {
    const parsed = new URL(url)
    const name = decodeURIComponent(parsed.pathname.split("/").at(-1))
    const method = init.method ?? "GET"
    calls.push({
      method,
      path: parsed.pathname,
      name,
      query: parsed.searchParams,
      body: init.body,
    })

    const failure = fail[`${method} ${name}`]
    if (failure) {
      if (failure === "throw") throw new Error("network down")
      return new Response("{}", { status: failure })
    }

    if (!init.headers.authorization?.endsWith(TOKEN)) return new Response("{}", { status: 401 })

    if (parsed.pathname === "/api/v2/folders") {
      const body = JSON.parse(init.body)
      const full = body.path === "/" ? `/${body.name}` : `${body.path}/${body.name}`
      if (createdFolders.has(full)) {
        return Response.json(
          {
            statusCode: 400,
            error: "BadRequest",
            message: `Folder with name '${body.name}' already exists in path '${body.path}'`,
          },
          { status: 400 },
        )
      }
      createdFolders.add(full)
      return Response.json({ folder: { id: "folder", name: body.name, version: 1, path: full } })
    }

    if (method === "POST") {
      const body = JSON.parse(init.body)
      const key = id(body.secretPath, name)
      if (store.has(key)) {
        return Response.json(
          {
            statusCode: 400,
            error: "BadRequest",
            message: `Secret '${name}' already exists in path '${body.secretPath}' of environment '${body.environment}'`,
          },
          { status: 400 },
        )
      }
      store.set(key, body.secretValue)
      return Response.json({
        secret: {
          id: "created",
          secretKey: name,
          version: 1,
          secretValue: body.secretValue,
          environment: body.environment,
          secretPath: body.secretPath,
          type: "shared",
        },
      })
    }

    const path = parsed.searchParams.get("secretPath")
    const value = store.get(id(path, name))
    if (value === undefined) {
      return Response.json({ statusCode: 404, error: "NotFound", message: "Secret not found" }, { status: 404 })
    }
    return Response.json({
      secret: {
        id: "existing",
        secretKey: name,
        version: 1,
        secretValue: value,
        environment: parsed.searchParams.get("environment"),
        secretPath: path,
        type: "shared",
      },
    })
  }

  return { fetchImpl, store, folders: createdFolders, calls }
}

const secretCalls = (calls) => calls.filter((call) => !FOLDER_CALLS.has(call.path))
const folderCalls = (calls) => calls.filter((call) => FOLDER_CALLS.has(call.path))

test("scopePath maps the repository and environment scopes", () => {
  assert.equal(scopePath({ repo: REPO }), SCOPE_PATH)
  assert.equal(scopePath({ repo: REPO, environment: "production" }), ENV_PATH)
  assert.throws(() => scopePath({ repo: "Kilo-Org/cloud" }))
  assert.throws(() => scopePath({ repo: "" }))
  assert.throws(() => scopePath({ repo: REPO, environment: "a/b" }))
  assert.throws(() => scopePath({ repo: REPO, environment: "" }))
})

test("folderChain lists every folder root first", () => {
  assert.deepEqual(folderChain(SCOPE_PATH), [
    { name: "migration-temp", path: "/" },
    { name: "ci", path: "/migration-temp" },
    { name: "kilocode", path: "/migration-temp/ci" },
    { name: "repo", path: "/migration-temp/ci/kilocode" },
  ])
})

test("valueProblem refuses values Infisical cannot store and serve back unchanged", () => {
  assert.equal(valueProblem("plain"), null)
  assert.equal(valueProblem("-----BEGIN-----\nkey\n-----END-----\n"), null)
  assert.equal(valueProblem(""), "empty")
  assert.equal(valueProblem(" padded"), "would_be_trimmed")
  assert.equal(valueProblem("trailing\n\n"), "would_be_trimmed")
  assert.equal(valueProblem("see ${OTHER_SECRET}"), "reference_syntax")
  assert.equal(valueProblem("x".repeat(65_537)), "too_large")
})

test("exclusionReason covers the platform token, the writer token and STS/UTS keys only", () => {
  assert.equal(exclusionReason("GITHUB_TOKEN"), "platform_injected")
  assert.equal(exclusionReason("STEP1_WRITER_TOKEN"), "writer_token")
  assert.equal(exclusionReason("STS_DEPLOY_TOKEN"), "sts_uts_key")
  assert.equal(exclusionReason("UTS_SIGNING_KEY"), "sts_uts_key")
  assert.equal(exclusionReason("CLOUDFLARE_API_TOKEN"), null)
  assert.equal(exclusionReason("STS_WATCH_CLOUDFLARE_TOKEN"), null)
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

test("the folder chain is created root first and an existing folder is tolerated", async () => {
  const { fetchImpl, folders } = fakeInfisical({ folders: ["/migration-temp"] })
  assert.equal(await ensureFolders({ secretPath: SCOPE_PATH, accessToken: TOKEN, fetchImpl }), true)
  assert.deepEqual([...folders].sort(), [
    "/migration-temp",
    "/migration-temp/ci",
    "/migration-temp/ci/kilocode",
    "/migration-temp/ci/kilocode/repo",
  ])
})

test("a folder that cannot be created fails the chain", async () => {
  const { fetchImpl } = fakeInfisical({ fail: { "POST folders": 500 } })
  assert.equal(await ensureFolders({ secretPath: SCOPE_PATH, accessToken: TOKEN, fetchImpl }), false)
})

test("a new name is created at the contract path and reads back equal", async () => {
  const { fetchImpl, store, calls } = fakeInfisical()
  const receipt = await copyOne({
    repo: REPO,
    environment: null,
    name: "ALPHA",
    value: "alpha-value",
    accessToken: TOKEN,
    fetchImpl,
  })

  assert.deepEqual(receipt, {
    source: "github-actions",
    repo: REPO,
    scope: "repo",
    name: "ALPHA",
    outcome: "created_equal",
  })
  assert.deepEqual(
    folderCalls(calls).map((call) => JSON.parse(call.body)),
    [
      { projectId: PROJECT_ID, environment: INFISICAL_ENVIRONMENT, name: "migration-temp", path: "/" },
      { projectId: PROJECT_ID, environment: INFISICAL_ENVIRONMENT, name: "ci", path: "/migration-temp" },
      { projectId: PROJECT_ID, environment: INFISICAL_ENVIRONMENT, name: "kilocode", path: "/migration-temp/ci" },
      { projectId: PROJECT_ID, environment: INFISICAL_ENVIRONMENT, name: "repo", path: "/migration-temp/ci/kilocode" },
    ],
  )
  assert.deepEqual(
    secretCalls(calls).map((call) => call.method),
    ["POST", "GET"],
  )
  assert.equal(secretCalls(calls)[0].path, "/api/v4/secrets/ALPHA")
  const body = JSON.parse(secretCalls(calls)[0].body)
  assert.equal(body.projectId, PROJECT_ID)
  assert.equal(body.environment, INFISICAL_ENVIRONMENT)
  assert.equal(body.environment, "production")
  assert.equal(body.secretPath, SCOPE_PATH)
  assert.equal(body.type, "shared")
  assert.equal(store.get(`${SCOPE_PATH}\u0000ALPHA`), "alpha-value")
  assert.equal(secretCalls(calls)[1].query.get("secretPath"), SCOPE_PATH)
  assert.equal(secretCalls(calls)[1].query.get("viewSecretValue"), "true")
  assert.equal(secretCalls(calls)[1].query.get("projectId"), PROJECT_ID)
  assert.equal(secretCalls(calls)[1].query.get("environment"), INFISICAL_ENVIRONMENT)
})

test("an existing equal value is reported, never rewritten, and creates no secret request", async () => {
  const { fetchImpl, store, calls } = fakeInfisical({
    exists: { [`${ENV_PATH}\u0000BETA`]: "beta-value" },
  })
  const receipt = await copyOne({
    repo: REPO,
    environment: "production",
    name: "BETA",
    value: "beta-value",
    accessToken: TOKEN,
    fetchImpl,
  })

  assert.equal(receipt.outcome, "exists_equal")
  assert.equal(receipt.scope, "env-production")
  assert.equal(store.get(`${ENV_PATH}\u0000BETA`), "beta-value")
  assert.deepEqual(
    secretCalls(calls).map((call) => call.method),
    ["POST", "GET"],
  )
})

test("an existing different value is reported as exists_differs and left alone", async () => {
  const { fetchImpl, store } = fakeInfisical({
    exists: { [`${SCOPE_PATH}\u0000GAMMA`]: "old-value" },
  })
  const receipt = await copyOne({
    repo: REPO,
    environment: null,
    name: "GAMMA",
    value: "new-value",
    accessToken: TOKEN,
    fetchImpl,
  })

  assert.deepEqual(receipt, {
    source: "github-actions",
    repo: REPO,
    scope: "repo",
    name: "GAMMA",
    outcome: "exists_differs",
  })
  assert.equal(store.get(`${SCOPE_PATH}\u0000GAMMA`), "old-value")
})

test("a created value that reads back different is failed, not created_equal", async () => {
  const fetchImpl = async (url, init = {}) => {
    if (new URL(url).pathname === "/api/v2/folders") return Response.json({ folder: { id: "f" } })
    if (init.method === "POST") return Response.json({ secret: { secretKey: "DELTA", version: 1 } })
    return Response.json({
      secret: {
        secretKey: "DELTA",
        version: 1,
        secretValue: "something-else",
        environment: INFISICAL_ENVIRONMENT,
        secretPath: SCOPE_PATH,
        type: "shared",
      },
    })
  }

  const receipt = await copyOne({
    repo: REPO,
    environment: null,
    name: "DELTA",
    value: "delta-value",
    accessToken: TOKEN,
    fetchImpl,
  })
  assert.equal(receipt.outcome, "failed")
  assert.equal(receipt.reason, "readback_differs")
})

test("create refused, network error and readback failure are failed rows", async () => {
  const refused = await copyOne({
    repo: REPO,
    environment: null,
    name: "EPSILON",
    value: "v",
    accessToken: TOKEN,
    fetchImpl: fakeInfisical({ fail: { "POST EPSILON": 500 } }).fetchImpl,
  })
  assert.equal(refused.outcome, "failed")
  assert.equal(refused.reason, "create_refused")

  const broken = await copyOne({
    repo: REPO,
    environment: null,
    name: "ZETA",
    value: "v",
    accessToken: TOKEN,
    fetchImpl: fakeInfisical({ fail: { "POST ZETA": "throw" } }).fetchImpl,
  })
  assert.equal(broken.outcome, "failed")
  assert.equal(broken.reason, "create_unconfirmed")

  const unreadable = await copyOne({
    repo: REPO,
    environment: null,
    name: "ETA",
    value: "v",
    accessToken: TOKEN,
    fetchImpl: fakeInfisical({ fail: { "GET ETA": 503 } }).fetchImpl,
  })
  assert.equal(unreadable.outcome, "failed")
  assert.equal(unreadable.reason, "readback_failed")
})

test("a refused source value sends no request at all", async () => {
  const { fetchImpl, calls } = fakeInfisical()
  const receipt = await copyOne({
    repo: REPO,
    environment: null,
    name: "THETA",
    value: " trailing space",
    accessToken: TOKEN,
    fetchImpl,
  })
  assert.equal(receipt.outcome, "failed")
  assert.equal(receipt.reason, "would_be_trimmed")
  assert.deepEqual(calls, [])
})

test("an unreachable folder chain fails every row without a secret request", async () => {
  const { fetchImpl, calls } = fakeInfisical({ fail: { "POST folders": 500 } })
  const lines = []
  const { receipts, failed } = await exportScope({
    repo: REPO,
    environment: null,
    secrets: { ALPHA: "a", BETA: "b" },
    accessToken: TOKEN,
    fetchImpl,
    log: (line) => lines.push(line),
  })

  assert.deepEqual(
    receipts.map((receipt) => [receipt.name, receipt.reason]),
    [
      ["ALPHA", "folder_failed"],
      ["BETA", "folder_failed"],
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

  const { receipts, failed } = await exportScope({
    repo: REPO,
    environment: "production",
    secrets,
    accessToken: TOKEN,
    fetchImpl,
    log: (line) => lines.push(line),
    skipNames: ["COPIED_BY_REPOSITORY_JOB"],
  })

  assert.deepEqual(
    receipts.map((receipt) => [receipt.name, receipt.outcome, receipt.reason]),
    [
      ["BAD", "failed", "create_refused"],
      ["COPIED_BY_REPOSITORY_JOB", "excluded", "repository_scope"],
      ["GITHUB_TOKEN", "excluded", "platform_injected"],
      ["GOOD", "created_equal", undefined],
      ["OTHER", "created_equal", undefined],
      ["STEP1_WRITER_TOKEN", "excluded", "writer_token"],
      ["STS_SIGNING_KEY", "excluded", "sts_uts_key"],
    ],
  )
  assert.equal(failed, 1)
  assert.equal(store.get(`${ENV_PATH}\u0000GOOD`), "good-value")
  assert.equal(store.get(`${ENV_PATH}\u0000OTHER`), "other-value")
  for (const name of ["GITHUB_TOKEN", "STEP1_WRITER_TOKEN", "STS_SIGNING_KEY"]) {
    assert.equal(store.has(`${ENV_PATH}\u0000${name}`), false)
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

test("the create request body carries the value once and nothing else", async () => {
  let body
  const fetchImpl = async (url, init = {}) => {
    if (new URL(url).pathname === "/api/v2/folders") return Response.json({ folder: { id: "f" } })
    if (init.method !== "POST") {
      return Response.json({
        secret: {
          secretKey: "IOTA",
          version: 1,
          secretValue: "iota-value",
          environment: INFISICAL_ENVIRONMENT,
          secretPath: SCOPE_PATH,
          type: "shared",
        },
      })
    }
    body = JSON.parse(init.body)
    return Response.json({ secret: { secretKey: "IOTA", version: 1 } })
  }

  await copyOne({
    repo: REPO,
    environment: null,
    name: "IOTA",
    value: "iota-value",
    accessToken: TOKEN,
    fetchImpl,
  })
  assert.deepEqual(body, {
    projectId: PROJECT_ID,
    environment: INFISICAL_ENVIRONMENT,
    secretPath: SCOPE_PATH,
    type: "shared",
    secretValue: "iota-value",
  })
  assert.equal(API_BASE, "https://eu.infisical.com")
})

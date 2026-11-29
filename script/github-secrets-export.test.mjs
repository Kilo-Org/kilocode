import assert from "node:assert/strict"
import test from "node:test"

import { INFISICAL_ENVIRONMENT } from "./infisical-writer.mjs"
import {
  ORG_FOLDER,
  PREFIX_INCLUDE,
  SCOPE_ROOT,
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
    environments: { production: ["BETA", "SHARED_WITH_REPO"], release: [] },
    org: ["ORG_ONE"],
  }),
)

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
    environments: { production: ["BETA", "SHARED_WITH_REPO"], release: [] },
    org: ["ORG_ONE"],
  })
  assert.deepEqual(namesFor(LIST, null), LIST.repository)
  assert.deepEqual(namesFor(LIST, "production"), ["BETA", "SHARED_WITH_REPO"])
  assert.throws(() => namesFor(LIST, "staging"))
  for (const bad of [
    "{}",
    '{"repository":[],"environments":{}}',
    '{"repository":{},"environments":{},"org":[]}',
    '{"repository":[],"environments":{},"org":[],"x":1}',
    '{"repository":["bad-name"],"environments":{},"org":[]}',
    '{"repository":[1],"environments":{},"org":[]}',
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
  // One createFolders call for the scope: /migration-temp/ci is created exactly once.
  assert.equal(folderCalls(calls).filter((call) => JSON.parse(call.body).name === "ci").length, 1)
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
  assert.equal(folderCalls(calls).filter((call) => JSON.parse(call.body).name === "ci").length, 1)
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

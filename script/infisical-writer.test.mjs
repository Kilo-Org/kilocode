import assert from "node:assert/strict"
import test from "node:test"

import {
  EXPORT_OUTCOMES,
  INFISICAL_ENVIRONMENT,
  createFolders,
  exportSecret,
  summarizeOutcomes,
} from "./infisical-writer.mjs"

const PROJECT_ID = "8cf601df-1c5a-4c8f-9e21-7e9af6728b06" // EU project "kilo"
const PATH = "/migration-temp/workers/demo"
const TOKEN = "writer-token"

/** An Infisical stand-in holding `{ "<path>/<name>": value }`; records every call. */
function fakeInfisical(stored = {}, { createStatus } = {}) {
  const calls = []
  async function fetchImpl(url, init) {
    const { pathname, searchParams } = new URL(url)
    calls.push({ method: init.method, pathname, init })
    assert.equal(init.headers.authorization, `Bearer ${TOKEN}`)
    assert.equal(init.redirect, "manual")
    const name = decodeURIComponent(pathname.split("/").at(-1))
    if (init.method === "POST" && pathname.startsWith("/api/v4/secrets/")) {
      const body = JSON.parse(init.body)
      assert.deepEqual(Object.keys(body).sort(), ["environment", "projectId", "secretPath", "secretValue", "type"])
      assert.equal(body.projectId, PROJECT_ID)
      assert.equal(body.environment, INFISICAL_ENVIRONMENT)
      const key = `${body.secretPath}/${name}`
      if (createStatus) return Response.json({ message: "refused" }, { status: createStatus })
      if (Object.hasOwn(stored, key)) {
        return Response.json({ statusCode: 400, message: "exists" }, { status: 400 })
      }
      stored[key] = body.secretValue
      return Response.json({ secret: { secretKey: name, version: 1 } })
    }
    if (init.method === "GET") {
      assert.equal(searchParams.get("viewSecretValue"), "true")
      assert.equal(searchParams.get("expandSecretReferences"), "false")
      assert.equal(searchParams.get("includeImports"), "false")
      assert.equal(searchParams.get("environment"), INFISICAL_ENVIRONMENT)
      const key = `${searchParams.get("secretPath")}/${name}`
      if (!Object.hasOwn(stored, key)) return Response.json({ message: "nope" }, { status: 404 })
      return Response.json({ secret: { secretKey: name, secretValue: stored[key] } })
    }
    if (init.method === "POST" && pathname === "/api/v2/folders") {
      const body = JSON.parse(init.body)
      const folder = `${body.path}/${body.name}`
      if (stored[`folder:${folder}`]) return Response.json({ message: "x" }, { status: 400 })
      stored[`folder:${folder}`] = true
      return Response.json({ folder: { name: body.name } })
    }
    throw new Error(`unexpected ${init.method} ${pathname}`)
  }
  return { fetchImpl, calls, stored }
}

const run = (fake, overrides = {}) =>
  exportSecret({
    name: "API_KEY",
    secretPath: PATH,
    value: "line one\nline two\n",
    accessToken: TOKEN,
    fetchImpl: fake.fetchImpl,
    ...overrides,
  })

test("creates a missing name and confirms it by readback", async () => {
  const fake = fakeInfisical()
  assert.equal(await run(fake), "created_equal")
  assert.deepEqual(
    fake.calls.map(({ method }) => method),
    ["POST", "GET"],
  )
  assert.equal(fake.stored[`${PATH}/API_KEY`], "line one\nline two\n")
})

test("never overwrites: an existing name is compared, not replaced", async () => {
  const equal = fakeInfisical({ [`${PATH}/API_KEY`]: "line one\nline two\n" })
  assert.equal(await run(equal), "exists_equal")
  const differs = fakeInfisical({ [`${PATH}/API_KEY`]: "older" })
  assert.equal(await run(differs), "exists_differs")
  assert.equal(differs.stored[`${PATH}/API_KEY`], "older")
  assert.ok(differs.calls.every(({ method }) => method !== "PATCH" && method !== "DELETE"))
})

test("a create the readback cannot confirm fails", async () => {
  const fake = fakeInfisical()
  const original = fake.fetchImpl
  fake.fetchImpl = async (url, init) => {
    const response = await original(url, init)
    if (init.method !== "GET") return response
    return Response.json({ secret: { secretKey: "API_KEY", secretValue: "mangled" } })
  }
  assert.equal(await run(fake), "failed")
})

test("refusals, approvals and transport errors fail without throwing", async () => {
  assert.equal(await run(fakeInfisical({}, { createStatus: 403 })), "failed")
  assert.equal(await run(fakeInfisical({}, { createStatus: 400 })), "failed")
  const approval = { fetchImpl: async () => Response.json({ approval: { id: "a" } }) }
  assert.equal(await run(approval), "failed")
  const broken = {
    fetchImpl: async () => {
      throw new Error("socket reset quoting line one")
    },
  }
  assert.equal(await run(broken), "failed")
})

test("values Infisical would not store faithfully are refused before any call", async () => {
  for (const value of ["", " padded", "trailing ", "has ${REF} inside", "x".repeat(65_537)]) {
    const fake = fakeInfisical()
    assert.equal(await run(fake, { value }), "failed")
    assert.equal(fake.calls.length, 0)
  }
  for (const overrides of [
    { name: "bad-name" },
    { secretPath: "/elsewhere/demo" },
    { secretPath: "/migration-temp" },
    { accessToken: "" },
  ]) {
    const fake = fakeInfisical()
    assert.equal(await run(fake, overrides), "failed")
    assert.equal(fake.calls.length, 0)
  }
})

test("creates folders parents first and tolerates existing ones", async () => {
  const fake = fakeInfisical({ "folder:/migration-temp/workers": true })
  const results = await createFolders({
    paths: ["/migration-temp/workers/a", "/migration-temp/workers/b"],
    accessToken: TOKEN,
    fetchImpl: fake.fetchImpl,
  })
  assert.deepEqual(Object.fromEntries(results), {
    "/migration-temp/workers": "present",
    "/migration-temp/workers/a": "created",
    "/migration-temp/workers/b": "created",
  })
  assert.equal(fake.calls.length, 3)
})

test("folder creation stops on a refusal and on paths outside the export root", async () => {
  const refused = { fetchImpl: async () => new Response("", { status: 403 }) }
  await assert.rejects(
    createFolders({ paths: ["/migration-temp/x"], accessToken: TOKEN, ...refused }),
    /refused \(HTTP 403\)/,
  )
  for (const path of ["/other/x", "/migration-temp", "/migration-temp/../x"]) {
    await assert.rejects(createFolders({ paths: [path], accessToken: TOKEN, ...refused }))
  }
  await assert.rejects(createFolders({ paths: ["/migration-temp/x"], accessToken: "" }))
})

test("summarizes names-only outcomes", () => {
  assert.deepEqual(EXPORT_OUTCOMES, ["created_equal", "exists_equal", "exists_differs", "failed"])
  assert.deepEqual(summarizeOutcomes({ A: "created_equal", B: "exists_equal" }), {
    counts: { created_equal: 1, exists_equal: 1, exists_differs: 0, failed: 0 },
    complete: true,
  })
  assert.equal(summarizeOutcomes({ A: "created_equal", B: "exists_differs" }).complete, false)
  assert.equal(summarizeOutcomes({ A: "unexpected" }).counts.failed, 1)
  assert.equal(summarizeOutcomes({}).complete, false)
})

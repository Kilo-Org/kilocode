import { expect, test } from "bun:test"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { lstat, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { fileCredentials } from "../../src/kilocode/account/file"
import { accountLocation, localAccount, revokeAccount, rosterDirectory } from "../../src/kilocode/account/local"
import { withAccountStore } from "../../src/kilocode/account/store"
import { openTenantRoster } from "../../src/kilocode/account/tenant-roster"

async function fixture() {
  const root = await mkdtemp(`${tmpdir()}/kilo-roster-`)
  const sub = "roster-fixture"
  const env = "development"
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  const grants = new Map<string, string>()
  function issue(label: string) {
    const sid = randomUUID()
    const id = Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url")
    const refresh = `kilo_rt_${id}${randomBytes(32).toString("base64url")}`
    grants.set(refresh, label)
    return { sid, sub, key, refresh }
  }
  const personal = issue("personal")
  const stored = issue("stored")
  const replacement = issue("replacement")
  const revoked: string[] = []
  const exchanged: string[] = []
  let refuseStored = false
  let browserOpens = 0
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      const form = await request.formData()
      const identity = { sub, iss: url.origin, client_id: "kilo-cli", exp: Math.floor(Date.now() / 1000) + 60 }
      const raw = form.get("token") ?? form.get("refresh_token")
      const label = typeof raw === "string" ? grants.get(raw) : undefined
      if (url.pathname === "/revoke" && label) {
        revoked.push(label)
        return new Response(null, { status: 200 })
      }
      if (url.pathname === "/introspect" && label === "personal") {
        return Response.json({ ...identity, sid: personal.sid, active: true, token_type: "refresh_token", scope: "kilo-api:profile.read" })
      }
      if (url.pathname !== "/token") return new Response(null, { status: 404 })
      const scope = "session-ingest:live.register"
      const audience = "session-ingest"
      if (form.get("scope") !== scope) return Response.json({ error: "invalid_scope" }, { status: 400 })
      const exchange = form.get("grant_type") === "authorization_code" && form.get("code") === "fixture"
      exchanged.push(exchange ? "authorize" : (label ?? "unknown"))
      if (!exchange && label !== "replacement" && (label !== "stored" || refuseStored)) {
        return Response.json({ error: "invalid_grant" }, { status: 400 })
      }
      const sid = label === "stored" ? stored.sid : replacement.sid
      const claims = { ...identity, sid, scope, env, aud: audience }
      const access = { access_token: "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln", scope, expires_in: 60, token_type: "Bearer" }
      return Response.json({
        ...access,
        issued_tokens: [{ ...access, audience }],
        ...(exchange && { refresh_token: replacement.refresh, refresh_token_expires_in: 600 }),
      })
    },
  })
  const overrides = {
    XDG_DATA_HOME: root,
    XDG_RUNTIME_DIR: undefined,
    DBUS_SESSION_BUS_ADDRESS: undefined,
    KILO_CLI_UTS_ENVIRONMENT: env,
    KILO_CLI_UTS_DEV_ISSUER: server.url.origin,
  }
  const previous = Object.entries(overrides).map(([key]) => [key, process.env[key]] as const)
  for (const [key, value] of Object.entries(overrides)) {
    if (value === undefined) delete process.env[key]
    else process.env[key] = value
  }
  const { dir } = accountLocation()
  const path = rosterDirectory(dir, env, sub)
  const dispose = async () => {
    for (const [key, value] of previous) {
      if (value === undefined) delete process.env[key]
      else process.env[key] = value
    }
    await server.stop(true)
    await rm(root, { recursive: true, force: true })
  }
  try {
    for (const [location, grant] of [[dir, personal], [path, stored]] as const) {
      await withAccountStore(location, env, async (store) => {
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
      }, undefined, async () => ({ name: "file", factory: fileCredentials(location) }))
    }
    return {
      path,
      revoked,
      exchanged,
      rejectStored() { refuseStored = true },
      get authorizations() { return browserOpens },
      open: () => openTenantRoster("personal", () => {}, async (url) => {
        browserOpens++
        const params = new URL(url).searchParams
        const redirect = params.get("redirect_uri")
        const state = params.get("state")
        if (!redirect || !state) throw new Error("Invalid fixture authorization URL")
        const callback = new URL(redirect)
        callback.search = new URLSearchParams({ code: "fixture", state, iss: server.url.origin }).toString()
        expect((await fetch(callback)).status).toBe(200)
      }),
      [Symbol.asyncDispose]: dispose,
    }
  } catch (error) {
    await dispose()
    throw error
  }
}

test.skipIf(process.platform !== "linux")("account logout revokes and deletes the separate roster grant", async () => {
  await using roster = await fixture()
  const open = await roster.open()
  expect(roster.authorizations).toBe(0)
  const signal = AbortSignal.timeout(5_000)
  await expect(localAccount((store, issuer) => revokeAccount(store, issuer, signal))).resolves.toBe("signed_out")
  expect([...roster.revoked].sort()).toEqual(["personal", "stored"])
  await expect(lstat(roster.path)).rejects.toMatchObject({ code: "ENOENT" })
  await expect(open.getToken(signal)).rejects.toMatchObject({ reason: "inactive" })
})

test.skipIf(process.platform !== "linux")("a refused roster grant is replaced and the replacement survives reopening", async () => {
  await using roster = await fixture()
  roster.rejectStored()
  await roster.open()
  await roster.open()
  expect(roster.authorizations).toBe(1)
  expect(roster.exchanged).toEqual(["stored", "authorize", "replacement", "replacement"])
})

import { expect, test } from "bun:test"
import { rejects } from "node:assert/strict"
import { generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileCredentials } from "../../src/kilocode/account/file"
import { accountLocation, enroll, verifyOrganizationSelection } from "../../src/kilocode/account/local"
import { withAccountStore } from "../../src/kilocode/account/store"
import { client, type AccountClient } from "../../src/kilocode/account/uts"

const env = "development"
const PROFILE_SCOPE = "kilo-api:profile.read"
const POLICY_SCOPE = "kilo-api:permission-policy.read"
const policyOs =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : "other"

test.skipIf(process.platform === "win32")(
  "fresh enrollment to a locked organization serving managed v1 keeps the organization blocked with policy_update_required",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-managed-login-"))
    const prior = {
      HOME: process.env.HOME,
      XDG_DATA_HOME: process.env.XDG_DATA_HOME,
      KILO_CLI_UTS_ENVIRONMENT: process.env.KILO_CLI_UTS_ENVIRONMENT,
      KILO_CLI_UTS_DEV_ISSUER: process.env.KILO_CLI_UTS_DEV_ISSUER,
      KILO_CLI_UTS_DEV_PROFILE: process.env.KILO_CLI_UTS_DEV_PROFILE,
      KILO_ORG_ID: process.env.KILO_ORG_ID,
    }
    const org = randomUUID()
    const sub = "locked-v1-" + randomUUID()
    const sid = randomUUID()
    const refresh =
      "kilo_rt_" +
      Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url") +
      randomBytes(32).toString("base64url")
    const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
      .privateKey.export({ type: "pkcs8", format: "der" })
      .toString("base64url")
    const grant = { sub, sid, key, refresh }
    let policyRequests = 0
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(req) {
        const url = new URL(req.url)
        if (url.pathname === "/token") {
          const form = new URLSearchParams(await req.text())
          expect(req.headers.get("DPoP")).toBeTruthy()
          expect(form.get("grant_type")).toBe("refresh_token")
          expect(form.get("refresh_token")).toBe(refresh)
          const scope = form.get("scope")
          expect(scope === PROFILE_SCOPE || scope === POLICY_SCOPE).toBe(true)
          const bound = form.get("org") ?? undefined
          expect(scope === POLICY_SCOPE ? bound : null).toBe(scope === POLICY_SCOPE ? org : null)
          const access =
            "eyJ9." +
            Buffer.from(
              JSON.stringify({
                iss: url.origin,
                env,
                client_id: "kilo-cli",
                sub,
                sid,
                aud: "kilo-api",
                scope,
                ...(bound && { org: bound }),
                exp: Math.floor(Date.now() / 1000) + 600,
              }),
            ).toString("base64url") +
            ".c2ln"
          const standard = { access_token: access, expires_in: 600, token_type: "Bearer", scope }
          return Response.json({ ...standard, issued_tokens: [{ ...standard, audience: "kilo-api" }] })
        }
        if (url.pathname === "/api/profile" && url.searchParams.get("client_context") === "v1") {
          return Response.json({
            user: { id: sub, email: `${sub}@example.invalid`, name: "Locked" },
            organizations: [{ id: org, name: "Locked Organization", role: "member" }],
            selectedOrganizationId: org,
            hasPersonalAccount: false,
            clientContext: {
              status: "available",
              organizations: [{ id: org, managed: true }],
              lockedOrganizationId: org,
              lockedOrganization: { name: "Locked Organization", status: "available" },
            },
          })
        }
        if (url.pathname === "/api/profile") {
          return Response.json({ user: { id: sub, email: `${sub}@example.invalid`, name: "Locked" } })
        }
        if (url.pathname === `/api/organizations/${org}/policy/permission`) {
          expect(url.searchParams.get("os")).toBe(policyOs)
          policyRequests++
          return Response.json(
            { schema_version: 1, organization_id: org, revision: 1, max_age_seconds: 60, managed: true, policy: {} },
            { headers: { etag: '"locked-v1"' } },
          )
        }
        return new Response(null, { status: 404 })
      },
    })
    try {
      process.env.HOME = root
      process.env.XDG_DATA_HOME = root
      process.env.KILO_CLI_UTS_ENVIRONMENT = env
      process.env.KILO_CLI_UTS_DEV_ISSUER = server.url.origin
      process.env.KILO_CLI_UTS_DEV_PROFILE = server.url.origin + "/api/profile"
      delete process.env.KILO_ORG_ID
      const dir = accountLocation(process.platform, process.env, root).dir
      const factory = fileCredentials(dir)
      const oauth: AccountClient = {
        ...client(env),
        async acquire() {
          return grant
        },
      }
      const signal = AbortSignal.timeout(15_000)
      await rejects(verifyOrganizationSelection(org, signal)(oauth, grant, { ...grant, org }), {
        reason: "policy_update_required",
      })
      await withAccountStore(
        dir,
        env,
        async (store) => {
          const result = await enroll(
            store,
            oauth,
            "device",
            () => {},
            async () => {},
            signal,
            async (value) => {
              const validated = await oauth.profile(value, signal)
              return { result: validated.profile.email, subject: value.sub }
            },
            true,
          )
          expect(result.policy?.org).toBe(org)
        },
        factory,
        async () => ({ name: "file" as const, factory }),
      )
      await withAccountStore(
        dir,
        env,
        async (store) => {
          const record = await store.read()
          expect(record).toMatchObject({ phase: "active", grant: { sub }, policy: { org } })
        },
        factory,
        async () => ({ name: "file" as const, factory }),
      )
      const script = `
        import { Effect } from "effect"
        import { Auth } from "./src/auth"
        import { admit, resolve } from "./src/kilocode/permission/managed-context"
        import { TestConfig } from "./test/fixture/config"
        const auth = await Effect.runPromise(Auth.Service.pipe(Effect.provide(Auth.defaultLayer)))
        const state = await Effect.runPromise(resolve(auth, TestConfig.make()))
        const denied = await Effect.runPromise(Effect.flip(admit(auth, TestConfig.make())))
        console.log(JSON.stringify({
          state: { status: state.status, organization: state.organization, reason: state.reason, denial: state.denial },
          denied: { reason: denied.reason, message: denied.message },
          local: "local" in state ? state.local : null,
        }))
      `
      const child = Bun.spawn([process.execPath, "--conditions=browser", "-e", script], {
        cwd: join(import.meta.dir, "../.."),
        env: {
          ...process.env,
          HOME: root,
          XDG_DATA_HOME: root,
          KILO_CLI_UTS_ENVIRONMENT: env,
          KILO_CLI_UTS_DEV_ISSUER: server.url.origin,
          KILO_CLI_UTS_DEV_PROFILE: server.url.origin + "/api/profile",
          KILO_ORG_ID: "",
        },
        stdout: "pipe",
        stderr: "pipe",
      })
      const [exit, stdout, stderr] = await Promise.all([
        child.exited,
        new Response(child.stdout).text(),
        new Response(child.stderr).text(),
      ])
      if (exit !== 0) throw new Error("Policy check failed: " + stderr)
      const result = JSON.parse(stdout.trim().split("\n").at(-1) ?? "")
      expect(result).toMatchObject({
        state: {
          status: "unavailable",
          organization: org,
          reason: "update-required",
          denial: { reason: "policy_update_required", message: expect.stringContaining("Update Kilo") },
        },
        denied: { reason: "policy_update_required", message: expect.stringContaining("Update Kilo") },
        local: null,
      })
      expect(policyRequests).toBeGreaterThan(0)
    } finally {
      void server.stop(true)
      for (const [name, value] of Object.entries(prior)) {
        if (value === undefined) delete process.env[name]
        else process.env[name] = value
      }
      await rm(root, { recursive: true, force: true })
    }
  },
  30_000,
)

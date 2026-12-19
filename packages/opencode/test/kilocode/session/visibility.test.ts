import { expect, spyOn, test } from "bun:test"
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir as osTmpdir } from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { Database } from "@opencode-ai/core/database/database"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { ProjectV2 } from "@opencode-ai/core/project"
import { ProjectTable } from "@opencode-ai/core/project/sql"
import { AbsolutePath } from "@opencode-ai/core/schema"
import { SessionTable } from "@opencode-ai/core/session/sql"
import type { Auth } from "@/auth"
import { storeImportedSession } from "@/cli/cmd/import"
import type { Config } from "@/config/config"
import { Git } from "@/git"
import { keyringFor } from "@/kilocode/account/keyring"
import * as LocalAccount from "@/kilocode/account/local"
import { accountStoreVersion, withAccountStore } from "@/kilocode/account/store"
import { client, type Grant, type PolicyGrant } from "@/kilocode/account/uts"
import * as ManagedPermission from "@/kilocode/permission/managed-context"
import * as SessionVisibility from "@/kilocode/session/visibility"
import { SessionID } from "@/session/schema"
import { Storage } from "@/storage/storage"

const issuer = "http://localhost:8800"
const policyScope = "kilo-api:permission-policy.read"
const platform =
  process.platform === "darwin"
    ? "macos"
    : process.platform === "win32"
      ? "windows"
      : process.platform === "linux"
        ? "linux"
        : "other"

const dummyAuth = {
  get: () => Effect.succeed(undefined),
} as unknown as Auth.Interface

const dummyConfig = {
  get: () => Effect.succeed({}),
} as unknown as Config.Interface

function makeGrant(): Grant {
  const sid = randomUUID()
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  const id = Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url")
  const secret = randomBytes(32).toString("base64url")
  return { sub: `user-${randomUUID()}`, sid, refresh: `kilo_rt_${id}${secret}`, key }
}

function makePolicyToken(sub: string, sid: string, org: string) {
  const claims = {
    iss: issuer,
    env: "development",
    client_id: "kilo-cli",
    sub,
    sid,
    aud: "kilo-api",
    scope: policyScope,
    org,
    exp: Math.floor(Date.now() / 1000) + 600,
  }
  const access_token = "eyJ9." + Buffer.from(JSON.stringify(claims)).toString("base64url") + ".c2ln"
  const standard = { access_token, expires_in: 600, token_type: "Bearer", scope: policyScope }
  return Response.json({
    ...standard,
    issued_tokens: [{ ...standard, audience: "kilo-api" }],
  })
}

const key = (id: SessionID) => ["session-visibility", createHash("sha256").update(id).digest("hex")]

async function withStorage<A>(run: (storage: Storage.Interface, root: string) => Effect.Effect<A>) {
  const root = await mkdtemp(path.join(osTmpdir(), "kilo-visibility-"))
  const dir = path.join(root, "kilo-uts")
  const priorXdg = process.env.XDG_DATA_HOME
  const priorEnv = process.env.KILO_CLI_UTS_ENVIRONMENT
  const priorBackend = process.env.KILO_ACCOUNT_BACKEND
  const priorOrg = process.env.KILO_ORG_ID
  const oauth = client("development", (url, init) => globalThis.fetch(url, init))
  const location = spyOn(LocalAccount, "accountLocation").mockImplementation(() => ({ dir, env: "development" }))
  const version = spyOn(LocalAccount, "localAccountVersion").mockImplementation(() =>
    accountStoreVersion(dir, "development"),
  )
  const account = spyOn(LocalAccount, "localAccount").mockImplementation((fn) =>
    withAccountStore(dir, "development", (store) => fn(store, oauth), undefined, (saved) => keyringFor(dir, saved)),
  )
  try {
    process.env.XDG_DATA_HOME = root
    process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
    process.env.KILO_ACCOUNT_BACKEND = "file"
    delete process.env.KILO_ORG_ID
    const layer = Storage.layerFromDir(path.join(root, "storage")).pipe(
      Layer.provide(LayerNode.compile(LayerNode.group([FSUtil.node, Git.node]))),
    )
    return await Effect.runPromise(
      Effect.gen(function* () {
        const storage = yield* Storage.Service
        return yield* run(storage, root)
      }).pipe(Effect.provide(layer)),
    )
  } finally {
    account.mockRestore()
    version.mockRestore()
    location.mockRestore()
    if (priorXdg === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = priorXdg
    if (priorEnv === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
    else process.env.KILO_CLI_UTS_ENVIRONMENT = priorEnv
    if (priorBackend === undefined) delete process.env.KILO_ACCOUNT_BACKEND
    else process.env.KILO_ACCOUNT_BACKEND = priorBackend
    if (priorOrg === undefined) delete process.env.KILO_ORG_ID
    else process.env.KILO_ORG_ID = priorOrg
    await rm(root, { recursive: true, force: true })
  }
}

test("missing and legacy empty-object records show personal cost on read without stamping disk, and repair on observe", async () => {
  await withStorage((storage, root) =>
    Effect.gen(function* () {
      const grant = makeGrant()
      const dir = path.join(root, "kilo-uts")
      yield* Effect.promise(() =>
        withAccountStore(
          dir,
          "development",
          async (store) => {
            store.verify(grant.sub)
            await store.write({ phase: "active", grant })
          },
          undefined,
          (saved) => keyringFor(dir, saved),
        ),
      )

      const missing = SessionID.descending()
      expect(yield* SessionVisibility.forSessions([missing], storage, dummyAuth, dummyConfig)).toEqual({
        status: "visible",
      })
      // Read path must not stamp missing records to disk.
      expect(yield* SessionVisibility.organization(storage, missing)).toBeUndefined()
      yield* SessionVisibility.observe(missing, storage, dummyAuth, dummyConfig)
      expect(yield* SessionVisibility.organization(storage, missing)).toBeNull()

      const empty = SessionID.descending()
      yield* storage.write(key(empty), {})
      expect(yield* SessionVisibility.forSessions([empty], storage, dummyAuth, dummyConfig)).toEqual({
        status: "visible",
      })
      expect(yield* SessionVisibility.organization(storage, empty)).toBeUndefined()
      yield* SessionVisibility.observe(empty, storage, dummyAuth, dummyConfig)
      expect(yield* SessionVisibility.organization(storage, empty)).toBeNull()
      expect(yield* SessionVisibility.forSessions([empty], storage, dummyAuth, dummyConfig)).toEqual({
        status: "visible",
      })
    }),
  )
})

test("remember does not persist empty objects for unresolved org or overwrite a recorded org", async () => {
  await withStorage((storage) =>
    Effect.gen(function* () {
      const fresh = SessionID.descending()
      yield* SessionVisibility.remember(storage, fresh, undefined)
      expect(yield* storage.list(["session-visibility"])).toEqual([])

      const org = randomUUID()
      const scoped = SessionID.descending()
      yield* SessionVisibility.remember(storage, scoped, org)
      yield* SessionVisibility.remember(storage, scoped, undefined)
      expect(yield* SessionVisibility.organization(storage, scoped)).toBe(org)
    }),
  )
})

test("recorded org with hide_session_dollar_values stays restricted and mixed scopes cannot be repaired to personal", async () => {
  await withStorage((storage) =>
    Effect.gen(function* () {
      const grant = makeGrant()
      const org = randomUUID()
      const policyGrant: PolicyGrant = { ...makeGrant(), sub: grant.sub, org }
      const spy = spyOn(globalThis, "fetch").mockImplementation(
        Object.assign(
          async (input: RequestInfo | URL) => {
            const url = String(input)
            if (url === `${issuer}/token`) {
              return makePolicyToken(grant.sub, policyGrant.sid, org)
            }
            if (url === `http://localhost:3000/api/organizations/${org}/policy/permission?os=${platform}`) {
              return Response.json(
                {
                  schema_version: 2,
                  organization_id: org,
                  revision: 1,
                  max_age_seconds: 60,
                  managed: true,
                  policy: {
                    client_configuration: {
                      hide_session_dollar_values: true,
                    },
                  },
                },
                { headers: { etag: '"hide-dollars"' } },
              )
            }
            return new Response(null, { status: 404 })
          },
          { preconnect: fetch.preconnect },
        ),
      )
      try {
        yield* Effect.promise(() =>
          LocalAccount.localAccount(async (store) => {
            store.verify(grant.sub)
            await store.write({ phase: "active", grant, policy: policyGrant })
          }),
        )

        const id = SessionID.descending()
        yield* SessionVisibility.remember(storage, id, org)
        expect(yield* SessionVisibility.forSessions([id], storage, dummyAuth, dummyConfig)).toEqual({
          status: "restricted",
        })

        // Observing under the same org preserves restriction.
        yield* SessionVisibility.observe(id, storage, dummyAuth, dummyConfig)
        expect(yield* SessionVisibility.organization(storage, id)).toBe(org)
        expect(yield* SessionVisibility.forSessions([id], storage, dummyAuth, dummyConfig)).toEqual({
          status: "restricted",
        })

        // Unrecorded session observed under a hidden-dollars org becomes restricted.
        const legacy = SessionID.descending()
        yield* SessionVisibility.observe(legacy, storage, dummyAuth, dummyConfig)
        expect(yield* SessionVisibility.organization(storage, legacy)).toBe(org)
        expect(yield* SessionVisibility.forSessions([legacy], storage, dummyAuth, dummyConfig)).toEqual({
          status: "restricted",
        })

        // Switching to personal must not expose or repair a recorded org session,
        // and reading an unrecorded session under personal must not permanently stamp it personal.
        const unrecorded = SessionID.descending()
        yield* Effect.promise(() =>
          LocalAccount.localAccount(async (store) => {
            store.verify(grant.sub)
            await store.write({ phase: "active", grant })
          }),
        )
        expect(yield* SessionVisibility.forSessions([id], storage, dummyAuth, dummyConfig)).toEqual({
          status: "unavailable",
        })
        expect(yield* SessionVisibility.forSessions([unrecorded], storage, dummyAuth, dummyConfig)).toEqual({
          status: "visible",
        })

        // Switching back to the restricted org still restricts the unrecorded session.
        yield* Effect.promise(() =>
          LocalAccount.localAccount(async (store) => {
            store.verify(grant.sub)
            await store.write({ phase: "active", grant, policy: policyGrant })
          }),
        )
        expect(yield* SessionVisibility.forSessions([unrecorded], storage, dummyAuth, dummyConfig)).toEqual({
          status: "restricted",
        })

        // Back on personal: first observe mixes scopes; subsequent observes must never repair it to visible.
        yield* Effect.promise(() =>
          LocalAccount.localAccount(async (store) => {
            store.verify(grant.sub)
            await store.write({ phase: "active", grant })
          }),
        )
        yield* SessionVisibility.observe(id, storage, dummyAuth, dummyConfig)
        expect(yield* SessionVisibility.organization(storage, id)).toBeUndefined()
        expect(yield* SessionVisibility.forSessions([id], storage, dummyAuth, dummyConfig)).toEqual({
          status: "unavailable",
        })

        yield* SessionVisibility.observe(id, storage, dummyAuth, dummyConfig)
        expect(yield* SessionVisibility.organization(storage, id)).toBeUndefined()
        expect(yield* SessionVisibility.forSessions([id], storage, dummyAuth, dummyConfig)).toEqual({
          status: "unavailable",
        })
      } finally {
        spy.mockRestore()
      }
    }),
  )
})

test("transient storage read error during observe does not overwrite a recorded org scope", async () => {
  await withStorage((storage) =>
    Effect.gen(function* () {
      const org = randomUUID()
      const id = SessionID.descending()
      yield* SessionVisibility.remember(storage, id, org)

      const flaky: Storage.Interface = {
        ...storage,
        read: () =>
          Effect.fail({
            _tag: "PlatformError",
            reason: { _tag: "PermissionDenied" },
            message: "transient read failure",
          } as unknown as Storage.Error),
      }
      yield* SessionVisibility.observe(id, flaky, dummyAuth, dummyConfig)
      expect(yield* SessionVisibility.organization(storage, id)).toBe(org)
    }),
  )
})

test("imported sessions stay permanently redacted and cannot be repaired to visible by observe", async () => {
  await withStorage((storage, root) =>
    Effect.gen(function* () {
      const id = SessionID.descending()
      const projectId = ProjectV2.ID.global
      yield* Effect.gen(function* () {
        const { db } = yield* Database.Service
        yield* db
          .insert(ProjectTable)
          .values({ id: projectId, worktree: AbsolutePath.make(root), sandboxes: [] })
          .onConflictDoNothing()
          .run()
        yield* storeImportedSession(
          {
            id,
            project_id: projectId,
            slug: id,
            title: "Imported",
            version: "7.9.0",
            directory: root,
            time_created: 1,
            time_updated: 1,
          },
          [],
        )
      }).pipe(Effect.provide(Layer.merge(Database.layerFromPath(":memory:"), Layer.succeed(Storage.Service, storage))))

      yield* SessionVisibility.observe(id, storage, dummyAuth, dummyConfig)
      expect(yield* SessionVisibility.organization(storage, id)).toBeUndefined()
      expect(yield* SessionVisibility.forSessions([id], storage, dummyAuth, dummyConfig)).toEqual({
        status: "unavailable",
      })
    }),
  )
})

test("storeImportedSession rolls back when persisting redaction fails", async () => {
  await withStorage((storage, root) =>
    Effect.gen(function* () {
      const id = SessionID.descending()
      const projectId = ProjectV2.ID.global
      const failing: Storage.Interface = {
        ...storage,
        write: () =>
          Effect.fail({
            _tag: "PlatformError",
            reason: { _tag: "PermissionDenied" },
            message: "disk read-only",
          } as unknown as FSUtil.Error),
      }

      const rows = yield* Effect.gen(function* () {
        const { db } = yield* Database.Service
        yield* db
          .insert(ProjectTable)
          .values({ id: projectId, worktree: AbsolutePath.make(root), sandboxes: [] })
          .onConflictDoNothing()
          .run()
        const err = yield* Effect.flip(
          storeImportedSession(
            {
              id,
              project_id: projectId,
              slug: id,
              title: "Imported",
              version: "7.9.0",
              directory: root,
              time_created: 1,
              time_updated: 1,
            },
            [],
          ),
        )
        expect(err.message).toContain("Failed to record session visibility")
        return yield* db.select().from(SessionTable).all()
      }).pipe(Effect.provide(Layer.merge(Database.layerFromPath(":memory:"), Layer.succeed(Storage.Service, failing))))

      expect(rows).toEqual([])
    }),
  )
})

test("observe retries a previously failed redaction write so mixed state persists across restarts", async () => {
  await withStorage((storage) =>
    Effect.gen(function* () {
      const org = randomUUID()
      const id = SessionID.descending()
      yield* SessionVisibility.remember(storage, id, org)

      const failing: Storage.Interface = {
        ...storage,
        write: () =>
          Effect.fail({
            _tag: "PlatformError",
            reason: { _tag: "PermissionDenied" },
            message: "transient write failure",
          } as unknown as FSUtil.Error),
      }

      // First observe mixes scopes (org -> personal) while storage.write fails.
      yield* SessionVisibility.observe(id, failing, dummyAuth, dummyConfig)
      expect(yield* SessionVisibility.forSessions([id], storage, dummyAuth, dummyConfig)).toEqual({
        status: "unavailable",
      })
      // Disk still has the prior org record until the retry succeeds.
      expect(yield* storage.read(key(id))).toEqual({ organization: org })

      // Next observe with healthy storage persists `{ mixed: true }` to disk.
      yield* SessionVisibility.observe(id, storage, dummyAuth, dummyConfig)
      expect(yield* storage.read(key(id))).toEqual({ mixed: true })
    }),
  )
})

test("inherit propagates known scopes and permanent redaction to child and fork sessions", async () => {
  await withStorage((storage) =>
    Effect.gen(function* () {
      const org = randomUUID()
      const scoped = SessionID.descending()
      const scopedChild = SessionID.descending()
      yield* SessionVisibility.remember(storage, scoped, org)
      expect(yield* SessionVisibility.inherit(storage, scoped, scopedChild)).toBe(org)
      expect(yield* SessionVisibility.organization(storage, scopedChild)).toBe(org)

      const redacted = SessionID.descending()
      const redactedChild = SessionID.descending()
      yield* SessionVisibility.redact(storage, redacted)
      expect(yield* SessionVisibility.inherit(storage, redacted, redactedChild)).toBeUndefined()
      expect(yield* storage.read(key(redactedChild))).toEqual({ mixed: true })
      yield* SessionVisibility.observe(redactedChild, storage, dummyAuth, dummyConfig)
      expect(yield* SessionVisibility.forSessions([redactedChild], storage, dummyAuth, dummyConfig)).toEqual({
        status: "unavailable",
      })

      const unreadable = SessionID.descending()
      const unreadableChild = SessionID.descending()
      yield* storage.write(key(unreadable), { unexpected: true })
      expect(yield* SessionVisibility.inherit(storage, unreadable, unreadableChild)).toBeUndefined()
      expect(yield* storage.read(key(unreadableChild))).toEqual({ mixed: true })

      const missing = SessionID.descending()
      const missingChild = SessionID.descending()
      expect(yield* SessionVisibility.inherit(storage, missing, missingChild)).toBeUndefined()
      expect(yield* SessionVisibility.organization(storage, missingChild)).toBeUndefined()
      expect(yield* SessionVisibility.forSessions([missingChild], storage, dummyAuth, dummyConfig)).toEqual({
        status: "visible",
      })
    }),
  )
})

test("forSessions captures current account scope at most once across multiple missing sessions", async () => {
  await withStorage((storage) =>
    Effect.gen(function* () {
      const spy = spyOn(ManagedPermission, "sessionOrganization")
      try {
        const missing = [SessionID.descending(), SessionID.descending(), SessionID.descending(), SessionID.descending()]
        expect(yield* SessionVisibility.forSessions(missing, storage, dummyAuth, dummyConfig)).toEqual({
          status: "visible",
        })
        expect(spy).toHaveBeenCalledTimes(1)

        spy.mockClear()
        const known = SessionID.descending()
        yield* SessionVisibility.remember(storage, known, null)
        expect(yield* SessionVisibility.forSessions([known], storage, dummyAuth, dummyConfig)).toEqual({
          status: "visible",
        })
        expect(spy).toHaveBeenCalledTimes(0)

        spy.mockClear()
        const mixed = SessionID.descending()
        yield* SessionVisibility.redact(storage, mixed)
        expect(yield* SessionVisibility.forSessions([missing[0], mixed], storage, dummyAuth, dummyConfig)).toEqual({
          status: "unavailable",
        })
        expect(spy).toHaveBeenCalledTimes(0)
      } finally {
        spy.mockRestore()
      }
    }),
  )
})

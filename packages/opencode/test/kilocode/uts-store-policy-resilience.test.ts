import { Database } from "bun:sqlite"
import { expect, test } from "bun:test"
import { generateKeyPairSync, randomUUID } from "node:crypto"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Effect } from "effect"
import type { Auth } from "../../src/auth"
import type { Config } from "../../src/config/config"
import { keyringFor } from "../../src/kilocode/account/keyring"
import { withAccountStore } from "../../src/kilocode/account/store"
import type { Grant } from "../../src/kilocode/account/uts"
import * as Managed from "../../src/kilocode/permission/managed"
import { resolve } from "../../src/kilocode/permission/managed-context"
import * as ManagedInference from "../../src/kilocode/provider/managed-inference"

function makeGrant(): Grant {
  const sid = randomUUID()
  const key = generateKeyPairSync("ec", { namedCurve: "prime256v1" })
    .privateKey.export({ type: "pkcs8", format: "der" })
    .toString("base64url")
  const id = Buffer.from(sid.replaceAll("-", ""), "hex").toString("base64url")
  const secret = Buffer.alloc(32, 7).toString("base64url")
  return { sub: "user-" + randomUUID(), sid, refresh: `kilo_rt_${id}${secret}`, key }
}

const dummyAuth = {
  get: () => Effect.succeed(undefined),
} as unknown as Auth.Interface

const dummyConfig = {
  get: () => Effect.succeed({}),
} as unknown as Config.Interface

test("withAccountStore retries past transient BEGIN IMMEDIATE lock contention and fails cleanly at the deadline", async () => {
  const parent = await mkdtemp(join(tmpdir(), "kilo-v1-lock-retry-"))
  const dir = join(parent, "kilo-uts")
  const grant = makeGrant()
  try {
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
      },
      undefined,
      () => keyringFor(dir, "file"),
    )

    const blocker = new Database(join(dir, "development.lock.sqlite"))
    try {
      let released = false
      blocker.run("BEGIN IMMEDIATE")
      // Real SQLite BEGIN IMMEDIATE contention across two connections requires real elapsed time for the async retry loop.
      const timer = setTimeout(() => {
        released = true
        blocker.run("COMMIT")
      }, 120)
      try {
        const record = await withAccountStore(
          dir,
          "development",
          (store) => {
            expect(released).toBe(true)
            return store.read()
          },
          undefined,
          (saved) => keyringFor(dir, saved),
        )
        expect(record).toEqual({ phase: "active", grant })
      } finally {
        clearTimeout(timer)
      }

      blocker.run("BEGIN IMMEDIATE")
      await expect(
        withAccountStore(
          dir,
          "development",
          (store) => store.read(),
          undefined,
          (saved) => keyringFor(dir, saved),
          60,
        ),
      ).rejects.toThrow("Another Kilo account operation is running")
    } finally {
      try {
        blocker.run("ROLLBACK")
      } catch {
        // Already committed or rolled back.
      }
      blocker.close()
    }
  } finally {
    await rm(parent, { recursive: true, force: true })
  }
})

test.skipIf(process.platform !== "linux")(
  "keyringFor honors KILO_ACCOUNT_BACKEND=file for new enrollments while keeping pinned native custody",
  async () => {
  const dir = await mkdtemp(join(tmpdir(), "kilo-v1-backend-env-"))
  const prior = process.env.KILO_ACCOUNT_BACKEND
  try {
    process.env.KILO_ACCOUNT_BACKEND = "file"
    const fresh = await keyringFor(dir, null)
    expect(fresh.name).toBe("file")

    const pinned = await keyringFor(dir, "native")
    expect(pinned.name).toBe("native")
  } finally {
    if (prior === undefined) delete process.env.KILO_ACCOUNT_BACKEND
    else process.env.KILO_ACCOUNT_BACKEND = prior
    await rm(dir, { recursive: true, force: true })
  }
},
)

test.skipIf(process.platform !== "linux")(
  "managedSelection caches personal-account reads per version and surfaces real store errors on cold failure",
  async () => {
  const xdg = await mkdtemp(join(tmpdir(), "kilo-v1-managed-cache-"))
  const dir = join(xdg, "kilo-uts")
  const grant = makeGrant()
  const priorXdg = process.env.XDG_DATA_HOME
  const priorEnv = process.env.KILO_CLI_UTS_ENVIRONMENT
  const priorBackend = process.env.KILO_ACCOUNT_BACKEND
  try {
    process.env.XDG_DATA_HOME = xdg
    process.env.KILO_CLI_UTS_ENVIRONMENT = "development"
    process.env.KILO_ACCOUNT_BACKEND = "file"

    await withAccountStore(
      dir,
      "development",
      async (store) => {
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
      },
      undefined,
      (saved) => keyringFor(dir, saved),
    )

    // Cold read succeeds and caches the personal account for this version.
    const first = await Effect.runPromise(resolve(dummyAuth, dummyConfig))
    expect(first.status).toBe("personal")

    // Hold the SQLite lock: a cached personal-account resolve must not touch the lock or fail.
    const blocker = new Database(join(dir, "development.lock.sqlite"))
    try {
      blocker.run("BEGIN IMMEDIATE")
      const second = await Effect.runPromise(resolve(dummyAuth, dummyConfig))
      expect(second.status).toBe("personal")
    } finally {
      try {
        blocker.run("ROLLBACK")
      } catch {
        // Already rolled back.
      }
      blocker.close()
    }

    // Write a new version (rotates handle), then hold the lock so the cold read fails with account_busy.
    await withAccountStore(
      dir,
      "development",
      async (store) => {
        store.verify(grant.sub)
        await store.write({ phase: "active", grant })
      },
      undefined,
      (saved) => keyringFor(dir, saved),
    )

    const blocker2 = new Database(join(dir, "development.lock.sqlite"))
    try {
      blocker2.run("BEGIN IMMEDIATE")
      const toolResult = await Effect.runPromise(
        Effect.result(
          Managed.authorize(
            { permission: "read", patterns: ["README.md"] },
            resolve(dummyAuth, dummyConfig),
            () => Effect.succeed([]),
          ),
        ),
      )
      expect(toolResult._tag).toBe("Failure")
      if (toolResult._tag === "Failure") {
        expect(toolResult.failure.message).toContain("Another Kilo account operation is running")
        expect(toolResult.failure.message).not.toBe("Organization permission policy is unavailable.")
      }

      const inferenceResult = await Effect.runPromise(
        Effect.result(ManagedInference.check(dummyAuth, dummyConfig)({})),
      )
      expect(inferenceResult._tag).toBe("Failure")
      if (inferenceResult._tag === "Failure") {
        expect(inferenceResult.failure.message).toContain("Another Kilo account operation is running")
        expect(inferenceResult.failure.message).not.toBe("The organization policy is unavailable. Inference was not sent.")
      }
    } finally {
      try {
        blocker2.run("ROLLBACK")
      } catch {
        // Already rolled back.
      }
      blocker2.close()
    }
  } finally {
    if (priorXdg === undefined) delete process.env.XDG_DATA_HOME
    else process.env.XDG_DATA_HOME = priorXdg
    if (priorEnv === undefined) delete process.env.KILO_CLI_UTS_ENVIRONMENT
    else process.env.KILO_CLI_UTS_ENVIRONMENT = priorEnv
    if (priorBackend === undefined) delete process.env.KILO_ACCOUNT_BACKEND
    else process.env.KILO_ACCOUNT_BACKEND = priorBackend
    await rm(xdg, { recursive: true, force: true })
  }
},
)

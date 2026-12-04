import * as Admission from "@opencode-ai/core/kilocode/session-admission"
import { usesManagedKiloAccount } from "@opencode-ai/core/kilocode/managed-account-mode"
import { Credential } from "@opencode-ai/core/credential"
import { Database } from "@opencode-ai/core/database/database"
import { makeGlobalNode } from "@opencode-ai/core/effect/app-node"
import { Effect, Layer } from "effect"
import { Auth } from "@/auth"
import { Config } from "@/config/config"
import { InstanceStore } from "@/project/instance-store"
import { localAccountVersion } from "@/kilocode/account/local"
import { admit } from "@/kilocode/permission/managed-context"
import { assertUnbound, ensureBillingTable, rememberFresh } from "@/kilocode/session/execution"
import { SessionID } from "@/session/schema"
import { Storage } from "@/storage/storage"

const node = makeGlobalNode({
  service: Admission.Service,
  layer: Layer.effect(
    Admission.Service,
    Effect.gen(function* () {
      const auth = yield* Auth.Service
      const config = yield* Config.Service
      const instances = yield* InstanceStore.Service
      const credentials = yield* Credential.Service
      const { db } = yield* Database.Service
      const storage = yield* Storage.Service
      yield* ensureBillingTable(db)

      return Admission.Service.of({
        created: (id) => rememberFresh(db, SessionID.make(id)),
        check: Effect.fn("Kilo.SessionV2.admit")(function* (session, reserve = false) {
          // In UTS mode read only the local grant pointer. V2 must not mint a delegated bearer.
          const binding = yield* usesManagedKiloAccount()
            ? Effect.try({ try: localAccountVersion, catch: Admission.unavailable })
            : instances.provide({ directory: session.location.directory }, admit(auth, config))
          if (binding) yield* Admission.unavailable()
          yield* Admission.check(credentials, session)
          // Both APIs share durable history, including sessions previously pinned by V1.
          yield* assertUnbound(db, storage, SessionID.make(session.id), reserve)
        }),
      })
    }),
  ),
  deps: [Auth.node, Config.node, InstanceStore.node, Credential.node, Database.node, Storage.node],
})

export const v2Admission = [Admission.node, node] as const

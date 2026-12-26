import { Bus } from "@/bus"
import { BusEvent } from "@/bus/bus-event"
import { GlobalBus } from "@/bus/global"
import { Provider } from "@/provider/provider"
import { Session } from "@/session/session"
import { KiloSession } from "@/kilocode/session"
import { KiloSessionClose } from "@/kilocode/session/close"
import { SessionID } from "@/session/schema"
import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { MessageV2 } from "@/session/message-v2"
import { Storage } from "@/storage/storage"
import * as Log from "@opencode-ai/core/util/log"
import { IngestQueue } from "@/kilo-sessions/ingest-queue"
import { StatusSync } from "@/kilo-sessions/status-sync"
import { IngestDrain } from "@/kilo-sessions/ingest-drain"
import { clearInFlightCache, withInFlightCache } from "@/kilo-sessions/inflight-cache"
import type * as SDK from "@kilocode/sdk/v2"
import { Context, Effect, Layer, Schema } from "effect"
import { RemoteAccessError, remoteAccessError } from "@/kilo-sessions/remote-access"
import type { TenantRoster } from "@/kilocode/account/tenant-roster"
import { CloudSessionReadError, decodeCloudSessionResult } from "@kilocode/kilo-gateway"
import { Config } from "@/config/config"
import { serveAccount } from "@/kilocode/account/serve"
import { hasIngestOwnerRecord, readIngestOwner, writeIngestOwner } from "@/kilocode/session/ingest-owner"
import { AccountError, environment } from "@/kilocode/account/uts"
import { TuiEvent } from "@/server/tui-event"
import { createSessionIngestWriter } from "./session-ingest-writer"
import { InstanceState } from "@/effect/instance-state"
import { Instance } from "@/kilocode/instance"
import { iife } from "@/util/iife"
import { Vcs } from "@/project/vcs"
import { Git } from "@/git"
import { simpleGit } from "simple-git"
import { RemoteWS } from "@/kilo-sessions/remote-ws"
import { RemoteSender } from "@/kilo-sessions/remote-sender"
import { RemoteProtocol } from "@/kilo-sessions/remote-protocol"
import { buildInstanceAdvertisement } from "@/kilo-sessions/instance-advertisement"
import {
  clearSessionLink,
  enabled as prEnabled,
  loadSessionLinks,
  pruneLegacyWorktreeLinks,
  readSessionPrLink,
  recordPrCreate,
  recordPush,
} from "@/kilo-sessions/pr-link"
import type { SessionPrLink } from "@/kilo-sessions/pr-link"
import { refreshPrLink, startPrLinkPoll } from "@/kilo-sessions/pr-link-poller"
import { AttachedState } from "@/kilo-sessions/attached-state"
import { RemoteSessionLog } from "@/kilo-sessions/remote-session-log"
import { clear as clearRenameMarks } from "@/kilo-sessions/rename-adoptions"
import { KiloSessionTitle } from "@/kilocode/session/title"
import { resolveDerivedSessionStatus, type DerivedSessionStatus } from "@/kilocode/session/scheduled"
import { Wakeup } from "@/kilocode/wakeup"
import { SessionStatus } from "@/session/status"
import { Telemetry } from "@kilocode/kilo-telemetry"
import { Question } from "@/question"
import { Permission } from "@/permission"
import { withTimeout } from "@/util/timeout"
import { Snapshot } from "@/snapshot"
import { cumulativeSessionDiff } from "@/kilocode/session-portability/cumulative-diff"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppNodeBuilder } from "@opencode-ai/core/effect/app-node-builder" // kilocode_change
import { KiloShutdown } from "@/kilocode/cli/shutdown"

async function provide<R>(input: { directory: string; fn: () => R }): Promise<R> {
  const { provide } = await import("@/kilocode/instance")
  return provide(input)
}

export namespace KiloSessions {
  export const Event = {
    RemoteStatusChanged: BusEvent.define(
      "kilo-sessions.remote-status-changed",
      Schema.Struct({
        enabled: Schema.Boolean,
        connected: Schema.Boolean,
        notice: Schema.optionalKey(Schema.String),
      }),
    ),
  }

  export interface Interface {
    readonly init: () => Effect.Effect<void, unknown>
    readonly sendAgentNotification: (
      sessionID: string,
      input: { id: string; message: string },
    ) => Effect.Effect<{ ok: true } | { ok: false; reason: string }, never>
    readonly reportSessionTitle: (
      sessionID: string,
      title: string,
      opts: { generated: boolean },
    ) => Effect.Effect<{ ok: true } | { ok: false; reason: string }, never>
  }

  export class Service extends Context.Service<Service, Interface>()("@kilocode/KiloSessions") {}

  const log = Log.create({ service: "kilo-sessions" })
  const attachedLog = { warn: (msg: string, meta?: unknown) => log.warn(msg, meta as never) }

  const gitUrlKeyPrefix = "kilo-sessions:git-url:"
  const gitBranchKeyPrefix = "kilo-sessions:git-branch:"

  const ttlMs = 10_000

  /**
   * A status the relay answered with is a definitive refusal: a permanent
   * client error (4xx) other than 408 (Request Timeout) and 429 (Too Many
   * Requests). Everything else — 5xx, 408, 429, a network failure — is
   * transient and leaves the request retryable.
   */
  function refusedByRelay(status: number): boolean {
    return status >= 400 && status < 500 && status !== 408 && status !== 429
  }

  function agentNotificationTimeoutMs(): number {
    const value = process.env["KILO_AGENT_NOTIFICATION_TIMEOUT_MS"]
    return value ? Number(value) : 10_000
  }

  // Per-session in-flight bootstrap tracker so concurrent calls to
  // sendAgentNotification (and the watch(Session.Event.Created) path) share a
  // single POST /api/session call. Entries resolve to the same share record or
  // a thrown error; on bootstrap failure the rejection is captured as a
  // `{ ok:false, reason }` outcome so callers can map it to the tool's failure
  // text without re-throwing. `skipped` marks a bootstrap that never reached
  // the relay (no credentials / ingest disabled) so the create_session gate
  // below can tell "the relay refused this session" from "there was nothing to
  // refuse". `refused` marks the explicit refusal itself: only that outcome may
  // fail hosting, a transient failure must stay retryable.
  type BootstrapOutcome =
    | { ok: true; ingestPath: string }
    | { ok: false; reason: string; skipped?: true; refused?: true }
  const bootstrapInflight = new Map<string, Promise<BootstrapOutcome>>()

  // Per-session in-flight initial transcript sync. `create` registers the
  // promise here instead of firing and forgetting, so an acknowledged
  // continuation can join the full transcript before it settles an otherwise
  // empty queue. The promise resolves to an outcome: a failed full sync must
  // stay a failure so the continuation never dispatches a partial transcript.
  // `lease` is the account lease of the continuation that started the sync.
  type FullSyncOutcome = { ok: true } | { ok: false; reason: "failed" }
  const fullSyncInflight = new Map<string, Promise<FullSyncOutcome>>()
  function trackFullSync(sessionId: string, lease?: AbortSignal): Promise<FullSyncOutcome> {
    const existing = fullSyncInflight.get(sessionId)
    if (existing) return existing
    const tracked: Promise<FullSyncOutcome> = fullSync(sessionId, lease)
      .then((): FullSyncOutcome => ({ ok: true }))
      .catch((error): FullSyncOutcome => {
        log.error("share full sync failed", { sessionId, error })
        return { ok: false, reason: "failed" }
      })
      .finally(() => {
        if (fullSyncInflight.get(sessionId) === tracked) fullSyncInflight.delete(sessionId)
      })
    fullSyncInflight.set(sessionId, tracked)
    return tracked
  }

  // kilocode_change - `bootstrap` rejects with this when the relay answered the
  // ingest POST with a definitive refusal (a permanent 4xx). `trackBootstrap`
  // marks the outcome `refused` from this type, and only a refused outcome may
  // fail the create_session command: a transient failure (5xx/408/429 or a
  // network error) leaves the session hosted and retried on the next attempt.
  class RelayRefusal extends Error {}

  function clearCache() {
    // The git-url and per-directory branch caches are keyed per directory
    // (`<prefix><directory>`); only the launch-directory entry is cleared here.
    // Entries for other session directories expire via ttlMs (10 s) — there is
    // intentionally no prefix-clear API.
    clearInFlightCache(gitUrlKeyPrefix + Instance.worktree)
    clearInFlightCache(gitBranchKeyPrefix + Instance.worktree)
    legacyDenied.clear()
    legacyRetryAfter.clear()
  }

  async function model(providerID: ProviderV2.ID, modelID: ModelV2.ID) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Provider.Service.use((svc) => svc.getModel(providerID, modelID)))
  }

  // A user message's model is optional display metadata, not message data. A
  // retired or unknown provider/model must not fail the whole transcript, so a
  // model-not-found is tolerated per reference while every other provider error
  // still fails the sync. Resolved models keep their source order.
  async function models(refs: Array<{ providerID: string; modelID: string }>) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(
      Provider.Service.use((svc) =>
        Effect.all(
          refs.map((ref) =>
            svc
              .getModel(ProviderV2.ID.make(ref.providerID), ModelV2.ID.make(ref.modelID))
              .pipe(Effect.catchTag("ProviderModelNotFoundError", () => Effect.succeed(undefined))),
          ),
        ).pipe(Effect.map((rows) => rows.filter((row): row is NonNullable<typeof row> => row !== undefined))),
      ),
    )
  }

  type Client = IngestQueue.Client

  function transport(info: Session.Info): SDK.Session {
    return {
      ...info,
      summary: info.summary
        ? {
            ...info.summary,
            diffs: info.summary.diffs?.filter(
              (diff): diff is typeof diff & { file: string } => diff.file !== undefined,
            ),
          }
        : undefined,
    }
  }

  function notice(message: string) {
    log.warn(message)
    GlobalBus.emit("event", {
      directory: launchDirectory() ?? "global",
      payload: { type: TuiEvent.ToastShow.type, properties: { message, variant: "warning", duration: 10_000 } },
    })
  }

  const writer = createSessionIngestWriter({
    credential: (owner) => serveAccount.sessionIngestCredential(owner),
    notice,
  })

  const LEGACY_CLAIM_COOLDOWN_MS = 15_000
  const LEGACY_CACHE_MAX = 512
  const legacyDenied = new Set<string>()
  const legacyRetryAfter = new Map<string, number>()
  const legacyClaims = new Map<string, Promise<string | undefined>>()

  function markLegacyDenied(cache: string) {
    legacyRetryAfter.delete(cache)
    if (!legacyDenied.has(cache) && legacyDenied.size >= LEGACY_CACHE_MAX) {
      const oldest = legacyDenied.values().next().value
      if (oldest !== undefined) legacyDenied.delete(oldest)
    }
    legacyDenied.add(cache)
  }

  function markLegacyCooldown(cache: string) {
    if (!legacyRetryAfter.has(cache) && legacyRetryAfter.size >= LEGACY_CACHE_MAX) {
      const oldest = legacyRetryAfter.keys().next().value
      if (oldest !== undefined) legacyRetryAfter.delete(oldest)
    }
    legacyRetryAfter.set(cache, Date.now() + LEGACY_CLAIM_COOLDOWN_MS)
  }

  function isValidDiffResult(value: unknown): boolean {
    if (typeof value !== "object" || value === null || !("kind" in value)) return false
    return value.kind === "files" || value.kind === "too_large"
  }

  async function resolveIngestOwner(sessionId: string, expectedOwner?: string): Promise<string | undefined> {
    const { AppRuntime } = await import("@/effect/app-runtime")
    const existing = await AppRuntime.runPromise(Storage.Service.use((storage) => readIngestOwner(storage, sessionId)))
    if (existing) return expectedOwner !== undefined && existing !== expectedOwner ? undefined : existing

    // Only pre-7.9.0 sessions that already synced to cloud (`session_share` present and no
    // `session-ingest-owner` record) are eligible for server-verified ownership claiming.
    const recorded = await AppRuntime.runPromise(
      Storage.Service.use((storage) => hasIngestOwnerRecord(storage, sessionId)),
    ).catch(() => true)
    if (recorded) return undefined

    const shared = await get(sessionId).catch(() => undefined)
    if (!shared?.ingestPath) return undefined

    const target = expectedOwner ?? (await serveAccount.captureSessionIngestOwner()?.().catch(() => undefined))
    if (!target) return undefined

    const cache = `${target}:${sessionId}`
    if (legacyDenied.has(cache)) return undefined

    const until = legacyRetryAfter.get(cache)
    if (until !== undefined && Date.now() < until) return undefined

    const inflight = legacyClaims.get(cache)
    if (inflight) return inflight

    const claim = (async () => {
      try {
        const res = await serveAccount.readSessions(
          [{ procedure: "cliSessionsV2.getSessionDiff", input: { session_id: sessionId } }],
          AbortSignal.timeout(15_000),
        )
        const page = res.results.at(0)
        res.check()
        // Validate account and personal tenant BEFORE interpreting any status so an
        // organization-scoped 403 or another account's 404 never poisons the personal cache.
        if (res.owner !== target || res.organization !== null) {
          markLegacyCooldown(cache)
          return undefined
        }
        // Validate the tRPC envelope (rejects HTTP 200 carrying an embedded tRPC error).
        const decoded = decodeCloudSessionResult(page)
        if (!isValidDiffResult(decoded)) {
          markLegacyCooldown(cache)
          return undefined
        }
        legacyRetryAfter.delete(cache)
        await AppRuntime.runPromise(Storage.Service.use((storage) => writeIngestOwner(storage, sessionId, res.owner)))
        return res.owner
      } catch (err) {
        if (err instanceof CloudSessionReadError && (err.status === 403 || err.status === 404)) {
          markLegacyDenied(cache)
          return undefined
        }
        markLegacyCooldown(cache)
        log.info("legacy session ownership check skipped", {
          sessionId,
          error: err instanceof Error ? err.message : String(err),
        })
        return undefined
      } finally {
        legacyClaims.delete(cache)
      }
    })()

    legacyClaims.set(cache, claim)
    return claim
  }

  async function getClient(sessionId: string, expectedOwner?: string): Promise<Client | undefined> {
    const owner = await resolveIngestOwner(sessionId, expectedOwner)
    if (!owner) return undefined
    return writer.client(environment(process.env.KILO_CLI_UTS_ENVIRONMENT), process.env.KILO_SESSION_INGEST_URL, owner)
  }

  const shareDisabled = process.env["KILO_DISABLE_SHARE"] === "true" || process.env["KILO_DISABLE_SHARE"] === "1"
  const ingestDisabled =
    process.env["KILO_DISABLE_SESSION_INGEST"] === "true" || process.env["KILO_DISABLE_SESSION_INGEST"] === "1"
  const debugIngest =
    process.env["KILO_DEBUG_SESSION_INGEST"] === "true" || process.env["KILO_DEBUG_SESSION_INGEST"] === "1"

  const ingest = IngestQueue.create({
    getShare: async (sessionId) => {
      const existing = await get(sessionId).catch(() => undefined)
      if (existing?.ingestPath) return existing
      await ensureSharedSession(sessionId)
      return get(sessionId).catch(() => undefined)
    },
    getClient,
    log: {
      ...(debugIngest ? { info: log.info.bind(log) } : {}),
      error: log.error.bind(log),
    },
    onAuthError: () => {
      // Non-retryable until credentials are fixed.
      // Clearing caches prevents repeated use of a now-invalid token/client.
      clearCache()
    },
  })

  // Process-level once-guard: overlapping shutdown paths must not double-POST.
  // Do not call from per-directory instance finalizers — wrong granularity.
  // Never-reject: serve/worker await this unguarded before dispose/stop.
  const drainIngest = IngestDrain.create(
    () => ingest.drain(),
    (err) => log.warn("ingest drain failed", { err }),
  )
  KiloShutdown.register(drainIngest)

  // Process-level, like the ingest drain: every exit path (Ctrl-C on
  // `kilo remote`, TUI quit) closes the remote sessions this run started and
  // still hosts, so a finished run always leaves an end line for what ran.
  KiloShutdown.register(() => RemoteSessionLog.endAll(log, "shutdown"))

  export async function drainIngestForShutdown() {
    await drainIngest()
  }

  export type ContinuationSyncResult =
    | { ok: true }
    | { ok: false; reason: "disabled" | "signed_out" | "no_share" | "failed" }

  /**
   * Acknowledged ingest sync for Continue-in-Cloud. Every requested session must
   * be shared and flushed with a successful acknowledgement — including the
   * initial transcript — or the whole preparation fails. Only sessions owned by
   * `owner`, the account that requested the continuation, are synced, and
   * `signal` (that account's lease) stops the wait once the account changes.
   * A share bootstrap or initial transcript this sync starts is bound to the
   * lease too: once it retires, the bootstrap records no share and the
   * transcript is never enqueued. One deadline bounds auth/client resolution,
   * the share bootstrap, the transcript, and the settle; a rejected or
   * timed-out part fails the whole wait so Cloud is never called with a
   * partial transcript. It never calls `drain()`, which permanently shuts the
   * queue down after a best-effort attempt.
   */
  export async function syncForContinuation(
    sessionIDs: string[],
    opts: { owner: string; signal: AbortSignal; timeoutMs?: number },
  ): Promise<ContinuationSyncResult> {
    if (ingestDisabled || shareDisabled) return { ok: false, reason: "disabled" }

    const timeoutMs = opts.timeoutMs ?? 15_000
    const deadline = Date.now() + timeoutMs
    const { signal } = opts

    // Bound a promise by the shared deadline and the account lease. A rejection
    // and a missed deadline are distinct failures (`timedOut`); an account
    // change fails the wait too. The timer and listener are always cleared so
    // a settled wait leaves nothing pending.
    const bound = async <T>(task: Promise<T>): Promise<{ ok: true; value: T } | { ok: false; timedOut: boolean }> => {
      const stop = Promise.withResolvers<{ ok: false; timedOut: boolean }>()
      const timer = setTimeout(() => stop.resolve({ ok: false, timedOut: true }), Math.max(0, deadline - Date.now()))
      timer.unref?.()
      const abort = () => stop.resolve({ ok: false, timedOut: false })
      if (signal.aborted) abort()
      signal.addEventListener("abort", abort, { once: true })
      try {
        return await Promise.race([
          task.then(
            (value): { ok: true; value: T } => ({ ok: true, value }),
            (): { ok: false; timedOut: boolean } => ({ ok: false, timedOut: false }),
          ),
          stop.promise,
        ])
      } finally {
        clearTimeout(timer)
        signal.removeEventListener("abort", abort)
      }
    }

    const unique = [...new Set(sessionIDs)]
    for (const id of unique) {
      const client = await bound(getClient(id, opts.owner))
      if (!client.ok) return { ok: false, reason: "failed" }
      if (!client.value) return { ok: false, reason: "signed_out" }
      const existing = await bound(get(id).catch(() => undefined))
      if (!existing.ok) return { ok: false, reason: existing.timedOut ? "failed" : "no_share" }
      if (existing.value?.ingestPath) continue

      // A share that never reaches the relay (skipped bootstrap) or is refused
      // leaves no ingest path: the session cannot be acknowledged, so fail.
      const shared = await bound(ensureSharedSession(id, signal))
      if (!shared.ok) {
        log.warn("continuation sync unavailable", { sessionId: id, timedOut: shared.timedOut })
        return { ok: false, reason: shared.timedOut ? "failed" : "no_share" }
      }
      const created = await bound(get(id).catch(() => undefined))
      if (!created.ok) return { ok: false, reason: created.timedOut ? "failed" : "no_share" }
      if (!created.value?.ingestPath) return { ok: false, reason: "no_share" }
    }

    // The initial transcript must be enqueued and acknowledged. A rejected or
    // timed-out full sync is a failed acknowledged sync, never a success.
    for (const id of unique) {
      const synced = await bound(trackFullSync(id, signal))
      if (!synced.ok || !synced.value.ok) {
        log.warn("continuation full sync did not complete", { sessionId: id })
        return { ok: false, reason: "failed" }
      }
    }

    const settled = await ingest.settle(unique, Math.max(0, deadline - Date.now()), signal)
    if (!settled.ok) {
      log.warn("continuation sync did not settle", { sessions: unique.length, reason: settled.reason })
      return { ok: false, reason: "failed" }
    }
    return { ok: true }
  }

  /** The organization a session's ingest rows belong to, or undefined for a personal account. */
  export async function organizationForSession(_sessionId: string): Promise<string | undefined> {
    return undefined
  }

  /** @internal - lifecycle regression coverage */
  export function _queueIngestForTest(sessionId: string) {
    return ingest.sync(sessionId, [{ type: "session_status", data: { status: "idle" } }])
  }

  const remoteEnabled = process.env["KILO_REMOTE"] === "1"
  let remote: { conn: RemoteWS.Connection; sender: RemoteSender.Sender; register: (id: string) => Promise<void> } | undefined
  let enabling: Promise<void> | undefined
  // The roster the running relay was enabled with: undefined is the account-wide relay.
  let remoteTenant: TenantRoster["tenant"] | undefined
  let remoteSeq = 0
  // kilocode_change - K1 W1: module-level instance advertisement flag.
  // `enableRemote` can be triggered either by the explicit `kilo remote` command
  // or by bootstrap auto-enable (`KILO_REMOTE=1` / `remote_control` config); it
  // is idempotent/coalescing, so passing an {instance} arg on one specific call
  // would race with whichever call happens first. A module-level flag flipped
  // by either caller is the only race-free way to advertise the instance.
  let instanceAdvertisement: RemoteProtocol.InstanceAdvertisement | undefined
  // Retain the latest viewer-reported attached set across remote disable/enable
  // cycles: `disableRemote()` resets `attachedState`, while `KiloViewers`
  // deduplicates unchanged snapshots and will not re-push the same open tabs.
  let lastPresenceIds: readonly string[] = []
  // Separate presence-owned attached session ids from newly-created (pending)
  // session announcements so a concurrent presence update cannot drop a pending
  // id and a heartbeat failure cannot delete a presence-owned id. The heartbeat
  // closure requires a live connection; a failed heartbeat is never proof of ownership.
  const attachedState = AttachedState.create({
    heartbeat: (opts) =>
      remote ? remote.conn.heartbeat(opts) : Promise.reject(new Error("attachRemoteSession: no remote connection")),
    log: attachedLog,
  })

  // kilocode_change - locally started sessions never announce to the remote
  // connection, so the mobile live list (fed by per-connection attached ids)
  // never shows them. Announce on the first turn (idempotent via
  // AttachedState.announce) and detach on dispose, mirroring the create_session
  // / exit_cli lifecycle for app-spawned sessions. Both are never-reject: the
  // fire-and-forget event handlers log failures instead of surfacing them.
  // Per-session in-flight local announce tracker. A delete that races the
  // announce — while it awaits the in-flight enable, or while the attach
  // heartbeat is in flight — must converge on the same outcome instead of
  // no-oping and leaving the dead id attached forever. `deleted` is set by
  // detachLocalSession so an announce that has not yet attached can skip.
  type LocalAnnounce = { promise: Promise<void>; deleted: boolean }
  const localAnnounceInflight = new Map<string, LocalAnnounce>()

  async function announceLocalSession(id: string) {
    const existing = localAnnounceInflight.get(id)
    if (existing) {
      await existing.promise
      return
    }
    const entry: LocalAnnounce = { promise: Promise.resolve(), deleted: false }
    localAnnounceInflight.set(id, entry)
    entry.promise = doAnnounceLocalSession(id, entry)
    await entry.promise
  }

  async function doAnnounceLocalSession(id: string, entry: LocalAnnounce) {
    try {
      // Do not announce when remote is disabled. A first turn that races
      // bootstrap auto-enable waits for the in-flight enable so the session
      // still lands in the live list.
      if (!remote && !enabling) return
      const inflight = enabling
      if (inflight) {
        await inflight.catch(() => undefined)
        if (!remote) return
      }
      // A delete that fired while we awaited the enable must cancel this
      // announce so the dead session never lands in the live list.
      const host = remote
      if (!host || entry.deleted || attachedState.has(id)) return
      await host.register(id)
      if (!entry.deleted && remote === host) await attachedState.announce(id, { confirmOwnership: true })
    } catch (error) {
      log.warn("local session announce failed", { sessionID: id, error: String(error) })
    } finally {
      if (localAnnounceInflight.get(id) === entry) localAnnounceInflight.delete(id)
    }
  }

  // kilocode_change - detach a locally announced session on dispose so it leaves
  // the live list. No-op for an unowned id (e.g. an app-spawned session already
  // detached via exit_cli). Detaches the raw attached state without touching
  // SessionStatus, because the session row is already gone on delete.
  async function detachLocalSession(id: string) {
    try {
      // Converge with an in-flight announce: mark it deleted so it skips the
      // attach, then wait for it to settle. If it already attached (the delete
      // raced the attach heartbeat), the ownership check below still sees it
      // and detaches it. Without this, a delete during the enable await no-ops
      // (the id is not yet attached) and the announce then attaches the dead
      // session forever.
      const announce = localAnnounceInflight.get(id)
      if (announce) {
        announce.deleted = true
        await announce.promise
      }
      if (!hasRemoteSession(id)) return
      await attachedState.detach(id)
    } catch (error) {
      log.warn("local session detach failed", { sessionID: id, error: String(error) })
    }
  }

  const statuses = StatusSync.create()

  // Shared attention/status resolution for ingest sync and the remote heartbeat.
  // The precedence lives in kilocode/session/scheduled so the HTTP status
  // endpoint derives the same result.
  type DerivedStatus = { status: DerivedSessionStatus; scheduledAt?: string }

  function deriveStatus(sessionID: string, override?: SessionStatus.Info) {
    return Effect.gen(function* () {
      const permissions = yield* Permission.Service.use((svc) => svc.list())
      if (permissions.some((p) => p.sessionID === sessionID)) return { status: "permission" as const }

      const questions = yield* Question.Service.use((svc) => svc.list())
      if (questions.some((q) => q.sessionID === sessionID)) return { status: "question" as const }

      const id = SessionID.make(sessionID)
      const status = override ?? (yield* SessionStatus.Service.use((svc) => svc.get(id)))
      const due = status.type === "idle" ? yield* Wakeup.Service.use((svc) => svc.scheduled()) : undefined
      const scheduledAt = due?.get(id)
      const derived = resolveDerivedSessionStatus({
        hasPermission: false,
        hasQuestion: false,
        statusType: status.type,
        scheduledAt,
      })
      return derived === "scheduled" && scheduledAt !== undefined
        ? { status: derived, scheduledAt: new Date(scheduledAt).toISOString() }
        : { status: derived }
    })
  }

  function deriveAndSyncStatus(sessionID: string, derived: DerivedStatus, occurredAt: string) {
    const data = statuses.record(sessionID, derived, occurredAt)
    return ingest.sync(sessionID, [{ type: "session_status", data }])
  }

  // kilocode_change - PR link advertise: a PR is linked to a session only on
  // hard evidence the session itself produced (it created the PR or pushed its
  // head branch), stored per session. The heartbeat reads each advertised
  // session's own link and ingests its triple; it never resolves one worktree
  // link and fans it out to every session in the checkout. A wrong link is
  // worse than no link, so no branch-name discovery and no text scraping.
  type PrLinkTriple = {
    platform: string | null
    prUrl: string | null
    prNumber: number | null
    // The evidence contract shared with the Kilo-Org/cloud item: the branch the
    // session pushed and the commit it pushed. Null on a clear. Kept optional to
    // older backends by sending them alongside the three legacy keys.
    headRef: string | null
    headSha: string | null
  }

  function tripleOf(record: SessionPrLink): PrLinkTriple {
    return {
      platform: record.link.platform,
      prUrl: record.link.prUrl,
      prNumber: record.link.prNumber,
      headRef: record.headRef ?? null,
      headSha: record.headSha ?? null,
    }
  }

  // An all-null triple withdraws the session's link on the backend. The three
  // legacy keys stay first so older backends keep working.
  const clearedTriple: PrLinkTriple = {
    platform: null,
    prUrl: null,
    prNumber: null,
    headRef: null,
    headSha: null,
  }

  // Last triple synced per session id so the ~10s heartbeat does not re-ingest
  // an unchanged link. Module-level (process-wide) like the instance advertisement.
  const lastPrLinkTriple = new Map<string, string>()

  async function syncPrLinkTriple(sessionId: string, triple: PrLinkTriple) {
    const key = JSON.stringify(triple)
    if (lastPrLinkTriple.get(sessionId) === key) return
    // The queue drops items without a share. Leave those triples retryable
    // until bootstrap completes, just as ingest.sync does for a missing client.
    if (!(await readShare(sessionId))) return
    const accepted = await ingest.sync(sessionId, [{ type: "session_pr_link", data: triple }])
    if (accepted) lastPrLinkTriple.set(sessionId, key)
  }

  // Ingest stored evidence without a remote heartbeat. Withdraw an absent
  // record only if this process previously ingested the session's link.
  async function syncPrLinkForSession(sessionId: string) {
    const record = await readSessionPrLink(sessionId)
    await syncSessionPrLink(sessionId, record, new Set())
  }

  // Sessions already cleared by the legacy sweep this process.
  const legacyPruned = new Set<string>()

  // Advertise and ingest the session's own link, or withdraw it when the session
  // no longer owns one. A session that never had a link stays silent unless the
  // legacy sweep is clearing a link it inherited from the dropped worktree
  // records: `pending` names exactly the sessions that existed when the
  // migration ran, so a session first advertised on a later heartbeat still gets
  // its one clear.
  async function syncSessionPrLink(sessionId: string, record: SessionPrLink | undefined, pending: Set<string>) {
    if (record) {
      await syncPrLinkTriple(sessionId, tripleOf(record))
      // A candidate that already owns a real link owes no clear, so settle it
      // now. Otherwise it never reaches `legacyPruned`, `settleLegacyPrLinks`
      // can never satisfy its loop, and the persisted `{ pending }` set is
      // re-read on every later process.
      if (pending.has(sessionId)) legacyPruned.add(sessionId)
      return
    }
    const sent = lastPrLinkTriple.get(sessionId)
    if (sent !== undefined && sent !== JSON.stringify(clearedTriple)) {
      await syncPrLinkTriple(sessionId, clearedTriple)
      return
    }
    if (pending.has(sessionId) && !legacyPruned.has(sessionId)) {
      await syncPrLinkTriple(sessionId, clearedTriple)
      legacyPruned.add(sessionId)
    }
  }

  // One migration per process: drop the per-worktree recorded links an older CLI
  // wrote (they were never per-session evidence) and return the sessions that
  // must each receive one clear. The candidate set is every session the project
  // knew when the migration ran, persisted under a Storage marker, because a
  // session may be first advertised on a heartbeat after the prune; writing the
  // marker "done" on the first heartbeat would leave those sessions with the
  // stale, inherited link. A marker already carried over (or `true`) means the
  // prune has run and the persisted candidates are still owed their clear.
  type PrMigrationMarker = true | { pending: string[] }
  const prMigrationKey = ["session_pr_link_migration", "legacy-worktree-prune"]
  let prMigration: Promise<Set<string>> | undefined
  let prMigrationSettled = false

  async function readMarker(): Promise<PrMigrationMarker | undefined> {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Storage.Service.use((svc) => svc.read<PrMigrationMarker>(prMigrationKey))).catch(
      () => undefined,
    )
  }

  async function writeMarker(value: PrMigrationMarker): Promise<void> {
    const { AppRuntime } = await import("@/effect/app-runtime")
    await AppRuntime.runPromise(Storage.Service.use((svc) => svc.write(prMigrationKey, value))).catch(() => undefined)
  }

  async function pruneLegacyPrLinks(): Promise<Set<string>> {
    if (prMigration) return prMigration
    prMigration = (async () => {
      const marker = await readMarker()
      if (marker === true) return new Set<string>()
      if (marker && Array.isArray(marker.pending)) return new Set(marker.pending)

      const pruned = await pruneLegacyWorktreeLinks()
      if (pruned === 0) {
        await writeMarker(true)
        return new Set<string>()
      }
      const { AppRuntime } = await import("@/effect/app-runtime")
      const candidates = await AppRuntime.runPromise(Session.Service.use((svc) => svc.list())).then(
        (list) => [...new Set(list.map((s) => s.id))],
        () => [] as string[],
      )
      if (candidates.length === 0) {
        await writeMarker(true)
        return new Set<string>()
      }
      await writeMarker({ pending: candidates })
      return new Set(candidates)
    })().catch(() => new Set<string>())
    return prMigration
  }

  // Record the migration done once every session that existed at the migration
  // has been sent its clear. A candidate that was never advertised stays
  // pending, so if it resurfaces later it still receives its one clear instead
  // of inheriting the dropped worktree link.
  async function settleLegacyPrLinks(pending: Set<string>) {
    if (prMigrationSettled || pending.size === 0) return
    for (const sessionId of pending) if (!legacyPruned.has(sessionId)) return
    prMigrationSettled = true
    await writeMarker(true)
  }

  /** @internal - test-only: forget the migration so an upgrade can be replayed */
  export async function _resetPrLinkMigrationForTests() {
    prMigration = undefined
    prMigrationSettled = false
    legacyPruned.clear()
    const { AppRuntime } = await import("@/effect/app-runtime")
    await AppRuntime.runPromise(Storage.Service.use((svc) => svc.remove(prMigrationKey))).catch(() => undefined)
  }

  // Only a host CLI's create subcommand names a new PR; a listing (`gh pr list`),
  // a view, a review, or a pasted link is a mention. `gh api` counts only when it
  // POSTs to the pulls collection.
  function isPrCreateCommand(command: string): boolean {
    if (/(?:^|[\s;&|(])gh\s+pr\s+create(?:\s|$)/.test(command)) return true
    if (/(?:^|[\s;&|(])glab\s+mr\s+create(?:\s|$)/.test(command)) return true
    if (/(?:^|[\s;&|(])hub\s+pull-request(?:\s|$)/.test(command)) return true
    return (
      /(?:^|[\s;&|(])gh\s+api\b/.test(command) &&
      /\/pulls\b/.test(command) &&
      /(?:-X\s*POST|--method[=\s]+POST|-f\b|--field\b|--raw-field\b)/.test(command)
    )
  }

  function isPushCommand(command: string): boolean {
    return /(?:^|[\s;&|(])git\s+push(?:\s|$)/.test(command)
  }

  async function diffItem(sessionId: SessionID, local: Snapshot.FileDiff[]): Promise<IngestQueue.Data> {
    const { AppRuntime } = await import("@/effect/app-runtime")
    const data = await AppRuntime.runPromise(
      Storage.Service.use((storage) => cumulativeSessionDiff(storage, sessionId, local)),
    )
    return { type: "session_diff", data }
  }

  async function metadataItem(session: Session.Info): Promise<IngestQueue.Data> {
    return { type: "kilo_meta", data: await meta(session.id, session) }
  }

  export const layer: Layer.Layer<Service, never, Config.Service | Session.Service> = Layer.effect(
    Service,
    Effect.gen(function* () {
      const config = yield* Config.Service
      const sessions = yield* Session.Service

      const reportSessionTitle: Interface["reportSessionTitle"] = () =>
        Effect.succeed({ ok: false, reason: "not_available_in_this_mode" })

      const state = yield* InstanceState.make(
        Effect.fn("KiloSessions.state")(function* (ctx) {
          if (ingestDisabled) return

          // Register event callbacks into a type→callback dispatch map, drained by a single
          // GlobalBus listener installed below. GlobalBus is the unified channel that receives BOTH legacy Bus
          // emissions (TurnOpen/TurnClose) and EventV2Bridge emissions (upstream moved Session/Message/Question/
          // Status/Permission events to EventV2, which publishes only to GlobalBus, not the legacy typed Bus).
          // Both channels emit the same { payload: { id, type, properties } } shape.
          const handlers = new Map<string, (evt: { properties: any }) => unknown | Promise<unknown>>()
          const watch = <D extends { type: string }>(
            def: D,
            fn: (evt: { properties: any }) => unknown | Promise<unknown>,
          ) => {
            handlers.set(def.type, fn)
          }

          const tracked = new Set<string>()
          yield* sessions.list().pipe(
            Effect.map((list) => {
              for (const s of list) {
                if (s.directory === ctx.directory) tracked.add(s.id)
              }
            }),
            Effect.orElseSucceed(() => undefined),
          )
          watch(Session.Event.Created, (evt) => {
            const info = evt.properties.info
            const sessionID = info.id
            tracked.add(sessionID)
            const derived = sample(sessionID)
            if (derived) statuses.record(sessionID, derived)
            return create(sessionID).catch((error) => log.error("share init create failed", { sessionID, error }))
          })
          watch(Session.Event.Updated, async (evt) => {
            const sessionID = evt.properties.sessionID
            const session = await Effect.runPromise(sessions.get(sessionID).pipe(Effect.orElseSucceed(() => null)))
            if (!session) return
            await ingest.sync(sessionID, [await metadataItem(session), { type: "session", data: transport(session) }])
          })
          watch(Session.Event.Deleted, (evt) => {
            const sessionID = evt.properties.sessionID
            statuses.delete(sessionID)
            tracked.delete(sessionID)
            if (prEnabled()) {
              lastPrLinkTriple.delete(sessionID)
              legacyPruned.delete(sessionID)
              // Drop the persisted link so it does not outlive the session.
              void clearSessionLink(sessionID)
            }
            clearRenameMarks(sessionID)
            KiloSessionTitle.clear(sessionID)
            // kilocode_change - detach a locally announced session on dispose.
            void detachLocalSession(sessionID)
            // The row is gone, so this run stops hosting it. No-op unless this
            // run started the session (see RemoteSessionLog.end).
            RemoteSessionLog.end(log, { sessionID, reason: "deleted" })
          })
          watch(MessageV2.Event.Updated, async (evt) => {
            await ingest.sync(evt.properties.info.sessionID, [{ type: "message", data: evt.properties.info }])
            if (evt.properties.info.role !== "user") return
            const mdl = await model(evt.properties.info.model.providerID, evt.properties.info.model.modelID)
            await ingest.sync(evt.properties.info.sessionID, [{ type: "model", data: [mdl] }])
          })
          watch(MessageV2.Event.PartUpdated, async (evt) => {
            const part = evt.properties.part
            await ingest.sync(part.sessionID, [{ type: "part", data: part }])
            if (!prEnabled()) return
            // kilocode_change - A PR is linked only on the session's own hard
            // evidence: the session ran a create command whose output returned
            // the PR URL, it pushed the PR's head branch, or it explicitly
            // linked the PR with link_pr. Agent text, a
            // listing (`gh pr list`), a view, or a review is a mention, never a
            // link, so only a completed evidence-producing tool is read.
            if (part.type !== "tool" || part.state.status !== "completed") return
            if (part.tool === "link_pr") return syncPrLinkForSession(part.sessionID)
            if (part.tool !== "bash" && part.tool !== "shell") return
            const raw = part.state.input["command"]
            const command = typeof raw === "string" ? raw : undefined
            if (!command) return
            if (isPrCreateCommand(command)) {
              await recordPrCreate(part.sessionID, Instance.worktree, part.state.output)
              return syncPrLinkForSession(part.sessionID)
            }
            if (isPushCommand(command)) {
              await recordPush(part.sessionID, Instance.worktree, command, part.state.output)
              await syncPrLinkForSession(part.sessionID)
            }
          })
          watch(Session.Event.Diff, async ({ properties: { sessionID, diff } }) => {
            return ingest.sync(sessionID, [await diffItem(sessionID, diff)])
          })
          watch(Session.Event.TurnOpen, (evt) => {
            const sessionID = evt.properties.sessionID
            // kilocode_change - announce a locally started session on its first
            // turn so it appears in the mobile live list.
            void announceLocalSession(sessionID)
            return ingest.sync(sessionID, [{ type: "session_open", data: {} }])
          })
          watch(Session.Event.TurnClose, (evt) => {
            // Relayed remote closes reach GlobalBus as decoded JSON, so the shape is checked here too.
            const close = KiloSessionClose.bound(evt.properties)
            if (!close) return undefined
            // The local event keeps any SessionID; only the upload needs the ingest route's session ID shape.
            if (!KiloSessionClose.uploadable(close.sessionID)) return undefined
            return ingest.sync(close.sessionID, [
              { type: "session_close", data: { reason: close.reason, ...KiloSessionClose.hints(close) } },
            ])
          })

          const { AppRuntime } = yield* Effect.promise(() => import("@/effect/app-runtime"))
          // Warm the instance caches so observing a transition never yields between its inputs.
          yield* Effect.promise(() =>
            AppRuntime.runPromise(
              Effect.all([
                Permission.Service.use((svc) => svc.list()),
                Question.Service.use((svc) => svc.list()),
                SessionStatus.Service.use((svc) => svc.list()),
                Wakeup.Service.use((svc) => svc.scheduled()),
              ]),
            ),
          )
          // A read that cannot finish synchronously (e.g. a cache re-initialized after warm-up) has no
          // event-time state; callers then leave the onset unknown instead of failing the dispatcher.
          const sample = (sessionID: string, status?: SessionStatus.Info) =>
            iife(() => {
              try {
                return AppRuntime.runSync(deriveStatus(sessionID, status))
              } catch (error) {
                log.warn("status not derivable synchronously", { sessionID, error: String(error) })
              }
            })
          for (const sessionID of tracked) {
            const derived = sample(sessionID)
            if (derived) statuses.record(sessionID, derived)
          }

          const sync = (evt: { properties: { sessionID: string; status?: SessionStatus.Info } }) => {
            const occurredAt = new Date().toISOString()
            const sessionID = evt.properties.sessionID
            tracked.add(sessionID)
            // Status is published before busy/retry is stored; the event wins over that stale map entry.
            const derived = sample(sessionID, evt.properties.status)
            if (derived) return deriveAndSyncStatus(sessionID, derived, occurredAt)
            // Without a same-tick read the event's onset is unknown, so only the live state is sent.
            return statuses
              .event(sessionID, () => AppRuntime.runPromise(deriveStatus(sessionID, evt.properties.status)))
              .then((data) => ingest.sync(sessionID, [{ type: "session_status", data }]))
          }
          watch(SessionStatus.Event.Status, sync)
          watch(Question.Event.Asked, sync)
          watch(Question.Event.Replied, sync)
          watch(Question.Event.Rejected, sync)
          watch(Permission.Event.Asked, sync)
          watch(Permission.Event.Replied, sync)

          // One GlobalBus listener drains the dispatch map. This state is cached per-directory
          // (InstanceState), matching the per-directory legacy Bus PubSub it replaced, so we filter process-wide
          // GlobalBus events down to this instance's directory. A single listener (vs one per event type) keeps
          // us well under GlobalBus's max-listeners cap when several worktrees are active.
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              const handler = (event: { directory?: string; payload?: { type?: string; properties?: unknown } }) => {
                if (event.directory !== ctx.directory) return
                const type = event.payload?.type
                if (type === undefined) return
                const fn = handlers.get(type)
                if (!fn) return
                // Instance.restore: handlers run async work after the emitting fiber's
                // synchronous window, where fiber-scoped InstanceRef is no longer visible.
                // Promise.try-equivalent: a synchronous handler throw must not escape into GlobalBus.emit,
                // where it would fail the publisher and skip later listeners.
                new Promise((resolve) =>
                  resolve(Instance.restore(ctx, () => fn({ properties: event.payload!.properties }))),
                ).catch((cause) => log.error("subscriber failed", { type, cause }))
              }
              GlobalBus.on("event", handler)
              return handler
            }),
            (handler) => Effect.sync(() => void GlobalBus.off("event", handler)),
          )

          // One PR check per instance start plus one every 5 minutes. Never on a
          // session update and never once per heartbeat/request.
          if (prEnabled()) {
            yield* Effect.acquireRelease(
              Effect.sync(() =>
                startPrLinkPoll(() =>
                  Instance.restore(ctx, async () => {
                    // Preserve evidence from the previous process before refresh can remove it.
                    for (const sessionID of tracked) await syncPrLinkForSession(sessionID)
                    await refreshPrLink()
                    for (const sessionID of tracked) await syncPrLinkForSession(sessionID)
                  }),
                ),
              ),
              (stop) => Effect.sync(stop),
            )
          }

          const cfg = yield* config.getGlobal()
          if (remoteEnabled || cfg.remote_control) {
            yield* Effect.sync(
              () => void enableRemote().catch((err) => log.warn("remote not enabled", { error: String(err) })),
            )
          }
          yield* Effect.addFinalizer(() =>
            Effect.sync(() => {
              for (const sessionID of tracked) statuses.delete(sessionID)
              disableRemote("shutdown")
            }),
          )
        }),
      )

      const init = Effect.fn("KiloSessions.init")(function* () {
        yield* InstanceState.get(state)
      })

      const sendAgentNotification = Effect.fn("KiloSessions.sendAgentNotification")(function* (
        sessionID: string,
        input: { id: string; message: string },
      ) {
        if (ingestDisabled) {
          return { ok: false, reason: "not_connected" } as const
        }

        const readiness = yield* Effect.tryPromise({
          try: () =>
            withTimeout(
              resolveReadiness(sessionID),
              agentNotificationTimeoutMs(),
              "agent notification readiness timed out",
            ),
          catch: () => ({ ok: false, reason: "not_connected" }) as const,
        }).pipe(Effect.catch((value) => Effect.succeed(value)))

        if (!readiness.ok) return readiness
        return yield* Effect.promise(() =>
          postAgentNotification(sessionID, readiness.ingestPath, readiness.client, input),
        )
      })

      return Service.of({ init, sendAgentNotification, reportSessionTitle })
    }),
  )

  export const defaultLayer = layer.pipe(
    Layer.provide(Bus.layer),
    Layer.provide(AppNodeBuilder.build(Config.node)),
    Layer.provide(Session.defaultLayer),
  )

  // No-op service for unit tests. Avoids touching the real Bus/Config/Session
  // graph and never initiates bootstrap or POSTs. `sendAgentNotification` reports `not_connected`
  // so tests can assert the failure-text path without mocking fetch.
  export const testLayer = Layer.succeed(Service, {
    init: () => Effect.void,
    sendAgentNotification: () => Effect.succeed({ ok: false, reason: "not_connected" } as const),
    reportSessionTitle: () => Effect.succeed({ ok: false, reason: "not_connected" } as const),
  })

  export const node = LayerNode.suspend(() =>
    LayerNode.make({ service: Service, layer, deps: [Bus.node, Config.node, Session.node] }),
  )

  // kilocode_change - DEF-1: default advertisement for every successful
  // enableRemote() entry (covers `/remote` after auto-enable already connected).
  // No-op when an advertisement is already set — must not re-set or fire an
  // extra heartbeat. Explicit setInstanceAdvertisement keeps replace semantics.
  function ensureDefaultInstanceAdvertisement() {
    if (instanceAdvertisement) return
    setInstanceAdvertisement(buildInstanceAdvertisement(Instance.directory))
  }

  export async function enableRemote(authorizeRoster?: () => Promise<TenantRoster>) {
    // ingestDisabled must not advertise. Every other successful entry — including
    // already-connected and coalescing early returns — must ensure advertisement
    // before returning, otherwise `/remote` after auto-enable never registers.
    if (ingestDisabled) return
    ensureDefaultInstanceAdvertisement()
    if (remote || enabling) {
      if ((authorizeRoster ? "personal" : undefined) !== remoteTenant)
        throw new RemoteAccessError("reconnect_required", "Turn remote off before changing the selected roster.")
      return enabling
    }
    remoteTenant = authorizeRoster ? "personal" : undefined
    const seq = ++remoteSeq
    void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: true, connected: false })
    enabling = (async () => {
      const roster = authorizeRoster && (await authorizeRoster())
      if (seq !== remoteSeq) throw new RemoteAccessError("unavailable", "Remote enable was cancelled.")
      // kilocode_change - the relay socket sends a UTS token scoped to exactly this operation,
      // minted from the managed Kilo account; no legacy Kilo bearer is read or sent.
      const { serveAccount } = await import("@/kilocode/account/serve")
      const { environment, managedSessionIngestBase } = await import("@/kilocode/account/uts")
      const base = managedSessionIngestBase(environment(process.env.KILO_CLI_UTS_ENVIRONMENT))
      if (!base) throw new RemoteAccessError("reconnect_required", "Remote access is unavailable in staging.")
      // The selected roster has its own grant: it never mints or holds the account-wide `live.connect`.
      const relay = roster
        ? {
            owner: roster.owner,
            checkBinding: () => roster.checkBinding(),
            getToken: (signal: AbortSignal) => roster.getToken(signal),
            register: (session: { sessionId: string; parentSessionId?: string }) => roster.register(session),
          }
        : await (async () => {
            const credential = await serveAccount.liveConnectCredential().catch((error: unknown) => {
              throw remoteAccessError(error)
            })
            if (!credential) throw new RemoteAccessError("signed_out", "Sign in to Kilo. Run `kilo account login`.")
            const { binding, expiresAt } = credential
            let first: string | undefined = credential.token
            return {
              owner: binding.owner,
              checkBinding: () => serveAccount.checkLiveConnectBinding(binding),
              getToken: async (signal: AbortSignal) => {
                serveAccount.checkLiveConnectBinding(binding)
                if (first !== undefined) {
                  const token = first
                  first = undefined
                  if (expiresAt > Date.now() + 1_000) return token
                }
                return (await serveAccount.liveConnectCredential(binding, signal))?.token
              },
              register: (session: { sessionId: string; parentSessionId?: string }) =>
                serveAccount.registerRelaySession(binding, session),
            }
          })()
      const url = base.replace(/^https:\/\//, "wss://").replace(/^http:\/\//, "ws://")

      const [{ RemoteWS }, { RemoteSender }] = await Promise.all([
        import("@/kilo-sessions/remote-ws"),
        import("@/kilo-sessions/remote-sender"),
      ])

      // Capture directory so the heartbeat timer can re-enter the Instance context
      // (setInterval runs outside AsyncLocalStorage scope)
      const directory = Instance.directory
      const registrations = new Map<string, Promise<void>>()
      function register(id: string, keepForReconnect = false): Promise<void> {
        const current = registrations.get(id)
        if (current) {
          if (keepForReconnect) attachedState.remember(id)
          return current
        }
        const registration = (async () => {
          const { AppRuntime } = await import("@/effect/app-runtime")
          const session = await AppRuntime.runPromise(Session.Service.use(svc => svc.get(SessionID.make(id))))
          if (session.metadata?.orgId) throw new Error("Organization sessions cannot use the personal relay")
          // One owner rule with session sync: a session stays with the account that created it.
          if ((await resolveIngestOwner(id, relay.owner)) !== relay.owner)
            throw new Error("Session belongs to another Kilo account")
          if (session.parentID) await register(session.parentID)
          if (remoteSeq !== seq) throw new Error("Remote relay has stopped")
          if (keepForReconnect) {
            relay.checkBinding()
            attachedState.remember(id)
          }
          await relay.register({ sessionId: id, parentSessionId: session.parentID })
        })()
        registrations.set(id, registration)
        void registration.catch(() => registrations.delete(id))
        return registration
      }
      // kilocode_change - K1 W1: capture module-level advertisement so each
      // heartbeat's `instance` field stays consistent with the flag at the
      // moment of sending. The flag may be set after this closure is created
      // (race-proof) — `getSessions` reads the current value each tick.
      const getSessions = async (): Promise<
        RemoteProtocol.Heartbeat & { omitted: Array<{ id: string; reason: string }> }
      > => {
        // The instance advertisement describes the host process's own project,
        // so it keeps the launch-directory (Vcs) branch. Session rows derive
        // their repository metadata from each session's own directory below.
        const gitBranch = await branch().catch(() => undefined)
        const { AppRuntime } = await import("@/effect/app-runtime")
        // Batch SessionStatus + attention lists once per heartbeat (not per session).
        // Permission/Question list() feeds the same precedence as deriveStatus().
        const [statusMap, permissions, questions, scheduled] = await Promise.all([
          AppRuntime.runPromise(SessionStatus.listAll()),
          AppRuntime.runPromise(Permission.Service.use((svc) => svc.list())),
          AppRuntime.runPromise(Question.Service.use((svc) => svc.list())),
          AppRuntime.runPromise(Wakeup.Service.use((svc) => svc.scheduled())),
        ])
        const statuses: Record<string, SessionStatus.Info> = Object.fromEntries(statusMap)
        const permissionSessions = new Set(permissions.map((p) => p.sessionID as string))
        const questionSessions = new Set(questions.map((q) => q.sessionID as string))
        // Advertise both presence-owned and pending-created ids so the relay learns about new
        // sessions before the next periodic heartbeat and the create_session response can be sent.
        // The relay accepts a child only when its root is claimed in the same heartbeat, so each
        // claim carries its ancestors (registration checks each one's owner). A claim whose
        // ancestor was detached, or that would exceed the relay's limit, is skipped and reported
        // so its attach fails instead of waiting.
        const parentOf = (id: string) =>
          AppRuntime.runPromise(
            Session.Service.use((svc) => svc.get(SessionID.make(id))).pipe(
              Effect.map((session) => session.parentID),
              Effect.orElseSucceed(() => undefined),
            ),
          )
        const ids = new Set<string>()
        const omitted: Array<{ id: string; reason: string }> = []
        for (const id of new Set([...attachedState.union(), ...Object.keys(statuses)])) {
          if (ids.has(id)) continue
          const claim = [id]
          for (let parent = await parentOf(id); parent && !ids.has(parent) && !claim.includes(parent); parent = await parentOf(parent))
            claim.push(parent)
          if (claim.slice(1).some((item) => attachedState.isSuppressed(item))) {
            omitted.push({ id, reason: "Its root session was detached" })
            continue
          }
          if (ids.size + claim.length > RemoteProtocol.MAX_HEARTBEAT_SESSIONS) {
            omitted.push({ id, reason: "Too many remote sessions to advertise this one" })
            continue
          }
          for (const item of claim) ids.add(item)
        }
        const results = await AppRuntime.runPromise(
          Session.Service.use((svc) =>
            Effect.all(
              [...ids].map((id) => {
                const sid = SessionID.make(id)
                const dueAt = scheduled.get(sid)
                const status = resolveDerivedSessionStatus({
                  hasPermission: permissionSessions.has(id),
                  hasQuestion: questionSessions.has(id),
                  statusType: statuses[id]?.type,
                  scheduledAt: dueAt,
                })
                return svc.get(sid).pipe(
                  Effect.map((session) => ({
                    id,
                    directory: session.directory,
                    status,
                    ...(status === "scheduled" && dueAt !== undefined
                      ? { scheduledAt: new Date(dueAt).toISOString() }
                      : {}),
                    title: session.title,
                    parentSessionId: session.parentID,
                    // kilocode_change - K1 W1: per-session platform, mirrors
                    // meta()'s resolution order so the live value always agrees
                    // with the session's stored created_on_platform.
                    platform: KiloSession.resolvePlatform(id) || process.env["KILO_PLATFORM"] || "cli",
                  })),
                  Effect.orElseSucceed(() => undefined),
                )
              }),
            ),
          ),
        )
        // Resolve repository metadata per distinct session directory: a host
        // launched outside the selected repository must still publish each
        // session's own repo. Directory-less sessions fall back to the launch
        // worktree, and the in-flight cache collapses same-directory sessions
        // into one git call per ttlMs.
        const gitPairs = new Map<string, { gitUrl?: string; gitBranch?: string }>()
        await Promise.all(
          [...new Set(results.map((r) => r?.directory ?? Instance.worktree))].map(async (directory) => {
            const [gitUrl, sessionGitBranch] = await Promise.all([
              getGitUrl(directory).catch(() => undefined),
              branchFor(directory).catch(() => undefined),
            ])
            gitPairs.set(directory, { gitUrl, gitBranch: sessionGitBranch })
          }),
        )
        async function registerRow(row: (typeof results)[number]) {
          if (!row) return undefined
          try {
            await register(row.id)
            return row
          } catch (error) {
            log.warn("Could not register a remote session", { sessionId: row.id, error: String(error) })
            return undefined
          }
        }
        const registered = roster ? [] : await Promise.all(results.map(registerRow))
        if (roster) for (const row of results) registered.push(await registerRow(row))
        const sessions = registered
          .filter((r): r is NonNullable<typeof r> => !!r)
          .map((r) => ({
            id: r.id,
            status: r.status,
            ...(r.scheduledAt !== undefined ? { scheduledAt: r.scheduledAt } : {}),
            title: r.title,
            parentSessionId: r.parentSessionId,
            ...gitPairs.get(r.directory ?? Instance.worktree),
            platform: r.platform,
          }))
        const instance = instanceAdvertisement && {
          ...instanceAdvertisement,
          // Truncate the launch-directory branch without splitting a surrogate pair.
          gitBranch: gitBranch?.slice(0, 24).replace(/[\uD800-\uDBFF]$/, ""),
        }
        if (!prEnabled()) return { type: "heartbeat", sessions, ...(instance ? { instance } : {}), omitted }

        // kilocode_change - A PR link is per session and only from that
        // session's own hard evidence (see the PartUpdated watcher). Read the
        // stored links for exactly the advertised rows once and attach each to
        // its own row; never resolve one worktree link and stamp it on every
        // session in the checkout, and never read every record ever written.
        // The one-time migration drops the old per-worktree records and sends
        // one clear for the sessions that only inherited a link from them.
        const [links, pending] = await Promise.all([
          loadSessionLinks(sessions.map((row) => row.id)),
          pruneLegacyPrLinks(),
        ])
        const advertised: RemoteProtocol.SessionInfo[] = []
        for (const row of sessions) {
          const record = links.get(row.id)
          if (record) {
            advertised.push({
              ...row,
              prLink: {
                platform: record.link.platform,
                prUrl: record.link.prUrl,
                prNumber: record.link.prNumber,
                ...(record.headRef ? { headRef: record.headRef } : {}),
                ...(record.headSha ? { headSha: record.headSha } : {}),
              },
            })
          } else {
            advertised.push(row)
          }
          await syncSessionPrLink(row.id, record, pending)
        }
        await settleLegacyPrLinks(pending)
        return { type: "heartbeat", sessions: advertised, ...(instance ? { instance } : {}), omitted }
      }

      const conn = RemoteWS.connect({
        url,
        ...(roster ? { tenant: roster.tenant } : {}),
        checkBinding: relay.checkBinding,
        getToken: relay.getToken,
        withContext: (fn) => provide({ directory, fn }),
        getSessions,
        log,
        onOpen: () => {
          void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: true, connected: true })
          // kilocode_change - K1 W1: on reconnect, a headless `kilo remote` host
          // preserves its module-level advertisement flag but would otherwise not
          // be re-advertised until the next periodic heartbeat (up to ~10s).
          // Fire one immediate out-of-band heartbeat when the flag is set.
          // This is intentionally conditional: tests that do not set the flag
          // must not see extra heartbeats.
          if (instanceAdvertisement) {
            void conn.heartbeat().catch((err) =>
              log.warn("reconnect advertisement heartbeat failed", {
                error: String(err),
              }),
            )
          }
        },
        onDisconnect: () => {
          void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: !!remote, connected: false })
        },
        onMessage: (msg, interruptCurrent) => {
          // Restore the directory context before dispatching an async remote message.
          void provide({ directory, fn: () => sender.handle(msg, interruptCurrent) })
        },
        onClose: (_code, _reason, failure) => {
          if (remoteSeq === seq) disableRemote("disconnected", failure?.message)
        },
      })

      const checkHost = () => {
        if (remote?.conn !== conn) throw new Error("Remote relay has changed")
        relay.checkBinding()
      }

      const sender = RemoteSender.create({
        conn,
        directory: Instance.directory,
        log,
        // kilocode_change - K1 W1: in-process attach/detach/ownership seams
        // back to KiloSessions. The sender does NOT spawn a process per
        // session — concurrent remote sessions share this CLI process with
        // per-directory InstanceRef isolation.
        ingestOwner: relay.owner,
        attachSession: async (id, keepForReconnect) => {
          checkHost()
          await register(id, keepForReconnect)
          checkHost()
          await attachedState.announce(id, { confirmOwnership: true })
          checkHost()
        },
        detachSession: (id) => KiloSessions.detachRemoteSession(id),
        hasSession: (id) => KiloSessions.hasRemoteSession(id),
        ownedCount: () => KiloSessions.ownedRemoteSessionCount(),
        cancelPrompt: async (id) => {
          // kilocode_change - K1 W1: dynamic import breaks the module-load cycle
          // (@/session/prompt reads KiloSessionPrompt at eval; a static edge here
          // races that init). Mirrors remote-command.ts's lazy SessionPrompt use.
          const [{ AppRuntime }, { SessionPrompt }] = await Promise.all([
            import("@/effect/app-runtime"),
            import("@/session/prompt"),
          ])
          await AppRuntime.runPromise(SessionPrompt.Service.use((svc) => svc.cancel(id)))
        },
        // kilocode_change - K1 W1 clone: import a cloud session in-process. The
        // dynamic import keeps the HTTP handler graph out of the remote-sender
        // module graph, mirroring the lazy cancelPrompt pattern.
        importFromCloud: async (cloneId, opts) => {
          const [{ CloudSessionImportInProcess }, { AppRuntime }] = await Promise.all([
            import("@/kilocode/server/import-cloud-session-in-process"),
            import("@/effect/app-runtime"),
          ])
          const { session, diffs, directory } = await AppRuntime.runPromise(
            CloudSessionImportInProcess.importSessionWithoutRestore(cloneId, opts),
          )
          return {
            session,
            finalize: async () => {
              await AppRuntime.runPromise(
                CloudSessionImportInProcess.finalizeSessionImport({ sessionId: session.id, diffs, directory }),
              )
              // Explicitly trigger share bootstrap + initial full sync after attach succeeds so a
              // clone never stays unsynced if the Created watcher ran before owner binding.
              if (!(await get(session.id).catch(() => undefined))?.ingestPath) {
                await create(session.id).catch((err) => {
                  log.warn("cloned session bootstrap failed", {
                    sessionId: session.id,
                    error: err instanceof Error ? err.message : String(err),
                  })
                })
                return
              }
              // If the Created watcher already bootstrapped and ran fullSync before finalize wrote
              // session_diff, run one more full sync so the restored diffs reach Cloud.
              if (diffs.length > 0) {
                await fullSyncInflight.get(session.id)?.catch(() => undefined)
                void trackFullSync(session.id)
              }
            },
          }
        },
      })

      if (seq !== remoteSeq) {
        sender.dispose()
        conn.close()
        return
      }

      remote = { conn, sender, register }
      if (conn.initialUpgrade) await conn.initialUpgrade
      if (roster && (seq !== remoteSeq || !conn.connected)) throw remoteAccessError(undefined)
      if (lastPresenceIds.length > 0) attachedState.setPresence(lastPresenceIds)
      log.info("remote connection enabled", { connected: conn.connected })
      Telemetry.trackRemoteConnectionOpened()
      void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: true, connected: conn.connected })
    })()
      .catch((err) => {
        if (remoteSeq === seq && !remote)
          void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: false, connected: false })
        throw err
      })
      .finally(() => {
        if (remoteSeq === seq) enabling = undefined
      })

    return enabling
  }

  // `reason` names why this run stopped hosting: "disabled" for the
  // user-initiated `remote/disable` (the default — the caller turned remote off
  // while the process stays up), "disconnected" when the relay connection went
  // away, and "shutdown" for the process/instance teardown.
  export function disableRemote(reason = "disabled", notice?: string) {
    // kilocode_change - the attached state is cleared below, so this is the
    // last moment this run hosts these sessions. Pair every open start line
    // here; otherwise the entry survives the disconnect and a later `endAll`
    // reports a stale end line whose duration spans the disconnected period.
    RemoteSessionLog.endAll(log, reason)
    remoteSeq += 1
    const pending = !!enabling
    enabling = undefined
    // Clear both presence and pending-created ids so the next remote connection lifecycle starts
    // with a clean slate and stale pending announcements from a previous connection do not leak.
    attachedState.reset()
    if (!remote) {
      if (pending) void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: false, connected: false })
      return
    }
    remote.sender.dispose()
    remote.conn.close()
    remote = undefined
    log.info("remote connection disabled")
    void Bus.publish(Instance.current, Event.RemoteStatusChanged, { enabled: false, connected: false, ...(notice ? { notice } : {}) })
  }

  export function remoteStatus() {
    return {
      enabled: !!remote || !!enabling,
      connected: remote?.conn.connected ?? false,
    }
  }
  export function setAttachedSessions(ids: readonly string[]) {
    lastPresenceIds = [...ids]
    // Delegate to the two-set state so a concurrent create announcement is not dropped by a presence
    // clear+rebuild.
    attachedState.setPresence(ids)
  }

  // kilocode_change - K1 W1: instance advertisement setter.
  // Idempotent. If a remote connection is already established when the flag is
  // flipped (typical for the race between bootstrap auto-enable and the
  // explicit `kilo remote` command — `enableRemote` itself is coalescing), we
  // fire one out-of-band heartbeat so the cloud side learns about the
  // instance without waiting for the next 10s timer tick.
  export function setInstanceAdvertisement(advertisement: RemoteProtocol.InstanceAdvertisement) {
    instanceAdvertisement = advertisement
    if (remote) {
      void remote.conn.heartbeat().catch((err) =>
        log.warn("instance advertisement heartbeat failed", {
          error: String(err),
        }),
      )
    }
  }

  // Test-only: the advertisement flag is intentionally one-way in production
  // (once a process runs `kilo remote`, it keeps advertising for its whole
  // lifetime, including across a transient disableRemote/enableRemote
  // reconnect cycle — disableRemote() deliberately does not clear it). Tests
  // that assert the "unset" default must reset the module-level flag
  // themselves between cases.
  export function resetInstanceAdvertisementForTests() {
    instanceAdvertisement = undefined
  }

  // kilocode_change - create_session gate: hosting a session on the relay only
  // means something once the relay accepted its ingest bootstrap (POST
  // /api/session). `create` coalesces onto the POST the Session.Event.Created
  // watcher already started, so a healthy create_session adds no second
  // request; an explicit relay refusal (e.g. 409) surfaces here so the command
  // rolls the local session back instead of advertising and logging a session
  // the relay never accepted. A bootstrap that never reached the relay (no
  // credentials, ingest disabled) resolves like a success, and so does a
  // transient failure (5xx/408/429/network): only an explicit refusal blocks
  // hosting. `lease` binds a bootstrap this call starts to an acknowledged
  // continuation's account lease (see `bootstrap`).
  export async function ensureSharedSession(sessionId: string, lease?: AbortSignal): Promise<void> {
    const inflight = bootstrapInflight.get(sessionId)
    if (inflight) {
      assertShared(await inflight)
      return
    }
    // Owner path: `create` registers the in-flight bootstrap synchronously, so
    // a concurrent watcher call joins this same POST. It rejects on every
    // bootstrap failure — the import path depends on that — but its rejection
    // cannot tell a refusal from a transient error, so read the tracked
    // outcome instead.
    const created = create(sessionId, lease)
    const tracked = bootstrapInflight.get(sessionId)
    void created.catch(() => undefined)
    if (tracked) assertShared(await tracked)
  }

  // kilocode_change - only an explicit relay refusal fails hosting. A skipped
  // bootstrap (never reached the relay) or a transient failure resolves like a
  // success so the session stays hosted locally.
  function assertShared(outcome: BootstrapOutcome): void {
    if (outcome.ok || outcome.skipped || !outcome.refused) return
    throw new Error(outcome.reason)
  }

  // kilocode_change - K1 W1: session-detach semantics. The exit_cli handler
  // calls this after a verified owns-check + cancel-prompt; the heartbeat
  // must confirm the id was removed from the next sent payload (negative-
  // containment fence) before the handler ACKs the request.
  //
  // The SessionStatus entry is cleared to idle (which deletes the map entry)
  // before the heartbeat fence runs, so the next getSessions() payload — and
  // therefore the fence itself — deterministically omits the id regardless of
  // whether the session was busy/retry/offline. On heartbeat-failure rollback,
  // attachedState.detach restores the id to presence/pending; the session is
  // still advertised (via the union) with an idle status until normal activity
  // re-establishes a status, so the relay does not under-report an owned session.
  export async function detachRemoteSession(id: string) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    await AppRuntime.runPromise(SessionStatus.Service.use((svc) => svc.set(SessionID.make(id), { type: "idle" })))
    await attachedState.detach(id)
    lastPresenceIds = lastPresenceIds.filter((existing) => existing !== id)
    statuses.delete(id)
  }

  // kilocode_change - K1 W1: ownership probe used by the exit_cli handler
  // before the cancel/detach sequence. Cheap and synchronous.
  export function hasRemoteSession(id: string): boolean {
    return attachedState.has(id)
  }

  // kilocode_change - K1 W1: count of "owned" sessions (presence ∪ pending).
  // Used to drive the last-interactive-session exit decision: zero remaining
  // + a registered RemoteExit callback => invoke it after the ACK can flush;
  // zero remaining + no callback (kilo remote) => keep host alive. Sessions
  // remain => stay alive regardless of callback state.
  export function ownedRemoteSessionCount(): number {
    return attachedState.union().size
  }

  export async function create(sessionId: string, lease?: AbortSignal) {
    let skipped: Promise<BootstrapOutcome> | undefined
    while (true) {
      const inflight = bootstrapInflight.get(sessionId)
      if (!inflight || inflight === skipped) break
      const result = await inflight
      if (result.ok) return { id: sessionId, ingestPath: result.ingestPath }
      if (!result.skipped) return { id: "", ingestPath: "" }
      // A skipped bootstrap (e.g. Created watcher ran before an imported session bound its owner)
      // must not block an explicit post-binding create() call; re-check the map so concurrent
      // callers coalesce onto a single replacement bootstrap.
      skipped = inflight
    }

    // Synchronously register the in-flight bootstrap promise before any await
    // so concurrent callers (e.g. sendAgentNotification racing the
    // Session.Event.Created handler) deterministically coalesce onto the same
    // POST /api/session.
    const task = trackBootstrap(sessionId, () => bootstrap(sessionId, lease))
    const result = await task
    if (!result) return { id: "", ingestPath: "" }

    // Track (do not fire and forget) the initial transcript sync so an
    // acknowledged continuation can join it before settling.
    void trackFullSync(sessionId, lease)

    return result
  }

  // Track an in-flight bootstrap for `sessionId` so callers that race the
  // share ingest path (e.g. the `notify_user` tool calling
  // sendAgentNotification before the Session.Event.Created handler has
  // finished POSTing /api/session) can await the same outcome instead of
  // firing their own bootstrap or failing. The bootstrap outcome promise is
  // created and stored in `bootstrapInflight` synchronously before the first
  // `await` so concurrent callers are deterministically coalesced.
  function trackBootstrap(sessionId: string, start: () => Promise<{ id: string; ingestPath: string } | undefined>) {
    // Build the task and derived outcome promise as synchronous expressions
    // first; only then register the entry. This guarantees the value stored
    // in `bootstrapInflight` is the real promise rather than `undefined`.
    const task = start()
    const tracked: Promise<BootstrapOutcome> = task
      .then((value): BootstrapOutcome => {
        if (!value) return { ok: false, reason: "not_connected", skipped: true }
        return { ok: true, ingestPath: value.ingestPath }
      })
      .catch((error: unknown): BootstrapOutcome => {
        const reason = error instanceof Error ? error.message : String(error)
        log.warn("session bootstrap failed", { sessionId, reason })
        // kilocode_change - only a definitive refusal is marked. A transient
        // failure (5xx/408/429/network) stays retryable and must not fail the
        // create_session command (see ensureSharedSession).
        return error instanceof RelayRefusal ? { ok: false, reason, refused: true } : { ok: false, reason }
      })

    // Register synchronously before any async work starts so concurrent
    // callers see the entry in `bootstrapInflight` immediately.
    bootstrapInflight.set(sessionId, tracked)
    tracked.finally(() => {
      if (bootstrapInflight.get(sessionId) === tracked) bootstrapInflight.delete(sessionId)
    })
    return task
  }

  /** @internal - test-only helper */
  export function _getBootstrapInflight(sessionId: string): Promise<BootstrapOutcome> | undefined {
    return bootstrapInflight.get(sessionId)
  }

  /**
   * Creates the session's share on the relay. With `lease`, the bootstrap
   * belongs to an acknowledged continuation: the account change that retires
   * the lease aborts the POST, and a share answered after it is never saved.
   */
  export async function bootstrap(sessionId: string, lease?: AbortSignal) {
    if (ingestDisabled) {
      log.info("session bootstrap skipped: ingest disabled", { sessionId })
      return
    }

    const client = await getClient(sessionId)
    if (!client) {
      log.info("session bootstrap skipped: no client", { sessionId })
      return
    }

    // Register the parent first and name it, as relay registration does, so
    // whichever path wins stores the same parent.
    const { AppRuntime } = await import("@/effect/app-runtime")
    const parentID = await AppRuntime.runPromise(
      Session.Service.use((svc) => svc.get(SessionID.make(sessionId))).pipe(
        Effect.map((session) => session.parentID),
        Effect.orElseSucceed(() => undefined),
      ),
    )
    if (parentID && !(await get(parentID).catch(() => undefined))?.ingestPath) await ensureSharedSession(parentID, lease)

    log.info("creating session", { sessionId })

    const response = await client.fetch(`${client.url}/api/session`, {
      method: "POST",
      body: JSON.stringify({ sessionId, ...(parentID ? { parentSessionId: parentID } : {}) }),
      ...(lease ? { signal: lease } : {}),
    })

    if (!response.ok) {
      const message = `Unable to create session ${sessionId}: ${response.status} ${response.statusText}`
      // kilocode_change - a permanent 4xx is the relay's answer and blocks
      // hosting; 5xx/408/429 is transient and retried rather than rolled back.
      if (refusedByRelay(response.status)) throw new RelayRefusal(message)
      throw new Error(message)
    }

    const result = (await response.json()) as { id: string; ingestPath: string }

    lease?.throwIfAborted()
    await save(sessionId, result)

    log.info("session bootstrap completed", { sessionId })

    return result
  }

  export async function share(_sessionId: string): Promise<{ url: string }> {
    throw new AccountError(
      "Public session sharing is not available with this Kilo sign-in.",
      "not_available_in_this_mode",
    )
  }

  export async function unshare(_sessionId: string): Promise<void> {
    throw new AccountError(
      "Public session unsharing is not available with this Kilo sign-in.",
      "not_available_in_this_mode",
    )
  }

  type Share = {
    id: string
    url?: string
    ingestPath: string
  }

  async function save(sessionId: string, share: Share) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Storage.Service.use((svc) => svc.write(["session_share", sessionId], share)))
  }

  async function get(sessionId: string) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Storage.Service.use((svc) => svc.read<Share>(["session_share", sessionId])))
  }

  // Read the current share; if missing, return undefined (the agent tool
  // will then check the in-flight bootstrap tracker and only initiate a
  // bootstrap when one is already running, never on its own).
  async function readShare(sessionId: string) {
    return get(sessionId).catch(() => undefined)
  }

  // Await any in-flight bootstrap for `sessionId` with a bounded timeout.
  // Returns the share ingest path on success, `{ok:false, reason}` on
  // failure, or `not_connected` if no bootstrap is in flight (this method
  // never initiates a new one). Used by the `notify_user` tool's send path.
  async function awaitBootstrapForAgent(
    sessionId: string,
    timeoutMs: number,
  ): Promise<{ ok: true; ingestPath: string } | { ok: false; reason: string }> {
    const inflight = bootstrapInflight.get(sessionId)
    if (!inflight) return { ok: false, reason: "not_connected" }
    let timer: ReturnType<typeof setTimeout> | undefined
    const timeout = new Promise<{ ok: false; reason: string }>((resolve) => {
      timer = setTimeout(() => resolve({ ok: false, reason: "not_connected" }), timeoutMs)
    })
    try {
      return await Promise.race([inflight, timeout])
    } finally {
      if (timer) clearTimeout(timer)
    }
  }

  // Resolve the authenticated client and session ingest path needed by the
  // `notify_user` tool. This bundles auth/client resolution with any in-flight
  // bootstrap wait so the whole readiness path can be bounded by one timeout.
  async function resolveReadiness(
    sessionID: string,
  ): Promise<{ ok: true; client: Client; ingestPath: string } | { ok: false; reason: string }> {
    const client = await getClient(sessionID)
    if (!client) return { ok: false, reason: "not_connected" }

    const existing = await readShare(sessionID)
    if (existing?.ingestPath) return { ok: true, client, ingestPath: existing.ingestPath }

    const ready = await awaitBootstrapForAgent(sessionID, agentNotificationTimeoutMs())
    if (!ready.ok) return ready
    return { ok: true, client, ingestPath: ready.ingestPath }
  }

  // Dedicated immediate POST for a single `agent_notification` item to the
  // session's ingest path. Reuses the shared authenticated client/base URL
  // state. Per §4.13 the operation does not initiate a new bootstrap, fails
  // closed with `not_connected` when disabled or unauthenticated or when the
  // in-flight bootstrap wait times out, and maps any HTTP non-2xx (incl.
  // network errors) to `ok:false` with the failure reason — no internal
  // retry loop. ok:true ⇔ the ingest API returned HTTP 2xx.
  async function postAgentNotification(
    sessionID: string,
    ingestPath: string,
    client: Client,
    item: { id: string; message: string },
  ): Promise<{ ok: true } | { ok: false; reason: string }> {
    try {
      const response = await client.fetch(`${client.url}${ingestPath}?v=2`, {
        method: "POST",
        body: JSON.stringify({ data: [{ type: "agent_notification", data: item }] }),
      })
      if (response.ok) {
        log.info("agent notification sent", { sessionID, notificationId: item.id })
        return { ok: true }
      }
      const reason = `http_${response.status}`
      log.error("agent notification failed", { sessionID, notificationId: item.id, status: response.status })
      return { ok: false, reason }
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error)
      log.error("agent notification failed", { sessionID, notificationId: item.id, error: reason })
      return { ok: false, reason }
    }
  }

  export async function remove(sessionId: string): Promise<void> {
    const { AppRuntime } = await import("@/effect/app-runtime")
    const synced = await AppRuntime.runPromise(
      Storage.Service.use((storage) => storage.read<Share>(["session_share", sessionId])).pipe(
        Effect.as(true),
        Effect.catchTag("NotFoundError", () => Effect.succeed(false)),
      ),
    )
    if (!synced) return
    const message = "The cloud copy was not deleted. Manage it in Kilo Web."
    notice(message)
    throw new AccountError(message, "not_available_in_this_mode")
  }

  async function fullSync(sessionId: string, lease?: AbortSignal) {
    log.info("full sync", { sessionId })

    const { AppRuntime } = await import("@/effect/app-runtime")
    const id = SessionID.make(sessionId)
    const [session, local] = await AppRuntime.runPromise(
      Effect.gen(function* () {
        const sessions = yield* Session.Service
        const storage = yield* Storage.Service
        return yield* Effect.all([
          sessions.get(id),
          storage.read<Snapshot.FileDiff[]>(["session_diff", id]).pipe(Effect.orElseSucceed(() => [])),
        ])
      }),
    )
    const diff = await diffItem(id, local)
    const messages = await AppRuntime.runPromise(MessageV2.stream(SessionID.make(sessionId)))
    messages.reverse()
    const mdls = await models(
      messages.filter((m) => m.info.role === "user").map((m) => (m.info as SDK.UserMessage).model),
    )

    await ingest.sync(
      sessionId,
      [
        await metadataItem(session),
        {
          type: "session",
          data: transport(session),
        },
        ...messages.map((x) => ({
          type: "message" as const,
          data: x.info,
        })),
        ...messages.flatMap((x) => x.parts.map((part) => ({ type: "part" as const, data: part }))),
        diff,
        {
          type: "model",
          data: mdls,
        },
        {
          type: "session_status",
          data: await statuses.snapshot(sessionId, () => AppRuntime.runPromise(deriveStatus(sessionId))),
        },
      ],
      lease,
    )
    // A transcript prepared for a continuation whose account retired is not enqueued.
    lease?.throwIfAborted()
    await syncPrLinkForSession(sessionId)
  }

  /** Normalize a git remote URL: strip credentials, query params, and hash. Returns undefined for unrecognized formats. */
  function normalizeGitUrl(raw: string): string | undefined {
    const ssh = raw.match(/^git@([^:]+):(.+)$/)
    if (ssh) return `git@${ssh[1]}:${ssh[2].split("?")[0]}`
    try {
      const parsed = new URL(raw)
      if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return undefined
      parsed.username = ""
      parsed.password = ""
      parsed.search = ""
      parsed.hash = ""
      return parsed.toString()
    } catch {
      return undefined
    }
  }

  async function getGitUrl(directory: string): Promise<string | undefined> {
    return withInFlightCache(gitUrlKeyPrefix + directory, ttlMs, async () => {
      const repo = simpleGit(directory)
      const remotes = await repo.getRemotes(true).catch(() => [])
      if (remotes.length === 0) return undefined

      const names = remotes.map((r) => r.name)
      const remote = names.includes("origin")
        ? "origin"
        : remotes.length === 1
          ? names[0]
          : names.includes("upstream")
            ? "upstream"
            : undefined

      if (!remote) return undefined

      const url = remotes.find((r) => r.name === remote)?.refs.fetch ?? ""
      return url ? normalizeGitUrl(url) : undefined
    })
  }

  // Context-scoped branch for the instance advertisement: the ad describes the
  // host process's own project, so it keeps the launch-directory Vcs branch.
  async function branch() {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return AppRuntime.runPromise(Vcs.Service.use((svc) => svc.branch()))
  }

  // Per-directory branch for session rows and persisted kilo_meta: a session
  // created in a nested repository must report that repository's branch, not
  // the host's launch directory. `Git.branch` returns undefined for
  // non-repositories, which collapses to "no branch metadata".
  async function branchFor(directory: string) {
    const { AppRuntime } = await import("@/effect/app-runtime")
    return withInFlightCache(gitBranchKeyPrefix + directory, ttlMs, () =>
      AppRuntime.runPromise(Git.Service.use((svc) => svc.branch(directory))),
    )
  }

  // Non-throwing launch-directory read for `meta()`: when called outside any
  // instance context (e.g. the API-robustness path where Session.get already
  // failed), `Instance.worktree` throws synchronously — before, the only access
  // sat inside an async closure so it degraded to "git metadata absent".
  // Degrade the same way instead of throwing.
  function launchDirectory(): string | undefined {
    try {
      return Instance.worktree
    } catch {
      return undefined
    }
  }

  async function meta(sessionId: string | undefined, info: Session.Info | null | undefined) {
    const override = sessionId ? KiloSession.resolvePlatform(sessionId) : undefined
    const platform = override || process.env["KILO_PLATFORM"] || "cli"
    // Repository metadata follows the session's own directory (a `kilo remote`
    // host launched outside the selected repository must still publish the
    // session's repo); directory-less sessions fall back to the launch worktree
    // when an instance context exists, else to "no git metadata".
    const directory = info?.directory ?? launchDirectory()
    const gitBranch = directory ? await branchFor(directory).catch(() => undefined) : undefined
    const gitUrl = directory ? await getGitUrl(directory).catch(() => undefined) : undefined

    return {
      platform,
      ...(gitUrl ? { gitUrl } : {}),
      ...(gitBranch ? { gitBranch } : {}),
    }
  }

  export const _metaForTests = meta
}

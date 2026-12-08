import { PostHog, type PostHogOptions } from "posthog-node"
import { Identity } from "./identity.js"
import { createHash, randomUUID } from "node:crypto"
import { readFileSync, writeFileSync } from "node:fs"
import path from "node:path"

const POSTHOG_API_KEY = "phc_GK2Pxl0HPj5ZPfwhLRjXrtdz8eD7e9MKnXiFrOqnB6z"
const POSTHOG_HOST = "https://us.i.posthog.com"

export interface Scope {
  readonly distinctId: string | null
  readonly organization: string | null
  readonly current: () => boolean
  readonly check: (signal?: AbortSignal) => Promise<boolean>
}

export type PostHogPolicy = (signal?: AbortSignal) => Promise<(() => boolean) | undefined>

class Sink extends PostHog {
  enqueueEvent(uuid: string, id: string, event: string, properties?: Record<string, unknown>) {
    this.captureStateless(id, event, properties, { uuid })
  }

  enqueueAlias(uuid: string, id: string, alias: string) {
    this.aliasStateless(alias, id, undefined, { uuid })
  }
}

export namespace Client {
  let client: Sink | null = null
  let enabled = true
  let directory = ""
  let revision = 0
  type Entry = { scope?: Scope; revision: number; file?: string }
  const entries = new Map<string, Entry>()
  const pending = new Set<string>()

  export function init(
    dir = "",
    options?: Pick<PostHogOptions, "host" | "fetchRetryDelay"> & { policy?: PostHogPolicy },
  ) {
    directory = dir
    pending.clear()
    entries.clear()
    revision++
    const { policy, ...settings } = options ?? {}
    client = new Sink(POSTHOG_API_KEY, {
      host: POSTHOG_HOST,
      disableGeoip: false,
      ...settings,
      fetch: (url, opts) => send(url, opts, policy),
    })
  }

  function forget(uuid: string) {
    const file = entries.get(uuid)?.file
    if (file) pending.delete(file)
    entries.delete(uuid)
  }

  function remember(scope?: Scope, file?: string) {
    const uuid = randomUUID()
    // The SDK bounds its queue and silently drops old items. Bound our matching metadata too.
    const oldest = entries.size >= 2_048 ? entries.keys().next().value : undefined
    if (oldest) forget(oldest)
    entries.set(uuid, { scope, revision, file })
    return uuid
  }

  async function send(
    url: string,
    options: Parameters<NonNullable<PostHogOptions["fetch"]>>[1],
    policy?: PostHogPolicy,
  ) {
    // The SDK serializes once for all retries. Filter at the transport boundary on every attempt.
    const data = JSON.parse(options.body ?? "null") as { batch?: { uuid: string }[] } | null
    if (!Array.isArray(data?.batch)) return new Response(null, { status: 204 })
    const permits = new Map<Scope, Promise<boolean>>()
    const current = (entry?: Entry): entry is Entry =>
      !!entry && enabled && entry.revision === revision && (entry.scope?.current() ?? true)
    const results = await Promise.all(
      data.batch.map(async (message) => {
        const entry = entries.get(message.uuid)
        if (!current(entry)) return false
        const scope = entry.scope
        if (!scope) return true
        const check =
          permits.get(scope) ??
          Promise.resolve()
            .then(() => scope.check(options.signal))
            .catch(() => false)
        permits.set(scope, check)
        return check
      }),
    )
    // Neutral events and aliases still belong to this client. The account policy can veto the entire batch.
    const permit =
      policy && !options.signal?.aborted && results.some(Boolean)
        ? await Promise.resolve()
            .then(() => policy(options.signal))
            .catch(() => undefined)
        : undefined
    const allowed = !policy || permit?.() === true
    const batch = data.batch.filter((message, index) => {
      if (allowed && !options.signal?.aborted && results[index] && current(entries.get(message.uuid))) return true
      forget(message.uuid)
      return false
    })
    if (batch.length === 0) return new Response(null, { status: 204 })
    const response = await fetch(url, { ...options, body: JSON.stringify({ ...data, batch }), redirect: "error" })
    if (response.ok) {
      for (const message of batch) {
        const file = entries.get(message.uuid)?.file
        if (directory && file) {
          try {
            // Only acknowledge aliases that were actually sent, not the SDK's unfiltered batch.
            writeFileSync(file, "1", { mode: 0o600 })
          } catch (err) {
            if (process.env.KILO_PRINT_LOGS) console.warn("telemetry cache write failed", err)
          }
        }
        forget(message.uuid)
      }
    }
    return response
  }

  function marker(id: string, alias: string) {
    const key = createHash("sha256")
      .update(JSON.stringify([id, alias]))
      .digest("hex")
    return path.join(directory, `telemetry-alias-${key}`)
  }

  export function getClient(): PostHog | null {
    return client
  }

  export function setEnabled(value: boolean) {
    if (enabled !== value) {
      revision++
      if (!value) {
        entries.clear()
        pending.clear()
      }
    }
    enabled = value
    if (!client) return
    if (value) client.optIn()
    else client.optOut()
  }

  export function isEnabled(): boolean {
    return enabled && client !== null
  }

  export function consent() {
    const stamp = revision
    return () => stamp === revision && isEnabled()
  }

  export function capture(event: string, properties?: Record<string, unknown>, scope?: Scope | null) {
    if (!enabled || !client || scope === null || (scope && !scope.current())) return false

    const id = scope ? (scope.distinctId ?? Identity.getAnonymousId()) : Identity.getDistinctId()
    const org = scope ? scope.organization : Identity.getOrganizationId()
    const data = { ...properties }
    delete data.kilocodeOrganizationId
    client.enqueueEvent(remember(scope), id, event, {
      ...data,
      ...(org && { kilocodeOrganizationId: org }),
    })
    return true
  }

  export function alias(distinctId: string, aliasId: string, scope?: Scope | null) {
    if (!enabled || !client || scope === null || (scope && !scope.current())) return
    const file = marker(distinctId, aliasId)
    if (pending.has(file)) return
    try {
      if (directory && readFileSync(file, "utf8") === "1") return
    } catch (err) {
      if (process.env.KILO_PRINT_LOGS) console.warn("telemetry alias marker read failed; retrying link", err)
    }
    pending.add(file)

    client.enqueueAlias(remember(scope, file), distinctId, aliasId)
  }

  export async function shutdown(timeoutMs?: number): Promise<void> {
    if (client) {
      try {
        // PostHog's shutdown drains the queue internally and is bounded by
        // shutdownTimeoutMs. Calling flush() first is redundant and unbounded:
        // when the endpoint is unreachable (offline, firewall, DNS adblock),
        // flush retries up to 3x with 3s delays plus 10s per attempt before
        // throwing, blocking process exit before shutdown's outer cap kicks in.
        await client.shutdown(timeoutMs)
      } finally {
        client = null
        entries.clear()
        pending.clear()
        revision++
      }
    }
  }

  // Flush queued events in the background without blocking the caller. The
  // flush is delayed slightly so commands that exit immediately pay only the
  // single shutdown() flush instead of an in-flight flush plus a follow-up
  // flush for CLI_EXIT. For commands that outlive the delay, the upload
  // overlaps with execution, so by the time shutdown() runs the queue is
  // usually empty (or the connection is still warm) and process exit is not
  // delayed by a network round trip. The unref'd timer never keeps a process
  // alive on its own. The authoritative, error-handled flush still happens in
  // shutdown(); failures here are retried there, so they are only surfaced
  // when debug logging is on.
  export function flushInBackground(delayMs = 300): void {
    if (!enabled || !client) return
    const timer = setTimeout(() => {
      if (!client) return
      client.flush().catch((err) => {
        if (process.env.KILO_PRINT_LOGS) console.warn("telemetry background flush failed", err)
      })
    }, delayMs)
    timer.unref?.()
  }
}

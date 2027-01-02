import {
  AccountError,
  SessionIngestReauthorizationRequired,
  managedSessionIngestBase,
  utsFetchOptions,
  type Environment,
} from "@/kilocode/account/uts"
import type { IngestQueue } from "./ingest-queue"

type Credential = { token: string; owner: string; isCurrent: () => boolean }

function configuredOrigin(configured: string | undefined): string | undefined {
  if (configured === undefined) return undefined
  try {
    return new URL(configured).origin
  } catch {
    return configured
  }
}

export function createSessionIngestWriter(options: {
  credential: (owner: string) => Promise<Credential | undefined>
  notice: (message: string) => void
  request?: (url: string, init: BunFetchRequestInit) => Promise<Response>
}) {
  let notice: string | undefined
  return {
    async client(
      environment: Environment,
      configured: string | undefined,
      owner: string,
    ): Promise<IngestQueue.Client | undefined> {
      const url = managedSessionIngestBase(environment)
      const notify = (message: string) => {
        if (message === notice) return
        notice = message
        options.notice(message)
      }
      if (!url) {
        notify("Session sync is unavailable in staging.")
        return undefined
      }
      const expected = configuredOrigin(configured)
      if (expected !== undefined && expected !== url) {
        notify("Session sync is unavailable: the configured Session Ingest URL does not match this Kilo account.")
        return undefined
      }
      let credential: Credential | undefined
      try {
        credential = await options.credential(owner)
      } catch (error) {
        if (!(error instanceof SessionIngestReauthorizationRequired)) throw error
        notify(error.message)
        return undefined
      }
      if (!credential || credential.owner !== owner || !credential.isCurrent()) return undefined
      notice = undefined
      const { token, isCurrent } = credential
      const client: IngestQueue.Client = {
        url,
        fetch: async (input, init) => {
          const target = new URL(input instanceof Request ? input.url : input)
          if (
            target.origin !== url ||
            target.username ||
            target.password ||
            init?.method !== "POST" ||
            (target.pathname !== "/api/session" && !/^\/api\/session\/[^/]+\/ingest$/.test(target.pathname))
          )
            throw new AccountError("Session sync request has an unexpected destination")
          if (!isCurrent()) throw new AccountError("The active Kilo account changed", "inactive")
          const headers = new Headers({ "Content-Type": "application/json", Authorization: `Bearer ${token}` })
          return (options.request ?? fetch)(target.href, { ...init, headers, redirect: "error", ...utsFetchOptions })
        },
      }
      return client
    },
  }
}

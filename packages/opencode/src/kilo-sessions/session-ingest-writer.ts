import {
  AccountError,
  SessionIngestReauthorizationRequired,
  managedSessionIngestBase,
  utsFetchOptions,
  type Environment,
  type IngestOperation,
} from "@/kilocode/account/uts"
import type { IngestQueue } from "./ingest-queue"

type Credential = { token: string; owner: string; isCurrent: () => boolean }

/** The only requests each operation's token may carry: one method and an exact path shape. */
const routes: Record<IngestOperation, { method: string; path: RegExp }> = {
  write: { method: "POST", path: /^\/api\/session(?:\/[^/]+\/(?:ingest|title))?$/ },
  share: { method: "POST", path: /^\/api\/session\/[^/]+\/(?:share|unshare)$/ },
  delete: { method: "DELETE", path: /^\/api\/session\/[^/]+$/ },
}

export function createSessionIngestWriter(options: {
  credential: (owner: string, operation: IngestOperation) => Promise<Credential | undefined>
  notice: (message: string) => void
  request?: (url: string, init: BunFetchRequestInit) => Promise<Response>
}) {
  let notice: string | undefined
  return {
    async client(
      environment: Environment,
      configured: string | undefined,
      owner: string,
      operation: IngestOperation = "write",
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
      if (configured !== undefined && configured !== url) {
        notify("Session sync is unavailable: the configured Session Ingest URL does not match this Kilo account.")
        return undefined
      }
      let credential: Credential | undefined
      try {
        credential = await options.credential(owner, operation)
      } catch (error) {
        if (!(error instanceof SessionIngestReauthorizationRequired)) throw error
        notify(error.message)
        return undefined
      }
      if (!credential || credential.owner !== owner || !credential.isCurrent()) return undefined
      notice = undefined
      const { token, isCurrent } = credential
      const route = routes[operation]
      const client: IngestQueue.Client = {
        url,
        fetch: async (input, init) => {
          const target = new URL(input instanceof Request ? input.url : input)
          if (
            target.origin !== url ||
            target.username ||
            target.password ||
            init?.method !== route.method ||
            !route.path.test(target.pathname)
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

import {
  AccountError,
  SessionIngestReauthorizationRequired,
  managedSessionIngestBase,
  type Environment,
} from "@/kilocode/account/uts"
import { personalDiffProducer } from "@/kilocode/session-portability/diff-provenance"
import type { IngestQueue } from "./ingest-queue"

type Credential = { token: string; currentSubject: () => string | undefined }

export function createSessionIngestWriter(options: {
  credential: () => Promise<Credential | undefined>
  notice: (message: string) => void
  request?: (url: string, init: RequestInit) => Promise<Response>
}) {
  const subjects = new WeakMap<IngestQueue.Client, Credential["currentSubject"]>()
  let notice: string | undefined
  return {
    async authorizesPersonalDiff(
      client: IngestQueue.Client,
      producer: string,
      loadOrganization: () => Promise<string | null | undefined>,
    ) {
      const organization = await loadOrganization()
      const subject = subjects.get(client)?.()
      return organization === null && subject !== undefined && personalDiffProducer(subject) === producer
    },
    async client(environment: Environment, configured: string | undefined): Promise<IngestQueue.Client | undefined> {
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
        credential = await options.credential()
      } catch (error) {
        if (!(error instanceof SessionIngestReauthorizationRequired)) throw error
        notify(error.message)
        return undefined
      }
      if (!credential) return undefined
      notice = undefined
      const { token, currentSubject } = credential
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
          if (!currentSubject()) throw new AccountError("The active Kilo account changed", "inactive")
          const headers = new Headers({ "Content-Type": "application/json", Authorization: `Bearer ${token}` })
          return (options.request ?? fetch)(target.href, { ...init, headers, redirect: "error" })
        },
      }
      subjects.set(client, currentSubject)
      return client
    },
  }
}

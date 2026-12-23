/**
 * Cloud session handlers — extracted from KiloProvider.
 *
 * Manages fetching cloud sessions, previewing them, and the "import + send"
 * flow that clones a cloud session locally on first message. No vscode dependency.
 */

import { Identifier } from "@opencode-ai/core/id/id"
import type { KiloClient, Session, TextPartInput, FilePartInput } from "@kilocode/sdk/v2/client"
import { z } from "zod"
import type { CloudSessionData, EditorContext } from "../../services/cli-backend/types"
import { CLI_REQUEST_TIMEOUT_HEADER, CLI_REQUEST_TIMEOUT_NONE } from "../../services/cli-backend/bounded-fetch" // (#16497)
import { getErrorMessage, sessionToWebview, mapCloudSessionMessageToWebviewMessage } from "../../kilo-provider-utils"
import type { MessageFile } from "../message-files"
import { type ReviewMessageData } from "../../shared/review-comments"
import { feedbackMetadata, type BrowserFeedbackData } from "../../shared/browser-feedback"
import { mergeInjected } from "../../shared/injected-prompt"
import { completesWithoutStatus } from "../command-completion"
import type { CloudSessionFailure } from "../../../webview-ui/src/types/messages/extension-messages"

const TIMEOUT = 30_000

/**
 * Mint an ascending message ID strictly after an import's timestamp so a follow-up prompt
 * never sorts behind freshly-remapped imported cloud messages.
 */
function postImportMessageID(messageID: string | undefined, afterMs: number | undefined): string | undefined {
  if (messageID === undefined) return undefined
  return Identifier.create("msg", "ascending", Math.max(Date.now(), (afterMs ?? 0) + 1))
}

export interface CloudSessionContext {
  readonly client: KiloClient | null
  currentSession: Session | null
  current?(): boolean
  readonly trackedSessionIds: Set<string>
  readonly connectionService: {
    recordMessageSessionId(messageId: string, sessionId: string): void
  }
  postMessage(msg: unknown): void
  notify?(message: string): void
  getWorkspaceDirectory(sessionId?: string): string
  gatherEditorContext(): Promise<EditorContext>
  runWithMessageConfirmation?<T>(
    messageID: string | undefined,
    label: string,
    run: () => Promise<T>,
  ): Promise<T | undefined>
}

const failureMessage = {
  retryable: "Cloud sessions are temporarily unavailable. Try again.",
  sign_in: "Sign in to Kilo to access cloud sessions.",
  reconnect: "Reconnect your Kilo account, or reauthorize the selected organization, to access cloud sessions.",
  organization_auth: "Authorize the selected organization to access cloud sessions.",
  unsupported: "Update Kilo to a version that supports cloud sessions in this mode.",
  denied: "This account does not have permission to access these cloud sessions.",
  invalid: "Kilo returned invalid cloud session data. Update Kilo or contact support.",
  not_found: "This cloud session is no longer available.",
} satisfies Record<CloudSessionFailure, string>

const failuresByReason: Readonly<Record<string, CloudSessionFailure>> = {
  not_available_in_this_mode: "unsupported",
  organization_access_blocked: "organization_auth",
  reconnect_required: "reconnect",
  store_inconsistent: "reconnect",
  store_prerequisite_absent: "reconnect",
  inactive: "sign_in",
  expired: "sign_in",
  revocation_pending: "sign_in",
  denied: "denied",
  invalid_request: "invalid",
  already_signed_in: "retryable",
  unavailable: "retryable",
  rate_limited: "retryable",
  account_busy: "retryable",
  store_unavailable: "retryable",
  cancelled: "retryable",
  pending: "retryable",
  sign_in_in_progress: "retryable",
  account_mismatch: "retryable",
}

function classify(error: unknown, status?: number): CloudSessionFailure {
  if (status === undefined) return "retryable"
  const reason = typeof error === "object" && error !== null && "error" in error ? error.error : undefined
  const failure =
    typeof reason === "string" && Object.hasOwn(failuresByReason, reason) ? failuresByReason[reason] : undefined
  if (failure) return failure
  if (status === 401) return "sign_in"
  if (status === 403) return "denied"
  if (status === 404) return "not_found"
  if (status === 429 || status >= 500) return "retryable"
  return "invalid"
}

/** The server refused the import because the account changed, possibly before the host has observed it. */
function accountMismatch(error: unknown) {
  return typeof error === "object" && error !== null && "error" in error && error.error === "account_mismatch"
}

/** A fresh local session that the webview can render, not an echo of the cloud session. */
function importedSession(session: Session, cloudSessionId: string) {
  return (
    !!session.id &&
    session.id !== cloudSessionId &&
    typeof session.time?.created === "number" &&
    typeof session.time.updated === "number"
  )
}

const sessionDate = z.iso.datetime({ offset: true })
const cloudPage = z.object({
  cliSessions: z.array(
    z.object({
      session_id: z.string().min(1),
      title: z.string().nullable(),
      created_at: sessionDate,
      updated_at: sessionDate,
    }),
  ),
  nextCursor: z.string().min(1).nullable(),
})

/** Fetch cloud sessions list and send to webview. */
export async function handleRequestCloudSessions(
  ctx: CloudSessionContext,
  message: { requestID: string; cursor?: string; limit?: number; gitUrl?: string },
): Promise<void> {
  const { requestID, ...filter } = message
  const fail = (failure: CloudSessionFailure) => {
    if (ctx.current?.() === false) {
      ctx.postMessage({ type: "cloudSessionsFailed", requestID, failure: "retryable", reset: true })
      return
    }
    ctx.postMessage({ type: "cloudSessionsFailed", requestID, failure })
  }
  if (!ctx.client) return fail("retryable")

  try {
    const result = await ctx.client.kilo.cloudSessions(
      { cursor: filter.cursor, limit: filter.limit, gitUrl: filter.gitUrl, directory: ctx.getWorkspaceDirectory() },
      { signal: AbortSignal.timeout(TIMEOUT) },
    )
    if (ctx.current?.() === false) return fail("retryable")
    const status = result.response?.status
    if (result.error !== undefined || (status !== undefined && status >= 400))
      return fail(classify(result.error, status))
    const page = cloudPage.safeParse(result.data)
    if (!page.success) return fail("invalid")

    ctx.postMessage({
      type: "cloudSessionsLoaded",
      requestID,
      sessions: page.data.cliSessions,
      nextCursor: page.data.nextCursor,
    })
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to fetch cloud sessions:", error)
    fail("retryable")
  }
}

/**
 * Fetch full cloud session data for read-only preview.
 * Transforms the export data into webview message format and sends it back.
 */
export async function handleRequestCloudSessionData(
  ctx: CloudSessionContext,
  input: { sessionId: string; requestID: string; scope: string; directory: string; current(): boolean },
): Promise<void> {
  const { sessionId, requestID } = input
  const fail = (error: string) => {
    if (!input.current()) return
    ctx.postMessage({
      type: "cloudSessionImportFailed",
      cloudSessionId: sessionId,
      requestID,
      error,
    })
  }
  if (!ctx.client) return fail("Not connected to CLI backend")

  try {
    const result = await ctx.client.kilo.cloud.session.get(
      { id: sessionId, directory: input.directory },
      { signal: AbortSignal.timeout(TIMEOUT) },
    )
    if (!input.current()) return
    const status = result.response?.status
    if (result.error !== undefined || (status !== undefined && status >= 400))
      return fail(failureMessage[classify(result.error, status)])
    const data = result.data as CloudSessionData | undefined
    if (data?.info?.id !== sessionId || !Array.isArray(data.messages)) return fail(failureMessage.invalid)

    // The export can invert same-millisecond ties; order by time, then id, like the CLI DB.
    const messages = (data.messages ?? [])
      .filter((m) => m.info)
      .sort((a, b) => (a.info.time?.created ?? 0) - (b.info.time?.created ?? 0) || (a.info.id < b.info.id ? -1 : 1))
      .map(mapCloudSessionMessageToWebviewMessage)

    ctx.postMessage({
      type: "cloudSessionDataLoaded",
      cloudSessionId: sessionId,
      requestID,
      scope: input.scope,
      title: data.info.title ?? "Untitled",
      messages,
    })
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Failed to load cloud session preview:", error)
    fail(failureMessage.retryable)
  }
}

/**
 * Import a cloud session to local storage, then send a new message on it.
 * This is the "clone on first message" flow — the cloud session becomes a
 * local session only when the user decides to continue it.
 */
export async function handleImportAndSend(
  ctx: CloudSessionContext,
  cloudSessionId: string,
  text: string,
  messageID?: string,
  providerID?: string,
  modelID?: string,
  agent?: string,
  variant?: string,
  files?: MessageFile[],
  review?: ReviewMessageData,
  command?: string,
  commandArgs?: string,
  browserFeedback?: BrowserFeedbackData,
  injectedTitle?: string,
): Promise<void> {
  const fail = (error: string, accountChanged = false) => {
    ctx.postMessage({
      type: "sendMessageFailed",
      error:
        accountChanged || ctx.current?.() === false
          ? "The account or workspace changed. Your message was not sent."
          : error,
      text,
      sessionID: `cloud:${cloudSessionId}`,
      messageID,
      files,
      review: command ? undefined : review,
      browserFeedback: command ? undefined : browserFeedback,
    })
  }
  const client = ctx.client
  if (!client) return fail("Not connected to CLI backend")
  const dir = ctx.getWorkspaceDirectory()
  let session: Session | undefined
  try {
    const result = await client.kilo.cloud.session.import(
      {
        sessionId: cloudSessionId,
        directory: dir,
      },
      { signal: AbortSignal.timeout(TIMEOUT) },
    )
    if (ctx.current?.() === false) return fail(failureMessage.retryable)
    const status = result.response?.status
    if (result.error !== undefined || (status !== undefined && status >= 400)) {
      return fail(failureMessage[classify(result.error, status)], accountMismatch(result.error))
    }
    session = result.data as Session | undefined
  } catch (error) {
    console.error("[Kilo New] KiloProvider: Cloud session import failed:", error)
    return fail(failureMessage.retryable)
  }
  if (!session || !importedSession(session, cloudSessionId)) return fail(failureMessage.invalid)

  // Track the new local session
  ctx.currentSession = session
  ctx.trackedSessionIds.add(session.id)

  // Notify webview of the import success
  ctx.postMessage({
    type: "cloudSessionImported",
    cloudSessionId,
    session: sessionToWebview(session),
  })

  // Step 2: Send the user's message/command on the new local session.
  // The webview minted `messageID` before `session.import` ran; mint a fresh post-import ID
  // for the server call so imported message IDs never sort after this follow-up message.
  const sent = postImportMessageID(messageID, session.time?.updated)
  const run = ctx.runWithMessageConfirmation ?? ((_id, _label, fn) => fn())
  try {
    await run(sent, "Cloud import send", async () => {
      if (sent) {
        ctx.connectionService.recordMessageSessionId(sent, session.id)
      }

      if (command) {
        const parts = files?.map((f) => ({
          type: "file" as const,
          mime: f.mime,
          url: f.url,
          filename: f.filename,
          source: f.source,
        }))
        const result = await client.session.command(
          {
            sessionID: session.id,
            directory: dir,
            command,
            arguments: commandArgs ?? "",
            messageID: sent,
            model: providerID && modelID ? `${providerID}/${modelID}` : undefined,
            agent,
            variant,
            parts,
          },
          // Commands run a full agent turn (potentially minutes); opt out of the bounded fetch timeout (#16497).
          {
            throwOnError: true,
            headers: { [CLI_REQUEST_TIMEOUT_HEADER]: CLI_REQUEST_TIMEOUT_NONE },
          },
        )
        if (command === "goal" && !commandArgs?.trim()) {
          const message = result.data.parts
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n")
          if (message) ctx.notify?.(message)
        }
        return
      }

      const parts: Array<TextPartInput | FilePartInput> = []
      if (files) {
        for (const f of files) {
          parts.push({ type: "file", mime: f.mime, url: f.url, filename: f.filename, source: f.source })
        }
      }
      parts.push({
        type: "text",
        text,
        metadata: mergeInjected(feedbackMetadata(review, browserFeedback), injectedTitle),
      })

      const editorContext = await ctx.gatherEditorContext()
      await client.session.promptAsync(
        {
          sessionID: session.id,
          directory: dir,
          messageID: sent,
          parts,
          model: providerID && modelID ? { providerID, modelID } : undefined,
          agent,
          variant,
          editorContext,
        },
        { throwOnError: true },
      )
    })
    if (messageID && command && completesWithoutStatus(command)) {
      ctx.postMessage({ type: "sessionCommandCompleted", messageID })
    }
  } catch (err) {
    console.error("[Kilo New] Failed to send message after cloud import:", err)
    ctx.postMessage({
      type: "sendMessageFailed",
      error: err instanceof Error ? err.message : "Failed to send message after import",
      text,
      sessionID: session.id,
      draftID: session.id,
      messageID,
      files,
      review: command ? undefined : review,
      browserFeedback: command ? undefined : browserFeedback,
    })
  }
}

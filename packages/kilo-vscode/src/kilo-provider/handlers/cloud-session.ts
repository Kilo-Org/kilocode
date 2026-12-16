/**
 * Cloud session handlers — extracted from KiloProvider.
 *
 * Manages fetching cloud sessions, previewing them, and the "import + send"
 * flow that clones a cloud session locally on first message. No vscode dependency.
 */

import type { KiloClient, Session, TextPartInput, FilePartInput } from "@kilocode/sdk/v2/client"
import type { CloudSessionData, EditorContext } from "../../services/cli-backend/types"
import { getErrorMessage, sessionToWebview, mapCloudSessionMessageToWebviewMessage } from "../../kilo-provider-utils"
import type { MessageFile } from "../message-files"
import { type ReviewMessageData } from "../../shared/review-comments"
import { feedbackMetadata, type BrowserFeedbackData } from "../../shared/browser-feedback"
import { mergeInjected } from "../../shared/injected-prompt"
import { completesWithoutStatus } from "../command-completion"
import type { CloudSessionFailure } from "../../../webview-ui/src/types/messages/extension-messages"

const TIMEOUT = 30_000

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

function classify(error: unknown, status?: number): CloudSessionFailure {
  const reason = typeof error === "object" && error !== null && "error" in error ? error.error : undefined
  if (reason === "not_available_in_this_mode") return "unsupported"
  if (reason === "organization_access_blocked") return "organization_auth"
  if (reason === "reconnect_required") return "reconnect"
  if (reason === "inactive" || status === 401) return "sign_in"
  if (reason === "denied" || status === 403) return "denied"
  if (status === 404) return "not_found"
  if (
    status === 429 || (status !== undefined && status >= 500) ||
    reason === "unavailable" || reason === "rate_limited" || reason === "account_busy" ||
    reason === "store_unavailable" || reason === "cancelled" || reason === "pending" || reason === "sign_in_in_progress"
  ) return "retryable"
  return "invalid"
}

/** Fetch cloud sessions list and send to webview. */
export async function handleRequestCloudSessions(
  ctx: CloudSessionContext,
  message: { requestID: string; cursor?: string; limit?: number; gitUrl?: string },
): Promise<void> {
  const { requestID, ...filter } = message
  const fail = (failure: CloudSessionFailure) => {
    if (ctx.current?.() === false) return
    ctx.postMessage({ type: "cloudSessionsFailed", requestID, failure })
  }
  if (!ctx.client) return fail("retryable")

  try {
    const result = await ctx.client.kilo.cloudSessions(
      { cursor: filter.cursor, limit: filter.limit, gitUrl: filter.gitUrl, directory: ctx.getWorkspaceDirectory() },
      { signal: AbortSignal.timeout(TIMEOUT) },
    )
    if (ctx.current?.() === false) return
    const status = result.response?.status
    if (result.error !== undefined || (status !== undefined && status >= 400)) return fail(classify(result.error, status))
    const page = result.data
    if (!Array.isArray(page?.cliSessions) || (page.nextCursor !== null && typeof page.nextCursor !== "string"))
      return fail("invalid")

    ctx.postMessage({
      type: "cloudSessionsLoaded",
      requestID,
      sessions: page.cliSessions,
      nextCursor: page.nextCursor,
    })
  } catch {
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
    if (!data) return fail(failureMessage.invalid)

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
  } catch {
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
  if (!ctx.client) {
    ctx.postMessage({
      type: "cloudSessionImportFailed",
      cloudSessionId,
      error: "Not connected to CLI backend",
    })
    return
  }

  const client = ctx.client
  const dir = ctx.getWorkspaceDirectory()

  const fail = (failure: CloudSessionFailure) => {
    if (ctx.current?.() === false) return
    ctx.postMessage({ type: "cloudSessionImportFailed", cloudSessionId, error: failureMessage[failure] })
  }
  let session: Session | undefined
  try {
    const result = await ctx.client.kilo.cloud.session.import(
      {
        sessionId: cloudSessionId,
        directory: dir,
      },
      { signal: AbortSignal.timeout(TIMEOUT) },
    )
    if (ctx.current?.() === false) return
    const status = result.response?.status
    if (result.error !== undefined || (status !== undefined && status >= 400))
      return fail(classify(result.error, status))
    session = result.data as Session | undefined
  } catch {
    return fail("retryable")
  }
  if (!session?.id) return fail("invalid")

  // Track the new local session
  ctx.currentSession = session
  ctx.trackedSessionIds.add(session.id)

  // Notify webview of the import success
  ctx.postMessage({
    type: "cloudSessionImported",
    cloudSessionId,
    session: sessionToWebview(session),
  })

  // Step 2: Send the user's message/command on the new local session
  const run = ctx.runWithMessageConfirmation ?? ((_id, _label, fn) => fn())
  try {
    await run(messageID, "Cloud import send", async () => {
      if (messageID) {
        ctx.connectionService.recordMessageSessionId(messageID, session.id)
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
            messageID,
            model: providerID && modelID ? `${providerID}/${modelID}` : undefined,
            agent,
            variant,
            parts,
          },
          { throwOnError: true },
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
          messageID,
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

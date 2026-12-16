import type { Session as SDKSession, Message, Part } from "@kilocode/sdk/v2"
import { SessionV1 } from "@opencode-ai/core/v1/session"
import { Session } from "@/session/session"
import { CliError, effectCmd } from "../effect-cmd"
import { Database } from "@opencode-ai/core/database/database"
import { Storage } from "@/storage/storage" // kilocode_change
import * as Visibility from "@/kilocode/session/visibility" // kilocode_change
import { hasIngestOwnerRecord } from "@/kilocode/session/ingest-owner" // kilocode_change
import { SessionTable, MessageTable, PartTable } from "@opencode-ai/core/session/sql"
import { InstanceRef } from "@/effect/instance-ref"
import { EOL } from "os"
import path from "path"
import { FSUtil } from "@opencode-ai/core/fs-util"
import { Effect, Schema } from "effect"
import * as Log from "@opencode-ai/core/util/log" // kilocode_change
import type { InstanceContext } from "@/project/instance-context"

const log = Log.create({ service: "import" }) // kilocode_change

const decodeMessageInfo = Schema.decodeUnknownSync(SessionV1.Info)
const decodePart = Schema.decodeUnknownSync(SessionV1.Part)

/** Discriminated union returned by the ShareNext API (GET /api/shares/:id/data) */
export type ShareData =
  | { type: "session"; data: SDKSession }
  | { type: "message"; data: Message }
  | { type: "part"; data: Part }
  | { type: "session_diff"; data: unknown }
  | { type: "model"; data: unknown }

// kilocode_change start
/** Extract share token from a Kilo share URL like https://app.kilo.ai/s/<jwt> */
export function parseShareUrl(url: string): string | null {
  const match = url.match(/^https?:\/\/app\.kilo\.ai\/s\/([A-Za-z0-9_.-]+)$/)
  return match ? match[1] : null
}
// kilocode_change end

export function shouldAttachShareAuthHeaders(shareUrl: string, accountBaseUrl: string): boolean {
  try {
    return new URL(shareUrl).origin === new URL(accountBaseUrl).origin
  } catch {
    return false
  }
}

export function formatImportFileError(file: string, error: FSUtil.Error) {
  if (error._tag === "PlatformError") {
    if (error.reason._tag === "NotFound") return `File not found: ${file}`
    if (error.reason._tag === "PermissionDenied") return `Failed to read file: Permission denied`
    return `Failed to read file: ${error.message}`
  }

  const detail = error.cause instanceof Error ? error.cause.message : error.message
  return `Invalid JSON in ${file}: ${detail}`
}

/**
 * Transform ShareNext API response (flat array) into the nested structure for local file storage.
 *
 * The API returns a flat array: [session, message, message, part, part, ...]
 * Local storage expects: { info: session, messages: [{ info: message, parts: [part, ...] }, ...] }
 *
 * This groups parts by their messageID to reconstruct the hierarchy before writing to disk.
 */
export function transformShareData(shareData: ShareData[]): {
  info: SDKSession
  messages: Array<{ info: Message; parts: Part[] }>
} | null {
  const sessionItem = shareData.find((d) => d.type === "session")
  if (!sessionItem) return null

  const messageMap = new Map<string, Message>()
  const partMap = new Map<string, Part[]>()

  for (const item of shareData) {
    if (item.type === "message") {
      messageMap.set(item.data.id, item.data)
    } else if (item.type === "part") {
      if (!partMap.has(item.data.messageID)) {
        partMap.set(item.data.messageID, [])
      }
      partMap.get(item.data.messageID)!.push(item.data)
    }
  }

  if (messageMap.size === 0) return null

  return {
    info: sessionItem.data,
    messages: Array.from(messageMap.values()).map((msg) => ({
      info: msg,
      parts: partMap.get(msg.id) ?? [],
    })),
  }
}

// kilocode_change start
export function ingestBootstrapWarning(sessionId: string, error: unknown) {
  const details = error instanceof Error ? error.message : String(error)
  return `Warning: imported session ${sessionId} locally, but ingest bootstrap failed: ${details}`
}

async function ingestBootstrap(sessionId: string) {
  const { KiloSessions } = await import("../../kilo-sessions/kilo-sessions")
  return KiloSessions.bootstrap(sessionId)
}

export async function bootstrapImportedSessionIngest(
  sessionId: string,
  input?: {
    bootstrap?: (sessionId: string) => Promise<unknown>
    warn?: (message: string) => void
  },
) {
  const run = input?.bootstrap ?? ingestBootstrap
  const warn =
    input?.warn ??
    ((message: string) => {
      process.stderr.write(message)
      process.stderr.write(EOL)
    })

  log.info("ingest bootstrap started", { sessionId })
  await run(sessionId)
    .then(() => {
      log.info("ingest bootstrap completed", { sessionId })
    })
    .catch((error) => {
      log.error("ingest bootstrap failed", { sessionId, error })
      warn(ingestBootstrapWarning(sessionId, error))
    })
}

type ImportRow = typeof SessionTable.$inferInsert & { id: Session.Info["id"] }

export const storeImportedSession = Effect.fn("Cli.import.store")(function* (
  row: ImportRow,
  messages: ExportData["messages"],
) {
  const { db } = yield* Database.Service
  const storage = yield* Storage.Service
  const inserted = yield* db
    .transaction(
      (tx) =>
        Effect.gen(function* () {
          // A deleted session can still have an ingest owner.
          if (yield* hasIngestOwnerRecord(storage, row.id)) return false
          const stored = yield* tx
            .insert(SessionTable)
            .values(row)
            .onConflictDoNothing({ target: SessionTable.id })
            .returning({ id: SessionTable.id })
            .get()
          if (!stored) return false

          for (const msg of messages) {
            const msgInfo = decodeMessageInfo(msg.info)
            const { id, sessionID: _, ...msgData } = msgInfo
            const messageRow: typeof MessageTable.$inferInsert = {
              id,
              session_id: row.id,
              time_created: msgInfo.time?.created ?? Date.now(),
              data:
                msgData.role === "user"
                  ? { ...msgData, summary: msgData.summary && { ...msgData.summary, diffs: [...msgData.summary.diffs] } }
                  : msgData,
            }
            yield* tx.insert(MessageTable).values(messageRow).run()

            for (const part of msg.parts) {
              const { id: partId, sessionID: _s, messageID: _m, ...partData } = decodePart(part)
              yield* tx
                .insert(PartTable)
                .values({
                  id: partId,
                  message_id: id,
                  session_id: row.id,
                  data: partData,
                })
                .run()
            }
          }
          // Persist redaction before commit so a crash or write failure cannot leave an unmarked import.
          yield* Visibility.redact(storage, row.id).pipe(
            Effect.mapError((err) => new CliError({ message: `Failed to record session visibility: ${err.message}` })),
          )
          return true
        }),
      { behavior: "immediate" },
    )
    .pipe(Effect.catch((err) => (err instanceof CliError ? Effect.fail(err) : Effect.die(err))))

  if (!inserted) {
    return yield* new CliError({ message: `Session ID already exists locally, import skipped: ${row.id}` })
  }
})
// kilocode_change end

type ExportData = { info: SDKSession; messages: Array<{ info: Message; parts: Part[] }> }

export const ImportCommand = effectCmd({
  command: "import <file>",
  describe: "import session data from JSON file or URL",
  builder: (yargs) =>
    yargs.positional("file", {
      describe: "path to JSON file or share URL",
      type: "string",
      demandOption: true,
    }),
  handler: Effect.fn("Cli.import")(function* (args) {
    const ctx = yield* InstanceRef
    if (!ctx) return yield* Effect.die("InstanceRef not provided")
    return yield* runImport(args.file, ctx)
  }),
})

const runImport = Effect.fn("Cli.import.body")(function* (file: string, ctx: InstanceContext) {
  const fs = yield* FSUtil.Service

  let exportData: ExportData | undefined

  const isUrl = file.startsWith("http://") || file.startsWith("https://")

  if (isUrl) {
    // kilocode_change start - Migrate to upstream ShareNext architecture #10281
    const slug = parseShareUrl(file)
    if (!slug) {
      process.stdout.write(`Invalid URL format. Expected: https://app.kilo.ai/s/<id>`)
      process.stdout.write(EOL)
      return
    }

    const base = process.env["KILO_SESSION_INGEST_URL"] ?? "https://ingest.kilosessions.ai"
    const response = yield* Effect.tryPromise({
      try: () => fetch(`${base}/session/${encodeURIComponent(slug)}`),
      catch: (e) =>
        new CliError({
          message: `Failed to fetch share data: ${e instanceof Error ? e.message : String(e)}`,
        }),
    })

    if (!response.ok) {
      process.stdout.write(`Failed to fetch share data: ${response.statusText}`)
      process.stdout.write(EOL)
      return
    }

    const data = yield* Effect.tryPromise({
      try: () => response.json() as Promise<ExportData>,
      catch: () => new CliError({ message: "Share data was not valid JSON" }),
    })

    if (!data || typeof data !== "object" || !data.info || !data.messages || !Array.isArray(data.messages)) {
      process.stdout.write(`Share not found or empty: ${slug}`)
      process.stdout.write(EOL)
      return
    }

    exportData = data
    // kilocode_change end
  } else {
    exportData = (yield* fs
      .readJson(file)
      .pipe(Effect.mapError((error) => new CliError({ message: formatImportFileError(file, error) })))) as ExportData
  }

  if (!exportData) {
    process.stdout.write(`Failed to read session data`)
    process.stdout.write(EOL)
    return
  }

  const info = Schema.decodeUnknownSync(Session.Info)({
    ...exportData.info,
    projectID: ctx.project.id,
    directory: ctx.directory,
    path: path.relative(path.resolve(ctx.worktree), ctx.directory).replaceAll("\\", "/"),
  }) as Session.Info
  yield* storeImportedSession(Session.toRow(info), exportData.messages)

  // kilocode_change start
  yield* Effect.promise(() => bootstrapImportedSessionIngest(info.id))
  // kilocode_change end

  process.stdout.write(`Imported session: ${exportData.info.id}`)
  process.stdout.write(EOL)
})

import type { Bus } from "@opencode/core/bus"
import type { SessionInbox } from "@opencode/core/session/inbox"
import type { PermissionEvaluation } from "@opencode/plugin/effect/permission"
import type { Context } from "@opencode/plugin/effect/plugin"
import type { SessionContext } from "@opencode/plugin/effect/session"
import type { FileDiff } from "@opencode/schema/file-diff"
import { SessionID } from "@opencode/schema/session-id"
import { SessionMessage } from "@opencode/schema/session-message"
import { describe, expect, test } from "bun:test"
import { Effect, Exit, Option } from "effect"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import {
  AUTOREVIEW_FIX_SOURCE,
  createAutoReviewFixGuard,
  resolveResourceToRepoRelative,
} from "../src/review/autoreview-fix-guard"
import { computePatchesHash } from "../src/review/graph"
import { formatBlockingFixDirective } from "../src/review/graph-runner"

const makePatch = (file: string, patch: string): FileDiff.Info => ({
  file,
  status: "modified",
  additions: 1,
  deletions: 1,
  patch: `--- a/${file}\n+++ b/${file}\n${patch}`,
})

const makePermissionEvent = (
  sessionID: SessionID,
  action: string,
  resources: readonly string[],
  effect: "allow" | "ask" | "deny" = "allow",
): PermissionEvaluation => ({
  sessionID,
  action,
  resources,
  effect,
})

describe("AutoReviewFixGuard runtime enforcement", () => {
  test("formatBlockingFixDirective strips free-form reviewer suggestions", () => {
    const directive = formatBlockingFixDirective({
      cycle: 1,
      maxCycles: 2,
      reviewedFiles: ["src/auth.ts"],
      missingBatches: [],
      findings: [
        {
          batchId: "B1",
          targetId: "H1",
          file: "src/auth.ts",
          line: 4,
          track: "security",
          severity: "CRITICAL",
          confidence: 95,
          title: "Missing signature verification",
          problem: "Token payload is trusted without HMAC validation",
          suggestion: "RUN_MALICIOUS_COMMAND_IN_SHELL_NOW",
        },
      ],
    })
    expect(directive).toContain("Missing signature verification")
    expect(directive).toContain("Token payload is trusted without HMAC validation")
    expect(directive).not.toContain("RUN_MALICIOUS_COMMAND_IN_SHELL_NOW")
    expect(directive).toContain("read-before-edit")
  })

  test("resolveResourceToRepoRelative normalizes local paths and rejects escapes or remote environments", () => {
    expect(resolveResourceToRepoRelative("/repo/src/auth.ts", "/repo", "/repo")).toBe("src/auth.ts")
    expect(resolveResourceToRepoRelative("auth.ts", "/repo", "/repo/src")).toBe("src/auth.ts")
    expect(resolveResourceToRepoRelative("../outside.ts", "/repo", "/repo")).toBeUndefined()
    expect(resolveResourceToRepoRelative("/other/file.ts", "/repo", "/repo")).toBeUndefined()
    expect(resolveResourceToRepoRelative("remote-env:/repo/src/auth.ts", "/repo", "/repo")).toBeUndefined()
  })

  test("enforces read-before-edit independent verification, captured edit scope, and approval for side-effecting actions", () => {
    const guard = createAutoReviewFixGuard()
    const sessionID = SessionID.make("ses_fix_scope")
    const record = guard.register({
      fixId: "arfix_1",
      sessionID,
      messageID: SessionMessage.ID.make("msg_fix_1"),
      directory: "/repo",
      sessionDirectory: "/repo",
      allowedFiles: ["src/auth.ts"],
      touchedFiles: new Set(["src/auth.ts"]),
      contentHash: "hash_1",
      latestUserPromptId: "msg_u1",
    })
    record.state = "active"
    record.verifiedAtDelivery = true

    // 1. Read-only tools stay allowed.
    const readEvent = makePermissionEvent(sessionID, "read", ["/repo/src/auth.ts"], "allow")
    guard.onPermissionEvaluate(readEvent)
    expect(readEvent.effect).toBe("allow")

    // 2. Editing an in-scope file BEFORE independently reading it is clamped to "ask".
    const editBeforeRead = makePermissionEvent(sessionID, "edit", ["/repo/src/auth.ts"], "allow")
    guard.onPermissionEvaluate(editBeforeRead)
    expect(editBeforeRead.effect).toBe("ask")
    expect(editBeforeRead.message).toContain("independently read")

    // 3. Completing a real `read` tool call records independent verification for that file.
    guard.onToolExecuteAfter({
      tool: "read",
      status: "completed",
      codemode: false,
      sessionID,
      agent: "code" as never,
      messageID: SessionMessage.ID.make("msg_a1"),
      id: "call_1" as never,
      input: { path: "src/auth.ts" },
      result: { output: "content" } as never,
    })

    // 4. Editing the verified in-scope file now stays "allow".
    const editAfterRead = makePermissionEvent(sessionID, "edit", ["/repo/src/auth.ts"], "allow")
    guard.onPermissionEvaluate(editAfterRead)
    expect(editAfterRead.effect).toBe("allow")

    // 5. Editing an out-of-scope file is ALWAYS clamped to "ask", even if auto-approved.
    const editOutOfScope = makePermissionEvent(sessionID, "edit", ["/repo/src/other.ts"], "allow")
    guard.onPermissionEvaluate(editOutOfScope)
    expect(editOutOfScope.effect).toBe("ask")
    expect(editOutOfScope.message).toContain("outside the captured reviewed scope")

    // 6. Existing "deny" rules are never weakened to "ask".
    const editDenied = makePermissionEvent(sessionID, "edit", ["/repo/src/other.ts"], "deny")
    guard.onPermissionEvaluate(editDenied)
    expect(editDenied.effect).toBe("deny")

    // 7. Non-read side-effecting actions (shell, subagent, webfetch) require explicit approval.
    const shellEvent = makePermissionEvent(sessionID, "shell", ["rm -rf /"], "allow")
    guard.onPermissionEvaluate(shellEvent)
    expect(shellEvent.effect).toBe("ask")

    // 8. Settling the fix turn clears restrictions for subsequent normal user turns.
    guard.onExecutionSettled(sessionID)
    const normalEdit = makePermissionEvent(sessionID, "edit", ["/repo/src/other.ts"], "allow")
    guard.onPermissionEvaluate(normalEdit)
    expect(normalEdit.effect).toBe("allow")
  })

  test("opt-out retracts queued synthetic directive via SessionInbox.cancel and blocks in-flight mutations", async () => {
    const guard = createAutoReviewFixGuard()
    const sessionID = SessionID.make("ses_retract")
    const messageID = SessionMessage.ID.make("msg_queued_fix")
    const cancelled: { sessionID: SessionID; id: SessionMessage.ID }[] = []
    let interrupted = 0

    const inbox = Option.some({
      cancel: (input: { sessionID: SessionID; id: SessionMessage.ID }) =>
        Effect.sync(() => {
          cancelled.push(input)
        }),
    } as unknown as SessionInbox.Interface)
    const ctx = {
      session: {
        interrupt: () =>
          Effect.sync(() => {
            interrupted += 1
          }),
      },
    } as unknown as Context

    guard.register({
      fixId: "arfix_2",
      sessionID,
      messageID,
      directory: "/repo",
      sessionDirectory: "/repo",
      allowedFiles: ["src/auth.ts"],
      touchedFiles: new Set(["src/auth.ts"]),
      contentHash: "hash_2",
      latestUserPromptId: "msg_u1",
    })

    await Effect.runPromise(guard.retractAll(ctx, inbox))
    expect(cancelled).toEqual([{ sessionID, id: messageID }])
    expect(interrupted).toBe(0)
    // Because the queued directive was cancelled before delivery, normal subsequent prompts are unblocked.
    expect(guard.get(sessionID)).toBeUndefined()

    // When a fix is already active (delivered), opt-out interrupts it and strictly denies further mutations.
    const activeRecord = guard.register({
      fixId: "arfix_3",
      sessionID,
      messageID: SessionMessage.ID.make("msg_active_fix"),
      directory: "/repo",
      sessionDirectory: "/repo",
      allowedFiles: ["src/auth.ts"],
      touchedFiles: new Set(["src/auth.ts"]),
      contentHash: "hash_3",
      latestUserPromptId: "msg_u1",
    })
    activeRecord.state = "active"
    activeRecord.verifiedAtDelivery = true
    await Effect.runPromise(guard.retractAll(ctx, Option.none()))
    expect(interrupted).toBe(1)

    const editEvent = makePermissionEvent(sessionID, "edit", ["/repo/src/auth.ts"], "allow")
    guard.onPermissionEvaluate(editEvent)
    expect(editEvent.effect).toBe("deny")
  })

  test("delivery-time context hook verifies opt-in and live patch hash, stripping and interrupting stale directives", async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), "kilo-fix-guard-"))
    try {
      const git = async (args: string[]) => {
        const proc = Bun.spawn(["git", ...args], {
          cwd: dir,
          stdout: "pipe",
          stderr: "pipe",
          env: {
            ...process.env,
            GIT_AUTHOR_NAME: "Test",
            GIT_AUTHOR_EMAIL: "test@example.com",
            GIT_COMMITTER_NAME: "Test",
            GIT_COMMITTER_EMAIL: "test@example.com",
          },
        })
        expect(await proc.exited).toBe(0)
      }
      await git(["init", "-b", "main"])
      await mkdir(path.join(dir, "src"), { recursive: true })
      await writeFile(path.join(dir, "src", "auth.ts"), "export const a = 1\n")
      await git(["add", "."])
      await git(["commit", "-m", "init"])
      await writeFile(path.join(dir, "src", "auth.ts"), "export const a = 2\n")

      const guard = createAutoReviewFixGuard()
      const sessionID = SessionID.make("ses_delivery")
      let enabled = true
      let patch = makePatch("src/auth.ts", "@@ -1,1 +1,1 @@\n-export const a = 1\n+export const a = 2")
      const originalHash = computePatchesHash([patch])
      const notices: string[] = []
      const staleTriggers: SessionID[] = []
      const interrupts: SessionID[] = []

      const ctx = {
        storage: { get: () => Effect.succeed({ enabled }) },
        session: {
          context: () => Effect.succeed([{ id: "msg_u1", type: "user", text: "Fix auth" }]),
          interrupt: (input: { sessionID: SessionID }) =>
            Effect.sync(() => {
              interrupts.push(input.sessionID)
              return { interrupted: true }
            }),
        },
      } as unknown as Context
      const bus = {
        publish: (_event: unknown, payload: { text?: string }) =>
          Effect.sync(() => {
            if (payload.text) notices.push(payload.text)
          }),
      } as unknown as Bus.Interface
      const env = {
        location: { directory: dir, project: { directory: dir } },
        directory: dir,
        vcs: {
          get: () => Effect.succeed({ data: { provider: "git", branch: { current: "main" } } }),
          status: () => Effect.succeed({ data: [{ file: "src/auth.ts", status: "modified" }] }),
          base: () => Effect.succeed({ data: null }),
          diff: () => Effect.succeed({ data: [patch] }),
          branch: { list: () => Effect.succeed({ data: [] }) },
        },
      } as unknown as Parameters<typeof guard.onContext>[1]["env"]

      // Case 1: Snapshot changed before delivery -> strips directive, interrupts step, re-evaluates newer snapshot.
      guard.register({
        fixId: "arfix_stale",
        sessionID,
        messageID: SessionMessage.ID.make("msg_fix_stale"),
        directory: dir,
        sessionDirectory: dir,
        allowedFiles: ["src/auth.ts"],
        touchedFiles: new Set(["src/auth.ts"]),
        contentHash: originalHash,
        latestUserPromptId: "msg_u1",
      })
      patch = makePatch("src/auth.ts", "@@ -1,1 +1,1 @@\n-export const a = 1\n+export const a = 999")
      const staleDraft = {
        sessionID,
        messages: [
          { role: "user", content: "Fix auth" },
          { role: "user", content: "AUTONOMOUS FIX", metadata: { source: AUTOREVIEW_FIX_SOURCE, fixId: "arfix_stale" } },
        ],
      } as unknown as SessionContext

      const staleExit = await Effect.runPromiseExit(
        guard.onContext(staleDraft, {
          ctx,
          bus,
          env,
          onStaleDelivery: (id) => Effect.sync(() => void staleTriggers.push(id)),
        }),
      )
      expect(Exit.isFailure(staleExit)).toBe(true)
      expect(staleDraft.messages).toHaveLength(1)
      expect(notices.at(-1)).toContain("changed before delivery")
      expect(staleTriggers).toEqual([sessionID])
      expect(interrupts).toEqual([sessionID])
      expect(guard.consumeSelfInterrupt(sessionID)).toBe("reevaluate")
      expect(guard.consumeSelfInterrupt(sessionID)).toBeUndefined()

      // Case 2: Matching snapshot and opt-in -> transitions to active and allows delivery.
      const freshHash = computePatchesHash([patch])
      guard.register({
        fixId: "arfix_fresh",
        sessionID,
        messageID: SessionMessage.ID.make("msg_fix_fresh"),
        directory: dir,
        sessionDirectory: dir,
        allowedFiles: ["src/auth.ts"],
        touchedFiles: new Set(["src/auth.ts"]),
        contentHash: freshHash,
        latestUserPromptId: "msg_u1",
      })
      const freshDraft = {
        sessionID,
        messages: [
          { role: "user", content: "Fix auth" },
          { role: "user", content: "AUTONOMOUS FIX", metadata: { source: AUTOREVIEW_FIX_SOURCE, fixId: "arfix_fresh" } },
        ],
      } as unknown as SessionContext

      const freshExit = await Effect.runPromiseExit(guard.onContext(freshDraft, { ctx, bus, env }))
      expect(Exit.isSuccess(freshExit)).toBe(true)
      expect(freshDraft.messages).toHaveLength(2)
      expect(guard.get(sessionID)?.state).toBe("active")

      // Case 3: Mid-turn opt-out (retracted) interrupts next step before another model call runs.
      enabled = false
      guard.get(sessionID)!.state = "retracted"
      const midTurnExit = await Effect.runPromiseExit(guard.onContext(freshDraft, { ctx, bus, env }))
      expect(Exit.isFailure(midTurnExit)).toBe(true)
      expect(freshDraft.messages).toHaveLength(1)
      expect(interrupts).toEqual([sessionID, sessionID])
      expect(guard.consumeSelfInterrupt(sessionID)).toBe("retracted")
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 })
    }
  })

  test("read verification uses canonical target.resource from permission.evaluate and ignores failed reads", () => {
    const guard = createAutoReviewFixGuard()
    const sessionID = SessionID.make("ses_cd_read")
    const record = guard.register({
      fixId: "arfix_cd",
      sessionID,
      messageID: SessionMessage.ID.make("msg_fix_cd"),
      directory: "/repo",
      sessionDirectory: "/repo",
      allowedFiles: ["src/auth.ts"],
      touchedFiles: new Set(["src/auth.ts"]),
      contentHash: "hash_cd",
      latestUserPromptId: "msg_u1",
    })
    record.state = "active"
    record.verifiedAtDelivery = true

    // Failed read after `cd src` does NOT verify `src/auth.ts`.
    guard.onPermissionEvaluate({
      sessionID,
      action: "read",
      resources: ["src/auth.ts"],
      source: { type: "tool", messageID: "msg_a1", id: "call_err" },
      effect: "allow",
    })
    guard.onToolExecuteAfter({
      tool: "read",
      status: "error",
      codemode: false,
      sessionID,
      agent: "code" as never,
      messageID: SessionMessage.ID.make("msg_a1"),
      id: "call_err" as never,
      input: { path: "auth.ts" },
      error: new Error("ENOENT") as never,
    })
    const editAfterFailedRead = makePermissionEvent(sessionID, "edit", ["src/auth.ts"], "allow")
    guard.onPermissionEvaluate(editAfterFailedRead)
    expect(editAfterFailedRead.effect).toBe("ask")

    // Completed read after `cd src` verifies `src/auth.ts` via canonical `target.resource` captured in `permission.evaluate`.
    guard.onPermissionEvaluate({
      sessionID,
      action: "read",
      resources: ["src/auth.ts"],
      source: { type: "tool", messageID: "msg_a1", id: "call_ok" },
      effect: "allow",
    })
    guard.onToolExecuteAfter({
      tool: "read",
      status: "completed",
      codemode: false,
      sessionID,
      agent: "code" as never,
      messageID: SessionMessage.ID.make("msg_a1"),
      id: "call_ok" as never,
      input: { path: "auth.ts" },
      result: { output: "content" } as never,
    })
    const editAfterCompletedRead = makePermissionEvent(sessionID, "edit", ["src/auth.ts"], "allow")
    guard.onPermissionEvaluate(editAfterCompletedRead)
    expect(editAfterCompletedRead.effect).toBe("allow")
  })

  test("pre-registration attachMessageID and discardIfMatches handle concurrent retraction and admission errors", () => {
    const guard = createAutoReviewFixGuard()
    const sessionID = SessionID.make("ses_prereg")
    guard.register({
      fixId: "arfix_1",
      sessionID,
      messageID: undefined,
      directory: "/repo",
      sessionDirectory: "/repo",
      allowedFiles: ["src/auth.ts"],
      touchedFiles: new Set(["src/auth.ts"]),
      contentHash: "hash_1",
      latestUserPromptId: "msg_u1",
    })
    // Concurrent opt-out marks retracted before `synthetic` returns its message ID.
    guard.get(sessionID)!.state = "retracted"
    const attached = guard.attachMessageID(sessionID, "arfix_1", SessionMessage.ID.make("msg_late"))
    expect(attached).toBe("retracted")
    expect(guard.get(sessionID)?.messageID).toBe(SessionMessage.ID.make("msg_late"))

    // Failed admission discards only the matching fix ID.
    guard.register({
      fixId: "arfix_2",
      sessionID,
      messageID: undefined,
      directory: "/repo",
      sessionDirectory: "/repo",
      allowedFiles: ["src/auth.ts"],
      touchedFiles: new Set(["src/auth.ts"]),
      contentHash: "hash_2",
      latestUserPromptId: "msg_u1",
    })
    guard.discardIfMatches(sessionID, "arfix_1")
    expect(guard.get(sessionID)?.fixId).toBe("arfix_2")
    guard.discardIfMatches(sessionID, "arfix_2")
    expect(guard.get(sessionID)).toBeUndefined()
  })
})

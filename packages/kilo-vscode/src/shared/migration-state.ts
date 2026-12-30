// Where the move to Kilo v2 stands, as the host tells the webviews (src/migration-watch.ts follows the status and
// src/migration-welcome.ts runs the welcome card on top of it).
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"

/** `checking` until the first answer, `gated` while the server serves only the move, `open` once it serves all. */
export type MigrationPhase = "checking" | "gated" | "open"
export type MigrationSnapshot = { readonly phase: MigrationPhase; readonly status?: KiloMigrationRpc.Status; readonly unavailable?: boolean }

/** The welcome questions, in order. */
export type MigrationStep = "sessions" | "backup" | "ready"

/** What a session choice leaves behind: sessions, and Agent Manager worktrees that lose a conversation. */
export type MigrationLeft = { readonly sessions: number; readonly worktrees: number }

/** The session choices the card offers; the host turns a window into a date with its own clock. */
export type MigrationSessionPick = "all" | "twoWeeks" | "month" | "none"

export type MigrationAnswers = {
  readonly sessions?: MigrationSessionPick
  /** Set with `sessions`. */
  readonly left?: MigrationLeft
  readonly backup?: boolean
}

/** What the sidebar card shows. */
export type MigrationCard =
  | { readonly kind: "checking" }
  /** Another Kilo window (VS Code or a terminal) holds the welcome questions; this one follows the move. */
  | { readonly kind: "waiting" }
  | {
      readonly kind: "ask"
      readonly step: MigrationStep
      readonly inventory: KiloMigrationRpc.Inventory
      /** The sessions of the last 2 weeks and 30 days, and what each choice leaves behind. */
      readonly counts: { readonly twoWeeks: number; readonly month: number }
      readonly left: Readonly<Record<MigrationSessionPick, MigrationLeft>>
      readonly answers: MigrationAnswers
      /** The user chose Not ready: nothing changed, and the questions start again. */
      readonly notReady?: boolean
    }
  | { readonly kind: "running"; readonly status: KiloMigrationRpc.Status }
  /** The move runs on another session store; the card only says so, with no actions. */
  | { readonly kind: "elsewhere" }
  | { readonly kind: "failed"; readonly status: KiloMigrationRpc.Status }
  | { readonly kind: "done"; readonly report: KiloMigrationRpc.Report }

/** Why `start` or `resume` was refused, for the card to put in words. */
export type MigrationError =
  /** The server didn't answer. */
  | { readonly kind: "lost" }
  /** Programs that have the Kilo v1 session store open. */
  | { readonly kind: "running"; readonly programs: readonly string[] }
  | { readonly kind: "space"; readonly required: number; readonly available: number }
  | { readonly kind: "invalidChoice"; readonly message: string }
  | { readonly kind: "failed"; readonly message: string }

/** The sidebar: `checking` until the first answer, the card while the move needs it, the app once it is `open`. */
export type MigrationView =
  | { readonly phase: "checking" }
  | { readonly phase: "open" }
  | {
      readonly phase: "card"
      readonly card: MigrationCard
      readonly error?: MigrationError
      /** A `start` or `resume` call is under way. */
      readonly busy?: boolean
    }

/** What the card asks the host to do. */
export type MigrationAction =
  | { readonly kind: "sessions"; readonly value: MigrationSessionPick }
  | { readonly kind: "backup"; readonly value: boolean }
  | { readonly kind: "back" }
  | { readonly kind: "start" }
  | { readonly kind: "notReady" }
  /** `backup` is the user's choice after a failed backup check; without one the server checks again. */
  | { readonly kind: "resume"; readonly backup?: KiloMigrationRpc.BackupChoice }
  | { readonly kind: "continue" }

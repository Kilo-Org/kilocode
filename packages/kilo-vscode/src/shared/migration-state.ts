// Where the move to Kilo v2 stands, as the host tells the webviews (src/migration-watch.ts follows it).
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"

/** `checking` until the first answer, `gated` while the server serves only the move, `open` once it serves all. */
export type MigrationPhase = "checking" | "gated" | "open"
export type MigrationSnapshot = { readonly phase: MigrationPhase; readonly status?: KiloMigrationRpc.Status }

// The sidebar while the machine still has to move to Kilo v2. The server serves only the move then, so the app (its
// data layer, session list, work style picker and banners) mounts only once the host says the server serves
// everything. Until then the sidebar shows where the move stands.
import { createSignal, Match, onCleanup, onMount, Show, Switch, type ParentComponent } from "solid-js"
import type { KiloMigrationRpc } from "@opencode/schema/kilocode/migration"
import type { MigrationSnapshot } from "../../../src/shared/migration-state"
import { useLanguage } from "../context/language"
import { useVSCode } from "../context/vscode"
import "../styles/migration.css"

const RUNNING = new Set<KiloMigrationRpc.State>(["backing_up", "restarting", "converting", "cleaning"])

/**
 * Mounts `children` once the server serves everything. Until the first answer the sidebar waits: an app mounted on a
 * server that turns out to serve only the move makes calls it refuses and keeps their failures after the move.
 */
export const MigrationGate: ParentComponent = (props) => {
  const vscode = useVSCode()
  const seen = (window as unknown as { KILO_MIGRATION_OPEN?: boolean }).KILO_MIGRATION_OPEN !== false
  const [snapshot, setSnapshot] = createSignal<MigrationSnapshot>({ phase: "checking" })
  const stop = vscode.onMessage((message) => {
    if (message.type === "migrationState") setSnapshot(message.snapshot)
  })
  onCleanup(stop)
  onMount(() => vscode.postMessage({ type: "requestMigrationState" }))
  const open = () => snapshot().phase === "open" || (snapshot().phase === "checking" && seen)
  return (
    <Show when={open()} fallback={<Pending snapshot={snapshot()} />}>
      {props.children}
    </Show>
  )
}

function Pending(props: { snapshot: MigrationSnapshot }) {
  const language = useLanguage()
  const state = () => props.snapshot.status?.state
  return (
    <section class="kilo-migration" aria-live="polite">
      <h2 class="kilo-migration-title">{language.t("tui.migration.title")}</h2>
      <Switch fallback={<p>{language.t("tui.migration.checking")}</p>}>
        <Match when={state() === "pending"}>
          <p>{language.t("tui.migration.intro")}</p>
          <p>{language.t("cli.migrate.notReady", { command: "kilo migrate" })}</p>
        </Match>
        <Match when={state() && RUNNING.has(state()!)}>
          <p>{language.t("tui.migration.running")}</p>
        </Match>
        <Match when={state() === "failed"}>
          <p class="kilo-migration-error">
            {language.t("migration.failed", {
              step: props.snapshot.status?.error?.during ?? "failed",
              message: props.snapshot.status?.error?.message ?? "",
            })}
          </p>
        </Match>
      </Switch>
      <Show when={props.snapshot.phase === "gated"}>
        <p class="kilo-migration-warning">{language.t("migration.warning.clients")}</p>
      </Show>
    </section>
  )
}

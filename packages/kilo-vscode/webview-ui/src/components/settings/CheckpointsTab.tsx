import { Component, Show, createSignal, onCleanup, onMount } from "solid-js"
import { KiloRetentionRpc } from "@opencode/schema/kilocode/retention"
import { Button } from "@kilocode/kilo-ui/button"
import { Dialog } from "@kilocode/kilo-ui/dialog"
import { useDialog } from "@kilocode/kilo-ui/context/dialog"
import { TextField } from "@kilocode/kilo-ui/text-field"
import Switch from "./Switch"
import { Card } from "@kilocode/kilo-ui/card"
import { useLanguage } from "../../context/language"
import { useSettingsConfig } from "../../v2/settings-config"
import { useV2 } from "../../v2/client"
import SettingsRow from "./SettingsRow"

const CheckpointsTab: Component = () => {
  const config = useSettingsConfig()
  const language = useLanguage()

  const write = (path: string[], value: unknown) => config.set(path, value, config.source(path) ?? "global")

  return (
    <div>
      <Card>
        <SettingsRow
          title={language.t("settings.checkpoints.enable.title")}
          description={language.t("settings.checkpoints.enable.description")}
          last
        >
          <Switch
            checked={config.value(["snapshots"]) !== false}
            onChange={(checked) => write(["snapshots"], checked)}
            hideLabel
          >
            {language.t("settings.checkpoints.enable.title")}
          </Switch>
        </SettingsRow>
      </Card>
      <div style={{ height: "12px" }} />
      <RetentionSettings />
    </div>
  )
}

export default CheckpointsTab

const ACTIVE_POLL_MS = 1000
const IDLE_POLL_MS = 5000
const MAX_POLL_MS = 30_000
const MAX_RETENTION_DAYS = 3650

function RetentionSettings() {
  const config = useSettingsConfig()
  const { t } = useLanguage()
  const dialog = useDialog()
  const v2 = useV2()
  const rpc = v2.api.rpc(KiloRetentionRpc.Definition)
  const location = { directory: v2.directory }
  const [status, setStatus] = createSignal<KiloRetentionRpc.Status>()
  const [unavailable, setUnavailable] = createSignal(false)
  const [running, setRunning] = createSignal(false)
  const [failed, setFailed] = createSignal(false)
  const [draft, setDraft] = createSignal<string>()
  const [invalid, setInvalid] = createSignal(false)
  const progress = () => status()?.progress
  const enabled = () => (config.optimistic(["retention", "enabled"])?.value ?? status()?.policy.enabled) === true
  const days = () => Number(config.optimistic(["retention", "maxAgeDays"])?.value ?? status()?.policy.maxAgeDays ?? 30)
  // Don't delete against the old age while a config change is still reaching the server.
  const ready = () => enabled() && status()?.policy.enabled && status()?.policy.maxAgeDays === days()
  // A status read that started before a run or stop settled must not resurrect older progress or errors.
  let generation = 0
  // When the last run or stop was requested; a pass that finished since then resolves its failure message.
  let attempt = 0
  const refresh = async (signal?: AbortSignal) => {
    const started = generation
    const timeout = AbortSignal.timeout(10_000)
    const next = await rpc
      .status({}, { location, signal: signal ? AbortSignal.any([signal, timeout]) : timeout })
      .catch(() => undefined)
    if (started !== generation) return "stale"
    if (!next) return "failed"
    setStatus(next)
    if (failed() && !next.progress && next.last && next.last.at + next.last.durationMs >= attempt) setFailed(false)
    return "applied"
  }

  // Only poll while the tab is mounted: every second during a pass, slower when idle, backing off while unavailable.
  // A cold Location can connect before its RPC is registered.
  onMount(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    let backoff = IDLE_POLL_MS
    const poll = async () => {
      const visible = document.visibilityState !== "hidden"
      if (visible || progress() || running()) {
        const result = await refresh(controller.signal)
        if (result !== "stale") {
          setUnavailable(result === "failed")
          backoff = result === "applied" ? IDLE_POLL_MS : Math.min(backoff * 2, MAX_POLL_MS)
        }
      }
      if (controller.signal.aborted) return
      timer = setTimeout(poll, progress() || running() ? ACTIVE_POLL_MS : unavailable() ? backoff : IDLE_POLL_MS)
    }
    void poll()
    onCleanup(() => {
      controller.abort()
      clearTimeout(timer)
    })
  })

  const commitDays = () => {
    const text = draft()
    if (text === undefined) return
    const value = Number(text)
    if (!/^\d+$/.test(text) || value < 1 || value > MAX_RETENTION_DAYS) {
      setInvalid(true)
      return
    }
    setDraft(undefined)
    setInvalid(false)
    if (value !== days()) void config.set(["retention", "maxAgeDays"], value, "global")
  }

  const run = async () => {
    dialog.close()
    if (running()) return
    attempt = Date.now()
    setFailed(false)
    setRunning(true)
    try {
      const next = await rpc.run({ force: true }, { location })
      generation++
      setStatus(next)
    } catch {
      generation++
      setFailed(true)
      // The pass may have finished on the server; show its recorded result.
      await refresh()
    } finally {
      setRunning(false)
    }
  }
  const stop = () => {
    attempt = Date.now()
    void rpc
      .cancel({}, { location })
      .then(() => {
        generation++
        return refresh()
      })
      .catch(() => setFailed(true))
  }
  const confirm = () =>
    dialog.show(() => (
      <Dialog title={t("settings.autoCleanup.runNow")} fit>
        <div class="dialog-confirm-body">
          <span>{t("settings.autoCleanup.runNow.confirm")}</span>
          <div class="dialog-confirm-actions">
            <Button variant="ghost" onClick={() => dialog.close()}>
              {t("common.cancel")}
            </Button>
            <Button variant="primary" onClick={run}>
              {t("settings.autoCleanup.runNow")}
            </Button>
          </div>
        </div>
      </Dialog>
    ))
  const announcement = () => {
    if (failed()) return t("settings.autoCleanup.error.run")
    if (unavailable()) return t("settings.autoCleanup.error.status")
    if (progress()?.phase === "cancelling") return t("settings.autoCleanup.progress.cancelling")
    if (running() && !progress()) return t("settings.autoCleanup.starting")
    return ""
  }
  const counts = () => {
    const current = progress()
    if (!current || current.phase === "cancelling") return undefined
    return t(`settings.autoCleanup.progress.${current.phase}`, {
      processed: String(current.processed),
      total: String(current.total),
      deleted: String(current.deleted),
      failed: String(current.failed),
    })
  }
  const lastResult = () => {
    const last = status()?.last
    if (!last) return t("settings.autoCleanup.lastRun.never")
    const text = t("settings.autoCleanup.result", {
      date: new Date(last.at).toLocaleString(),
      deleted: String(last.deleted),
      scanned: String(last.scanned),
      active: String(last.skippedActive),
      failed: String(last.failed),
      seconds: String(Math.max(0.1, Math.round(last.durationMs / 100) / 10)),
    })
    return last.cancelled ? `${text} (${t("settings.autoCleanup.lastRun.cancelled")})` : text
  }

  return (
    <Card>
      <SettingsRow
        title={t("settings.autoCleanup.enable.title")}
        description={t("settings.autoCleanup.enable.description")}
      >
        <Switch
          checked={enabled()}
          disabled={!status()}
          onChange={(value) => void config.set(["retention", "enabled"], value, "global")}
          hideLabel
        >
          {t("settings.autoCleanup.enable.title")}
        </Switch>
      </SettingsRow>
      <SettingsRow
        title={t("settings.autoCleanup.defaultRetention.title")}
        description={t("settings.autoCleanup.defaultRetention.description")}
      >
        <TextField
          type="number"
          min="1"
          max={String(MAX_RETENTION_DAYS)}
          step="1"
          value={draft() ?? String(days())}
          onChange={(value: string) => {
            setDraft(value)
            setInvalid(false)
          }}
          disabled={!status()}
          onBlur={commitDays}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Enter") commitDays()
          }}
          validationState={invalid() ? "invalid" : undefined}
          error={
            invalid()
              ? t("settings.autoCleanup.defaultRetention.invalid", { max: String(MAX_RETENTION_DAYS) })
              : undefined
          }
          hideLabel
          label={t("settings.autoCleanup.defaultRetention.title")}
        />
      </SettingsRow>
      <SettingsRow title={t("settings.autoCleanup.lastRun.title")} description={lastResult()} last>
        <Button variant="secondary" disabled={!ready() || unavailable() || running() || !!progress()} onClick={confirm}>
          {t("settings.autoCleanup.runNow")}
        </Button>
        <Show when={progress()}>
          <Button variant="ghost" disabled={progress()?.phase === "cancelling"} onClick={stop}>
            {t("settings.autoCleanup.stop")}
          </Button>
        </Show>
      </SettingsRow>
      {/* Announce errors and phase changes only; the counts below update every second. */}
      <div role="status" aria-live="polite">
        {announcement()}
      </div>
      <Show when={counts()}>{(text) => <div>{text()}</div>}</Show>
    </Card>
  )
}

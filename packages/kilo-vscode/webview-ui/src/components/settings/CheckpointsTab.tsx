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
  const progress = () => status()?.progress
  const enabled = () => (config.optimistic(["retention", "enabled"])?.value ?? status()?.policy.enabled) === true
  const days = () => Number(config.optimistic(["retention", "maxAgeDays"])?.value ?? status()?.policy.maxAgeDays ?? 30)
  // Don't delete against the old age while a config change is still reaching the server.
  const ready = () => enabled() && status()?.policy.enabled && status()?.policy.maxAgeDays === days()

  // Only poll while the tab is mounted. A cold Location can connect before its RPC is registered.
  onMount(() => {
    const controller = new AbortController()
    let timer: ReturnType<typeof setTimeout>
    const poll = async () => {
      try {
        setStatus(
          await rpc.status({}, { location, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10_000)]) }),
        )
        setUnavailable(false)
      } catch {
        setUnavailable(true)
      }
      if (!controller.signal.aborted) timer = setTimeout(poll, 1000)
    }
    void poll()
    onCleanup(() => {
      controller.abort()
      clearTimeout(timer)
    })
  })

  const commitDays = () => {
    const text = draft()
    setDraft(undefined)
    if (!text || !/^\d+$/.test(text)) return
    const value = Number(text)
    if (Number.isSafeInteger(value) && value >= 1 && value !== days())
      void config.set(["retention", "maxAgeDays"], value, "global")
  }

  const run = async () => {
    dialog.close()
    setFailed(false)
    setRunning(true)
    try {
      setStatus(await rpc.run({ force: true }, { location }))
    } catch {
      setFailed(true)
    } finally {
      setRunning(false)
    }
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
          step="1"
          value={draft() ?? String(days())}
          onChange={setDraft}
          disabled={!status()}
          onBlur={commitDays}
          onKeyDown={(event: KeyboardEvent) => {
            if (event.key === "Enter") commitDays()
          }}
          hideLabel
          label={t("settings.autoCleanup.defaultRetention.title")}
        />
      </SettingsRow>
      <SettingsRow title={t("settings.autoCleanup.lastRun.title")} description={lastResult()} last>
        <Button variant="secondary" disabled={!ready() || unavailable() || running() || !!progress()} onClick={confirm}>
          {t("settings.autoCleanup.runNow")}
        </Button>
        <Show when={progress()}>
          <Button
            variant="ghost"
            disabled={progress()?.phase === "cancelling"}
            onClick={() => void rpc.cancel({}, { location }).catch(() => setFailed(true))}
          >
            {t("settings.autoCleanup.stop")}
          </Button>
        </Show>
      </SettingsRow>
      <div role="status" aria-live="polite">
        <Show when={unavailable()}>{t("settings.autoCleanup.error.status")}</Show>
        <Show when={failed()}>{t("settings.autoCleanup.error.run")}</Show>
        <Show when={progress()} fallback={running() && t("settings.autoCleanup.starting")}>
          {(current) =>
            t(`settings.autoCleanup.progress.${current().phase}`, {
              processed: String(current().processed),
              total: String(current().total),
              deleted: String(current().deleted),
              failed: String(current().failed),
            })
          }
        </Show>
      </div>
    </Card>
  )
}

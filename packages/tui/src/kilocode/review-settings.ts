import { dict } from "@kilocode/kilo-i18n/en"
import type { Plugin } from "@opencode/plugin/tui"
import type { DialogSelectOption } from "@opencode/plugin/tui/context"
import { KiloReviewRpc } from "@opencode/schema/kilocode/review"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"

const PARALLELISM_PRESETS = [1, 2, 4, 8, 12, 16, 24, 32] as const

type ReviewCopyKey = keyof typeof dict

function copy(key: ReviewCopyKey, params: Record<string, string | number> = {}): string {
  return Object.entries(params).reduce<string>(
    (text, [name, value]) => text.replaceAll(`{{${name}}}`, () => String(value)),
    dict[key],
  )
}

export type ReviewSettingsRpc = {
  getSettings: (input: KiloReviewRpc.GetSettingsInput) => Promise<KiloReviewRpc.ReviewSettings>
  setSettings: (input: KiloReviewRpc.SetSettingsInput) => Promise<KiloReviewRpc.ReviewSettings>
}

function formatModelLabel(ref: Model.Ref | null, fallback: string): string {
  return ref ? `${ref.providerID}/${ref.id}` : fallback
}

function formatParallelismLabel(value: number | null, fallback: string): string {
  return value === null ? fallback : copy("review.graph.settings.parallelismValue", { count: value })
}

export async function openReviewSettingsPicker(context: Plugin.Context, rpc: ReviewSettingsRpc) {
  const settings = await rpc.getSettings({}).catch(() => undefined)
  if (!settings) {
    context.ui.toast.show({ message: copy("review.graph.settings.loadFailed"), variant: "error" })
    return
  }

  const target = await context.ui.dialog.select<"review" | "autoreview" | "parallelism" | "toggle">({
    title: copy("review.graph.settings.title"),
    options: [
      {
        value: "autoreview",
        title: copy("settings.review.autoModel.title"),
        description: formatModelLabel(settings.autoReviewModel, copy("settings.review.autoModel.default")),
      },
      {
        value: "review",
        title: copy("settings.review.model.title"),
        description: formatModelLabel(settings.reviewModel, copy("settings.review.model.default")),
      },
      {
        value: "parallelism",
        title: copy("settings.review.parallelism.title"),
        description: formatParallelismLabel(settings.reviewParallelism, copy("settings.review.parallelism.default")),
      },
      {
        value: "toggle",
        title: settings.autoReviewEnabled
          ? copy("review.graph.settings.disableAuto")
          : copy("review.graph.settings.enableAuto"),
        description: settings.autoReviewEnabled
          ? copy("review.graph.settings.enabled")
          : copy("review.graph.settings.disabled"),
      },
    ],
  })
  if (!target) return

  if (target === "toggle") {
    const updated = await rpc.setSettings({ autoReviewEnabled: !settings.autoReviewEnabled }).catch(() => undefined)
    if (!updated) {
      context.ui.toast.show({ message: copy("review.graph.settings.saveFailed"), variant: "error" })
      return
    }
    context.ui.toast.show({
      message: updated.autoReviewEnabled
        ? copy("review.graph.settings.autoEnabled")
        : copy("review.graph.settings.autoDisabled"),
      variant: "info",
    })
    return
  }

  if (target === "parallelism") {
    await pickParallelism(context, rpc, settings)
    return
  }

  await pickModel(context, rpc, settings, target)
}

export async function openReviewParallelismPicker(context: Plugin.Context, rpc: ReviewSettingsRpc) {
  const settings = await rpc.getSettings({}).catch(() => undefined)
  if (!settings) {
    context.ui.toast.show({ message: copy("review.graph.settings.loadFailed"), variant: "error" })
    return
  }
  await pickParallelism(context, rpc, settings)
}

async function pickModel(
  context: Plugin.Context,
  rpc: ReviewSettingsRpc,
  settings: KiloReviewRpc.ReviewSettings,
  target: "review" | "autoreview",
) {
  const fallback =
    target === "autoreview" ? copy("settings.review.autoModel.default") : copy("settings.review.model.default")
  const available = (context.data.location.model.list() ?? []).filter((m) => m.enabled)
  const options: DialogSelectOption<string>[] = [
    {
      value: "__default__",
      title: copy("review.graph.settings.defaultOption", { fallback }),
      category: copy("review.graph.settings.defaultCategory"),
    },
    ...available.map((m) => ({
      value: `${m.providerID}\u0000${m.id}`,
      title: m.name || m.id,
      description: `${m.providerID}/${m.id}`,
      category: m.providerID,
    })),
  ]
  const currentRef = target === "autoreview" ? settings.autoReviewModel : settings.reviewModel
  const chosen = await context.ui.dialog.select<string>({
    title:
      target === "autoreview"
        ? copy("review.graph.settings.selectAuto")
        : copy("review.graph.settings.selectReview"),
    options,
    current: currentRef ? `${currentRef.providerID}\u0000${currentRef.id}` : "__default__",
  })
  if (!chosen) return

  const nextRef =
    chosen === "__default__"
      ? null
      : (() => {
          const [providerID, id] = chosen.split("\u0000")
          return Model.Ref.make({ providerID: Provider.ID.make(providerID!), id: Model.ID.make(id!) })
        })()

  const patch = target === "autoreview" ? { autoReviewModel: nextRef } : { reviewModel: nextRef }
  const updated = await rpc.setSettings(patch).catch(() => undefined)
  if (!updated) {
    context.ui.toast.show({ message: copy("settings.review.saveFailed"), variant: "error" })
    return
  }
  const label = formatModelLabel(nextRef, fallback)
  context.ui.toast.show({
    message: copy(
      target === "autoreview" ? "review.graph.settings.autoModelSet" : "review.graph.settings.reviewModelSet",
      { label },
    ),
    variant: "info",
  })
}

async function pickParallelism(
  context: Plugin.Context,
  rpc: ReviewSettingsRpc,
  settings: KiloReviewRpc.ReviewSettings,
) {
  const fallback = copy("settings.review.parallelism.default")
  const options: DialogSelectOption<string>[] = [
    {
      value: "__default__",
      title: copy("review.graph.settings.defaultOption", { fallback }),
      category: copy("review.graph.settings.defaultCategory"),
    },
    ...PARALLELISM_PRESETS.map((count) => ({
      value: String(count),
      title: copy("review.graph.settings.parallelismValue", { count }),
    })),
    {
      value: "__custom__",
      title: copy("review.graph.settings.parallelismCustom"),
      description: copy("review.graph.settings.parallelismCustomDesc"),
    },
  ]
  const current =
    settings.reviewParallelism === null
      ? "__default__"
      : PARALLELISM_PRESETS.includes(settings.reviewParallelism as (typeof PARALLELISM_PRESETS)[number])
        ? String(settings.reviewParallelism)
        : "__custom__"

  const chosen = await context.ui.dialog.select<string>({
    title: copy("review.graph.settings.selectParallelism"),
    options,
    current,
  })
  if (!chosen) return

  const next = await resolveChosenParallelism(context, chosen, settings.reviewParallelism)
  if (next === undefined) return

  const updated = await rpc.setSettings({ reviewParallelism: next }).catch(() => undefined)
  if (!updated) {
    context.ui.toast.show({ message: copy("review.graph.settings.saveFailed"), variant: "error" })
    return
  }
  const label = formatParallelismLabel(next, fallback)
  context.ui.toast.show({
    message: copy("review.graph.settings.parallelismSet", { label }),
    variant: "info",
  })
}

async function resolveChosenParallelism(
  context: Plugin.Context,
  chosen: string,
  current: number | null,
): Promise<number | null | undefined> {
  if (chosen === "__default__") return null
  if (chosen !== "__custom__") return Number(chosen)
  const raw = await context.ui.dialog.prompt({
    title: copy("review.graph.settings.parallelismPrompt"),
    placeholder: current !== null ? String(current) : String(KiloReviewRpc.DEFAULT_PARALLELISM),
    value: current !== null ? String(current) : "",
  })
  if (raw === null || raw === undefined) return undefined
  const trimmed = raw.trim()
  if (!trimmed) return null
  if (!/^\d+$/.test(trimmed)) {
    context.ui.toast.show({ message: copy("settings.review.parallelism.invalid"), variant: "error" })
    return undefined
  }
  const parsed = Number(trimmed)
  if (!Number.isInteger(parsed) || parsed < KiloReviewRpc.MIN_PARALLELISM || parsed > KiloReviewRpc.MAX_PARALLELISM) {
    context.ui.toast.show({ message: copy("settings.review.parallelism.invalid"), variant: "error" })
    return undefined
  }
  return parsed
}

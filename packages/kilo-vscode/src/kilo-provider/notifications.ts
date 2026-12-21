import * as vscode from "vscode"
import type { KiloClient } from "@kilocode/sdk/v2/client"
import { retry } from "../services/cli-backend/retry"

const KEY = "kilo.dismissedNotificationIds"

interface NotificationAction {
  actionText: string
  actionURL: string
}

interface NotificationItem {
  id: string
  title: string
  message: string
  action?: NotificationAction
  showIn?: string[]
  suggestModelId?: string
}

export interface NotificationsMessage {
  type: "notificationsLoaded"
  notifications: NotificationItem[]
  dismissedIds: string[]
}

export interface NotificationsContext {
  context: vscode.ExtensionContext | undefined
  client: KiloClient | null
  cached: () => NotificationsMessage | null
  set: (message: NotificationsMessage) => void
  post: (message: NotificationsMessage) => void
  notify: (id: string) => void
}

function unavailable(error: unknown): boolean {
  const cause = error instanceof Error ? error.cause : error
  if (!cause || typeof cause !== "object") return false
  const status = "status" in cause ? cause.status : undefined
  const body = "body" in cause ? cause.body : cause
  const code = body && typeof body === "object" && "error" in body ? body.error : undefined
  return code === "not_available_in_this_mode" || status === 403
}

export async function fetchAndSendNotifications(ctx: NotificationsContext): Promise<void> {
  if (!ctx.client) {
    const cached = ctx.cached()
    if (cached) {
      const persisted = ctx.context?.globalState.get<string[]>(KEY, []) ?? []
      const dismissedIds =
        persisted.length > 0 ? Array.from(new Set([...cached.dismissedIds, ...persisted])) : cached.dismissedIds
      const message = { ...cached, dismissedIds }
      if (message !== cached) ctx.set(message)
      ctx.post(message)
    }
    return
  }

  try {
    const { data: all } = await retry(() => ctx.client!.kilo.notifications(undefined, { throwOnError: true }))
    const notifications = all.filter((n) => !n.showIn || n.showIn.includes("extension"))
    const existing = ctx.context?.globalState.get<string[]>(KEY, []) ?? []
    const active = new Set(notifications.map((n) => n.id))
    const dismissedIds = notifications.length > 0 ? existing.filter((id) => active.has(id)) : existing
    if (dismissedIds.length !== existing.length) await ctx.context?.globalState.update(KEY, dismissedIds)
    const message = { type: "notificationsLoaded" as const, notifications, dismissedIds }
    ctx.set(message)
    ctx.post(message)
  } catch (error) {
    if (unavailable(error)) {
      const payload: NotificationsMessage = {
        type: "notificationsLoaded",
        notifications: [],
        dismissedIds: ctx.context?.globalState.get<string[]>(KEY, []) ?? [],
      }
      ctx.set(payload)
      ctx.post(payload)
      return
    }
    console.error("[Kilo New] KiloProvider: Failed to fetch notifications:", error)
  }
}

export async function dismissNotification(ctx: NotificationsContext, id: string): Promise<void> {
  if (!ctx.context) return
  const existing = ctx.context.globalState.get<string[]>(KEY, [])
  if (!existing.includes(id)) await ctx.context.globalState.update(KEY, [...existing, id])

  const cached = ctx.cached()
  if (cached && !cached.dismissedIds.includes(id)) {
    ctx.set({
      ...cached,
      dismissedIds: [...cached.dismissedIds, id],
    })
  }

  await fetchAndSendNotifications(ctx)
  ctx.notify(id)
}

export async function resetReadNotifications(ctx: NotificationsContext): Promise<void> {
  await ctx.context?.globalState.update(KEY, undefined)
  await fetchAndSendNotifications(ctx)
  vscode.window.showInformationMessage("Read notifications have been reset.")
}

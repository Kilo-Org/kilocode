import { showsDollars } from "@opencode-ai/core/kilocode/session-visibility"
import { batch, createEffect, createMemo, createSignal, onCleanup, untrack, type Accessor } from "solid-js"
import type {
  CloudSessionDataLoadedMessage,
  ExtensionMessage,
  Message,
  SessionDollarsLoadedMessage,
  SessionDollarTarget,
  SessionInfo,
  ToolPart,
  WebviewMessage,
} from "../types/messages"
import {
  buildCostBreakdown,
  buildFamilyCosts,
  buildFamilyLabelsFromTools,
  buildFamilyParentsFromTools,
  childID,
} from "./session-utils"

const LEASE = 30_000

type Grant = { scope: string; route?: string; expiresAt: number }

export function createSessionDollars(input: {
  session: Accessor<string | undefined>
  cloud: Accessor<string | null>
  connected: Accessor<boolean>
  project: Accessor<string | undefined>
  directory: Accessor<string>
  active: Accessor<boolean>
  refreshUsage: () => void
  post: (message: WebviewMessage) => void
  listen: (handle: (message: ExtensionMessage) => void) => () => void
}) {
  const [revision, revise] = createSignal(0)
  const [local, updateLocal] = createSignal(0)
  const [reload, reloadPreview] = createSignal(0)
  const [blocked, block] = createSignal(false)
  const [identity, identify] = createSignal<string>()
  const [grant, setGrant] = createSignal<Grant & { key: object }>()
  const [preview, setPreview] = createSignal<{ target: SessionDollarTarget; scope: string }>()
  let request: { key: object; id: string; renew: (delay: number) => void } | undefined
  let cloud: { target: SessionDollarTarget; id: string } | undefined
  // A new object scopes decisions to this activation, even when switching away and back to the same id.
  const target = createMemo((): SessionDollarTarget | undefined => {
    if (!input.connected()) return
    input.project()
    input.directory()
    identity()
    revision()
    const id = input.session()
    if (!id) return
    if (!id.startsWith("cloud:")) return { source: "local", sessionID: id }
    const raw = input.cloud()
    reload()
    if (raw && `cloud:${raw}` === id) return { source: "cloud", sessionID: raw }
  })
  const key = createMemo(() => {
    const view = target()
    if (!view || blocked()) return
    if (view.source === "local") local()
    input.active()
    return { view }
  })

  function load(message: SessionDollarsLoadedMessage) {
    const selected = key()
    const pending = request
    if (!selected || !pending || pending.key !== selected || pending.id !== message.requestID) return
    if (message.source !== selected.view.source || message.sessionID !== selected.view.sessionID) return
    const value = message.data
    const now = Date.now()
    request = undefined
    if (!message.scope) return
    if (value?.status !== "visible" || !showsDollars(value, now) || !Number.isFinite(value.expiresAt ?? now)) {
      pending.renew(LEASE)
      return
    }
    const expiresAt = Math.min(now + LEASE, value.expiresAt ?? Infinity)
    const route = selected.view.source === "local" ? message.route : undefined
    setGrant({ key: selected, scope: message.scope, route, expiresAt })
    pending.renew(expiresAt - now)
  }

  onCleanup(
    input.listen((message) => {
      if (message.type === "profileData") {
        identify(message.data ? JSON.stringify([message.data.profile.email, message.data.currentOrgId]) : "")
        return
      }
      if (message.type === "profileStatus" && message.status === "expired") {
        revise((n) => n + 1)
        return
      }
      if (message.type === "sessionDollarsInvalidated") {
        batch(() => {
          if (message.local) return updateLocal((n) => n + 1)
          block(message.blocked === true)
          revise((n) => n + 1)
        })
        return
      }
      if (message.type === "sessionDollarsLoaded") load(message)
    }),
  )

  createEffect(() => {
    const view = target()
    if (view?.source !== "cloud" || blocked()) return
    const id = crypto.randomUUID()
    cloud = { target: view, id }
    input.post({ type: "requestCloudSessionData", sessionId: view.sessionID, requestID: id })
    onCleanup(() => (cloud = undefined))
  })

  createEffect(() => {
    const selected = key()
    if (!selected) return
    let timer: ReturnType<typeof setTimeout>
    let live = true
    const renew = (delay: number) => {
      if (!live) return
      clearTimeout(timer)
      timer = setTimeout(fetch, delay)
    }
    const fetch = () => {
      if (!live) return
      setGrant(undefined)
      const id = crypto.randomUUID()
      request = { key: selected, id, renew }
      input.post({ type: "requestSessionDollars", ...selected.view, requestID: id })
    }
    onCleanup(() => {
      live = false
      clearTimeout(timer)
      request = undefined
      setGrant(undefined)
    })
    if (selected.view.source === "local") untrack(input.refreshUsage)
    fetch()
  })

  function previewCurrent(id: string, requestID: string) {
    return !blocked() && cloud?.id === requestID && cloud.target === target() && cloud.target.sessionID === id
  }

  function acceptPreview(message: CloudSessionDataLoadedMessage) {
    if (!cloud || !previewCurrent(message.cloudSessionId, message.requestID)) return false
    const accepted = cloud
    cloud = undefined
    setPreview({ target: accepted.target, scope: message.scope })
    return true
  }

  function current(): Grant | undefined {
    const selected = key()
    const value = grant()
    if (!selected || !value || value.key !== selected || Date.now() >= value.expiresAt) return
    if (selected.view.source === "local") return value.route ? value : undefined
    const loaded = preview()
    if (loaded?.target === selected.view && loaded.scope === value.scope) return value
  }

  return { current, previewCurrent, acceptPreview, reloadPreview: () => reloadPreview((n) => n + 1) }
}

export function dollarBreakdown(input: {
  grant: Accessor<Grant | undefined>
  session: Accessor<string | undefined>
  family: (id: string) => Set<string>
  members: Accessor<string[] | undefined>
  messages: (id: string) => Message[]
  tools: (id: string, messages: Message[]) => ToolPart[]
  sessions: Record<string, SessionInfo>
  label: () => string
}) {
  return createMemo(() => {
    const grant = input.grant()
    const id = input.session()
    if (!grant || !id) return []
    // A raw Cloud transcript isn't authority for any local child it references.
    const family = new Set([id])
    const members = grant.route ? input.members() : undefined
    if (members) {
      const allowed = new Set(members)
      for (const child of input.family(id)) if (allowed.has(child)) family.add(child)
    }
    const messages: Record<string, Message[]> = {}
    for (const sid of family) messages[sid] = input.messages(sid)
    const tools = (sid: string) => input.tools(sid, messages[sid] ?? [])
    const parents = buildFamilyParentsFromTools(family, tools)
    const labels = buildFamilyLabelsFromTools(family, tools)
    for (const sid of family) messages[sid] = messages[sid].filter((item) => item.costRoute === grant.route)
    const costs = buildFamilyCosts(family, messages, input.sessions, parents)
    if (!costs.size) return []
    return buildCostBreakdown(id, costs, labels, input.label())
  })
}

export function visibleFamily(root: string, tools: Parameters<typeof buildFamilyParentsFromTools>[1]) {
  const family = new Set([root])
  for (const id of family) {
    for (const part of tools(id)) {
      const child = childID(part)
      if (child) family.add(child)
    }
  }
  return family
}

import { describe, expect, it, spyOn } from "bun:test"
import { readFileSync } from "node:fs"
import { join } from "node:path"
import * as vscode from "vscode"
import { registerToggleAutoApprove, type AutoApproveController } from "../../src/commands/toggle-auto-approve"
import { createAutoApproveBridge } from "../../src/kilo-provider/auto-approve"
import type { Event, KiloClient, PermissionManagedState } from "@kilocode/sdk/v2/client"
import { withAccountTransition } from "../../src/kilo-provider/account-generation"
import type { KiloConnectionService } from "../../src/services/cli-backend/connection-service"

const ROOT = join(import.meta.dir, "..", "..")
const PACKAGE = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8")) as {
  contributes: { configuration: { properties: Record<string, { type: string; default?: unknown; scope?: string }> } }
}

type ConfigEvent = { affectsConfiguration(key: string): boolean }
type Approval = {
  provenance: "organization_policy" | "organization_manual" | "local"
  capabilities: { always: boolean; automatic: boolean }
  revalidation?: { revision: number }
}
type Permission = {
  id: string
  managed?: { revision: number }
  approval?: Approval
  metadata?: Record<string, unknown>
}

function defer<T>() {
  const state = {} as { resolve: (value: T) => void; reject: (err: unknown) => void }
  const promise = new Promise<T>((resolve, reject) => {
    state.resolve = resolve
    state.reject = reject
  })
  return { promise, resolve: state.resolve, reject: state.reject }
}

type Layers = { globalValue?: boolean; workspaceValue?: boolean; workspaceFolderValue?: boolean }
type Configure = Layers & { fail?: boolean; hold?: (value: unknown) => Promise<void> | undefined }

/** Runs a case with `console.error` muted, for the writes a case rejects on purpose. */
async function quiet<T>(run: () => Promise<T>): Promise<T> {
  const log = spyOn(console, "error").mockImplementation(() => {})
  try {
    return await run()
  } finally {
    log.mockRestore()
  }
}

function config(options: Configure = {}) {
  const { fail = false, hold, ...layers } = options
  const handlers: Array<(event: ConfigEvent) => void> = []
  const updates: Array<{ key: string; value: unknown; target: unknown }> = []
  const messages: string[] = []
  const errors: string[] = []
  const commands = new Map<string, (...args: unknown[]) => unknown>()
  const state: Layers = { ...layers }
  const api = vscode as unknown as {
    workspace: {
      getConfiguration: (section?: string) => {
        get: (key: string, fallback?: unknown) => unknown
        inspect: (key: string) => Record<string, unknown> | undefined
        update: (key: string, value: unknown, target: unknown) => Promise<void>
      }
      onDidChangeConfiguration: (listener: (event: ConfigEvent) => void) => { dispose(): void }
    }
    window: {
      showInformationMessage: (message: string) => Promise<undefined>
      showErrorMessage: (message: string) => Promise<undefined>
    }
    commands: { registerCommand: (command: string, callback: (...args: unknown[]) => unknown) => { dispose(): void } }
  }

  const slot = (target: unknown) => {
    if (target === vscode.ConfigurationTarget.Workspace) return "workspaceValue"
    if (target === vscode.ConfigurationTarget.WorkspaceFolder) return "workspaceFolderValue"
    return "globalValue"
  }

  api.workspace.getConfiguration = () => ({
    get: (_key, fallback) => state.workspaceFolderValue ?? state.workspaceValue ?? state.globalValue ?? fallback,
    inspect: () => {
      const info: Record<string, unknown> = {}
      if (state.globalValue !== undefined) info.globalValue = state.globalValue
      if (state.workspaceValue !== undefined) info.workspaceValue = state.workspaceValue
      if (state.workspaceFolderValue !== undefined) info.workspaceFolderValue = state.workspaceFolderValue
      return info
    },
    update: async (key, value, target) => {
      updates.push({ key, value, target })
      const waiting = hold?.(value)
      if (waiting) await waiting
      if (fail) throw new Error("settings write rejected")
      state[slot(target)] = Boolean(value)
    },
  })
  api.workspace.onDidChangeConfiguration = (listener) => {
    handlers.push(listener)
    return {
      dispose() {
        const index = handlers.indexOf(listener)
        if (index >= 0) handlers.splice(index, 1)
      },
    }
  }
  api.window.showInformationMessage = async (message) => {
    messages.push(message)
    return undefined
  }
  api.window.showErrorMessage = async (message) => {
    errors.push(message)
    return undefined
  }
  api.commands.registerCommand = (command, callback) => {
    commands.set(command, callback)
    return { dispose: () => undefined }
  }

  return {
    layers: state,
    updates,
    messages,
    errors,
    commands,
    emit(key = "kilo-code.new.autoApprove.enabled") {
      for (const handler of handlers) handler({ affectsConfiguration: (name) => name === key })
    },
  }
}

function context() {
  return { subscriptions: [] as Array<{ dispose(): void }> } as vscode.ExtensionContext
}

function connection(client: KiloClient | null, dirs = new Map<string, string>()) {
  const svc = {
    getClient: () => {
      if (!client) throw new Error("not connected")
      return client
    },
    getPermissionDirectory: (id: string) => dirs.get(id),
  } as unknown as KiloConnectionService

  return { svc }
}

function client(opts: {
  policy?: (dir: string) => Promise<PermissionManagedState>
  list?: (dir: string) => Promise<{ data: Permission[] }>
  reply?: (
    args: { requestID: string; directory: string; reply: "once" },
    options?: { throwOnError?: boolean },
  ) => Promise<unknown>
}) {
  return {
    permission: {
      policy: async (args: { directory: string }) => ({
        data: opts.policy ? await opts.policy(args.directory) : { status: "personal" },
      }),
      list: async (args: { directory: string }) => opts.list?.(args.directory) ?? { data: [] },
      reply: async (
        args: { requestID: string; directory: string; reply: "once" },
        options?: { throwOnError?: boolean },
      ) => opts.reply?.(args, options),
    },
  } as unknown as KiloClient
}

function asked(id: string, sessionID = "ses_1") {
  return { type: "permission.asked", properties: { id, sessionID } } as Extract<Event, { type: "permission.asked" }>
}

describe("registerToggleAutoApprove", () => {
  it("restores the user setting, follows config changes, and writes toggles to the user setting", async () => {
    const env = config({ globalValue: true, workspaceValue: false })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      (session) => `/repo/${session}`,
      () => ["/repo"],
    )
    const changes: boolean[] = []
    ctrl.onChange((active) => changes.push(active))

    expect(ctrl.active()).toBe(true)
    expect(await ctrl.approve(asked("perm_1"))).toBe(true)
    expect(replies).toEqual([{ requestID: "perm_1", directory: "/repo/ses_1", reply: "once" }])

    env.layers.globalValue = false
    env.emit()
    expect(ctrl.active()).toBe(false)
    expect(changes).toEqual([false])

    expect(await ctrl.approve(asked("perm_2"))).toBe(false)
    expect(replies).toHaveLength(1)

    await ctrl.toggle()
    expect(ctrl.active()).toBe(true)
    expect(changes).toEqual([false, true])
    expect(env.updates).toEqual([{ key: "enabled", value: true, target: vscode.ConfigurationTarget.Global }])
    expect(env.messages).toContain("Auto-approve enabled. Sandbox escalation prompts are excluded.")
  })

  it("reads the user layer only, with no user value", async () => {
    config({ workspaceValue: true })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    expect(ctrl.active()).toBe(false)
    expect(await ctrl.approve(asked("perm_1"))).toBe(false)
    expect(replies).toEqual([])
  })

  it("reads the user layer only, with a folder value present", async () => {
    config({ workspaceFolderValue: true })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    expect(ctrl.active()).toBe(false)
    expect(await ctrl.approve(asked("perm_1"))).toBe(false)
    expect(replies).toEqual([])
  })

  it("replies once when the user setting enables it", async () => {
    config({ globalValue: true })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    expect(ctrl.active()).toBe(true)
    expect(await ctrl.approve(asked("perm_1"))).toBe(true)
    expect(replies).toEqual([{ requestID: "perm_1", directory: "/workspace", reply: "once" }])
  })

  it("skips managed requests in both the enable drain and live events", async () => {
    const env = config({ globalValue: false })
    const replies: unknown[] = []
    const event = asked("managed")
    event.properties.managed = { revision: 3 }
    const conn = connection(
      client({
        list: async () => ({ data: [{ id: "managed", managed: { revision: 3 } }, { id: "ordinary" }] }),
        reply: async (args) => replies.push(args),
      }),
    )
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    await ctrl.toggle()
    expect(await ctrl.approve(event)).toBe(false)
    expect(replies).toEqual([{ requestID: "ordinary", directory: "/workspace", reply: "once" }])
    expect(env.layers.globalValue).toBe(true)
  })

  it("allows local revalidation approvals while skipping organization-policy and manual-only approvals", async () => {
    const env = config({ globalValue: false })
    const replies: unknown[] = []
    const policy = {
      provenance: "organization_policy" as const,
      capabilities: { always: false, automatic: false },
      revalidation: { revision: 4 },
    }
    const manual = {
      provenance: "organization_manual" as const,
      capabilities: { always: true, automatic: false },
      revalidation: { revision: 4 },
    }
    const local = {
      provenance: "local" as const,
      capabilities: { always: true, automatic: true },
      revalidation: { revision: 4 },
    }
    const manualEvent = asked("manual")
    manualEvent.properties.managed = { revision: 4 }
    manualEvent.properties.approval = manual
    const policyEvent = asked("policy")
    policyEvent.properties.managed = { revision: 4 }
    policyEvent.properties.approval = policy
    const localEvent = asked("local-live")
    localEvent.properties.approval = local
    const conn = connection(
      client({
        list: async () => ({
          data: [
            { id: "manual", managed: { revision: 4 }, approval: manual },
            { id: "policy", managed: { revision: 4 }, approval: policy },
            { id: "local", approval: local },
            { id: "pure" },
          ],
        }),
        reply: async (args) => replies.push(args),
      }),
    )
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    await ctrl.toggle()
    expect(await ctrl.approve(manualEvent)).toBe(false)
    expect(await ctrl.approve(policyEvent)).toBe(false)
    expect(await ctrl.approve(localEvent)).toBe(true)
    expect(replies).toEqual([
      { requestID: "local", directory: "/workspace", reply: "once" },
      { requestID: "pure", directory: "/workspace", reply: "once" },
      { requestID: "local-live", directory: "/workspace", reply: "once" },
    ])
    expect(env.layers.globalValue).toBe(true)
  })

  it("displays scoped restrictions without rewriting the saved preference", async () => {
    const env = config({ globalValue: true })
    const org = { status: "active", organization: "org", revision: 1, unrestricted: false } as const
    const conn = connection(
      client({
        policy: async (dir) => {
          if (dir === "/managed") return { ...org, client_configuration: { disable_auto_approve: true } }
          if (dir === "/limited") return org
          return { status: "personal" }
        },
      }),
    )
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => undefined,
      () => ["/managed"],
    )

    expect(await ctrl.state("/managed")).toEqual({ active: false, blocked: "managed", unrestricted: false })
    expect(await ctrl.state("/limited")).toEqual({ active: true, unrestricted: false })
    expect(await ctrl.state("/personal")).toEqual({ active: true, unrestricted: true })
    expect(await ctrl.toggle("/managed")).toBe(false)
    expect(env.updates).toEqual([])
    expect(env.layers.globalValue).toBe(true)
  })

  it("discards a permission-state answer from before an organization switch", async () => {
    config({ globalValue: true })
    const { promise, resolve } = Promise.withResolvers<PermissionManagedState>()
    const conn = connection(client({ policy: () => promise }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => undefined,
      () => ["/workspace"],
    )

    const pending = ctrl.state()
    await withAccountTransition(async () => undefined)
    resolve({ status: "personal" })

    expect(await pending).toEqual({ active: false, blocked: "unavailable" })
  })

  it("turns on through the user setting while another layer holds a value", async () => {
    const env = config({ workspaceValue: true, globalValue: false })
    const conn = connection(client({}))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    expect(ctrl.active()).toBe(false)
    await ctrl.toggle()
    expect(ctrl.active()).toBe(true)
    expect(env.updates).toEqual([{ key: "enabled", value: true, target: vscode.ConfigurationTarget.Global }])
  })

  it("keeps following the user layer after a configuration change", async () => {
    const env = config({ globalValue: false })
    const conn = connection(client({}))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    expect(ctrl.active()).toBe(false)
    env.layers.workspaceValue = true
    env.emit()
    expect(ctrl.active()).toBe(false)
  })

  it("uses the SSE directory for worktree permissions before session mappings are available", async () => {
    config({ globalValue: true })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    await ctrl.approve(asked("perm_worktree", "ses_worktree"), "/workspace/.kilo/worktrees/feature")
    await ctrl.approve(asked("perm_child", "ses_child"), "/workspace/.kilo/worktrees/feature")

    expect(replies).toEqual([
      { requestID: "perm_worktree", directory: "/workspace/.kilo/worktrees/feature", reply: "once" },
      { requestID: "perm_child", directory: "/workspace/.kilo/worktrees/feature", reply: "once" },
    ])
  })

  it("uses the shared permission directory before falling back to session mappings", async () => {
    config({ globalValue: true })
    const replies: unknown[] = []
    const conn = connection(
      client({ reply: async (args) => replies.push(args) }),
      new Map([["perm_shared", "/workspace/.kilo/worktrees/shared"]]),
    )
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    await ctrl.approve(asked("perm_shared", "ses_child"))

    expect(replies).toEqual([
      { requestID: "perm_shared", directory: "/workspace/.kilo/worktrees/shared", reply: "once" },
    ])
  })

  it("returns unhandled when an automatic reply fails and the request stays pending", async () => {
    config({ globalValue: true })
    const options: unknown[] = []
    const lists: string[] = []
    const conn = connection(
      client({
        list: async (dir) => {
          lists.push(dir)
          return { data: [{ id: "perm_1" }] }
        },
        reply: async (_args, opts) => {
          options.push(opts)
          throw new Error("offline")
        },
      }),
    )
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    expect(await quiet(() => ctrl.approve(asked("perm_1")))).toBe(false)
    expect(options).toEqual([{ throwOnError: true }])
    expect(lists).toEqual(["/workspace"])
  })

  it("cancels pending permission drains when disabled during an enable generation", async () => {
    config({ globalValue: false })
    const gate = defer<{ data: Permission[] }>()
    const started = defer<void>()
    const dirs: string[] = []
    const replies: unknown[] = []
    const conn = connection(
      client({
        list: async (dir) => {
          dirs.push(dir)
          if (dir === "/one") {
            started.resolve()
            return gate.promise
          }
          return { data: [{ id: "perm_other" }] }
        },
        reply: async (args) => replies.push(args),
      }),
    )
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/repo",
      () => ["/one", "/two"],
    )

    const enable = ctrl.toggle()
    await started.promise
    const disable = ctrl.toggle()
    gate.resolve({ data: [{ id: "perm_1" }] })
    await Promise.all([enable, disable])

    expect(ctrl.active()).toBe(false)
    expect(dirs).toEqual(["/one"])
    expect(replies).toEqual([])
  })

  it("cancels a pending automatic reply when auto-approve is turned off", async () => {
    const env = config({ globalValue: true })
    const first = defer<void>()
    const later: unknown[] = []
    let calls = 0
    const conn = connection(
      client({
        list: async (dir) => (dir === "/workspace" ? { data: [{ id: "perm_retry" }] } : { data: [] }),
        reply: async (args) => {
          calls++
          if (calls === 1) {
            first.resolve()
            throw new Error("fetch failed")
          }
          later.push(args)
        },
      }),
    )
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    const pending = ctrl.approve(asked("perm_retry"))
    await first.promise
    env.layers.globalValue = false
    env.emit()

    expect(await pending).toBe(false)
    expect(calls).toBe(1)
    expect(later).toEqual([])
  })

  it("leaves auto-approve off when the setting cannot be saved", async () => {
    const env = config({ globalValue: false, fail: true })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )
    const changes: boolean[] = []
    ctrl.onChange((active) => changes.push(active))

    expect(await quiet(() => ctrl.toggle())).toBe(false)
    expect(ctrl.active()).toBe(false)
    expect(changes).toEqual([false])
    expect(env.errors).toEqual(["Kilo Code could not save the auto-approve setting, so auto-approve stays off."])
    expect(env.messages).toEqual([])

    expect(await ctrl.approve(asked("perm_1"), "/workspace")).toBe(false)
    expect(replies).toEqual([])
  })

  it("restates the off state when a rejected enable write follows an off state", async () => {
    const env = config({ fail: true })
    const conn = connection(client({}))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )
    const changes: boolean[] = []
    ctrl.onChange((active) => changes.push(active))

    await quiet(() => ctrl.toggle())

    expect(changes).toEqual([false])
    expect(ctrl.active()).toBe(false)
  })

  it("takes effect at once and reports a rejected off write", async () => {
    const env = config({ globalValue: true, fail: true })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    expect(await quiet(() => ctrl.toggle())).toBe(false)
    expect(ctrl.active()).toBe(false)
    expect(env.errors).toEqual([
      "Kilo Code could not save the auto-approve setting. Auto-approve is off now and turns on again after a restart until that setting is saved.",
    ])

    expect(await ctrl.approve(asked("perm_1"), "/workspace")).toBe(false)
    expect(replies).toEqual([])
  })

  it("refuses a request whose directory is unknown", async () => {
    config({ globalValue: true })
    const replies: unknown[] = []
    const conn = connection(client({ reply: async (args) => replies.push(args) }))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => undefined,
      () => ["/workspace"],
    )

    expect(await ctrl.approve(asked("perm_unknown", "ses_unknown"))).toBe(false)
    expect(replies).toEqual([])
  })

  it("refuses a request the directory still holds", async () => {
    config({ globalValue: true })
    const replies: unknown[] = []
    const conn = connection(
      client({ list: async () => ({ data: [{ id: "perm_1" }] }), reply: async (args) => replies.push(args) }),
    )
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    expect(await ctrl.approve(asked("perm_1"), "/workspace")).toBe(false)
    expect(replies).toHaveLength(1)
  })

  it("serialises two quick toggles so the later intent wins", async () => {
    const gate = defer<void>()
    const started = defer<void>()
    const env = config({
      globalValue: false,
      hold: (value) => {
        if (value !== true) return undefined
        started.resolve()
        return gate.promise
      },
    })
    const conn = connection(client({}))
    const ctrl = registerToggleAutoApprove(
      context(),
      conn.svc,
      () => "/workspace",
      () => ["/workspace"],
    )

    const enable = ctrl.toggle()
    await started.promise
    expect(env.updates).toHaveLength(1)

    const disable = ctrl.toggle()
    gate.resolve()
    await Promise.all([enable, disable])

    // Serialised, the second click reads the state the first write left and asks for
    // off again, so the stored value matches the later intent.
    expect(env.updates.map((entry) => entry.value)).toEqual([true, false])
    expect(env.layers.globalValue).toBe(false)
    expect(ctrl.active()).toBe(false)
  })
})

describe("auto-approve setting contribution", () => {
  it("declares a user-scoped boolean that starts disabled", () => {
    expect(PACKAGE.contributes.configuration.properties["kilo-code.new.autoApprove.enabled"]).toEqual({
      type: "boolean",
      default: false,
      scope: "application",
      description: expect.any(String),
    })
  })
})

describe("createAutoApproveBridge", () => {
  it("syncs initial state, consumes toggle requests, forwards unrelated messages, and disposes listeners", async () => {
    const posts: unknown[] = []
    const forwarded: unknown[] = []
    const listeners = new Set<(active: boolean) => void>()
    const state = { active: false }
    const ctrl: AutoApproveController = {
      active: () => state.active,
      state: async () => ({ active: state.active }),
      approve: async () => false,
      toggle: async () => {
        state.active = !state.active
        for (const listener of listeners) listener(state.active)
        return state.active
      },
      onChange(listener) {
        listeners.add(listener)
        return { dispose: () => listeners.delete(listener) }
      },
    }
    const bridge = createAutoApproveBridge(
      ctrl,
      (msg) => posts.push(msg),
      async (msg) => {
        forwarded.push(msg)
        return { type: "forwarded" }
      },
    )

    expect(await bridge.handle({ type: "webviewReady" })).toEqual({ type: "forwarded" })
    expect(await bridge.handle({ type: "requestAutoApproveState" })).toBeNull()
    expect(await bridge.handle({ type: "toggleAutoApprove" })).toBeNull()
    expect(await bridge.handle({ type: "other" })).toEqual({ type: "forwarded" })

    expect(posts.at(0)).toMatchObject({ type: "autoApproveState", active: false })
    expect(posts.at(-1)).toMatchObject({ type: "autoApproveState", active: true })
    expect(forwarded).toEqual([{ type: "webviewReady" }, { type: "other" }])

    const count = posts.length
    bridge.dispose()
    state.active = false
    for (const listener of listeners) listener(state.active)
    expect(posts).toHaveLength(count)
  })
})

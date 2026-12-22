import type {
  Message,
  Agent,
  Provider,
  Session,
  Part,
  Config,
  Todo,
  Command,
  PermissionRequest,
  QuestionRequest,
  SuggestionRequest, // kilocode_change
  SessionNetworkWait, // kilocode_change
  LspStatus,
  McpStatus,
  McpResource,
  FormatterStatus,
  SessionStatus,
  ProviderListResponse,
  ProviderAuthMethod,
  VcsInfo,
  SnapshotFileDiff,
  ConsoleState,
  BackgroundProcessInfo, // kilocode_change
  IndexingStatus, // kilocode_change
  PermissionManagedState, // kilocode_change
} from "@kilocode/sdk/v2"
import { createStore, produce, reconcile } from "solid-js/store"
import { useProject } from "./project"
import { useEvent } from "./event"
import { useSDK } from "./sdk"
import { useTuiStartup } from "./runtime"
import { createSimpleContext } from "./helper"
import { useExit } from "./exit"
import { useArgs } from "./args"
import { batch, createEffect, on, onMount } from "solid-js" // kilocode_change
import path from "path"
import { useKV } from "./kv"
import { handleSuggestionEvent } from "@/kilocode/suggestion/tui/sync" // kilocode_change
import { at, recent, slot } from "../kilocode/message-order" // kilocode_change
import { useToast } from "../ui/toast" // kilocode_change
import { collector } from "../kilocode/notices" // kilocode_change
import { errorMessage } from "../util/error" // kilocode_change
import { usePermission } from "./permission"
import { GoalSync } from "@/kilocode/cli/cmd/tui/goal-sync" // kilocode_change
import { policyRefusalActive, type PolicyRefusal } from "../kilocode/policy" // kilocode_change

const emptyConsoleState: ConsoleState = {
  consoleManagedProviders: [],
  switchableOrgCount: 0,
}

function search<T>(items: T[], target: string, key: (item: T) => string) {
  let left = 0
  let right = items.length - 1
  while (left <= right) {
    const middle = Math.floor((left + right) / 2)
    const value = key(items[middle])
    if (value === target) return { found: true, index: middle }
    if (value < target) left = middle + 1
    else right = middle - 1
  }
  return { found: false, index: left }
}

export const {
  context: SyncContext,
  use: useSync,
  provider: SyncProvider,
} = createSimpleContext({
  name: "Sync",
  init: () => {
    const startup = useTuiStartup()
    const kv = useKV()
    const permission = usePermission()
    const [store, setStore] = createStore<{
      status: "loading" | "partial" | "complete"
      provider: Provider[]
      provider_default: Record<string, string>
      provider_next: ProviderListResponse
      console_state: ConsoleState
      permission_policy: PermissionManagedState | undefined // kilocode_change
      policy_error: Record<string, PolicyRefusal> // kilocode_change
      capabilities: {
        experimentalBackgroundSubagents: boolean
      }
      provider_auth: Record<string, ProviderAuthMethod[]>
      agent: Agent[]
      command: Command[]
      permission: {
        [sessionID: string]: PermissionRequest[]
      }
      question: {
        [sessionID: string]: QuestionRequest[]
      }
      // kilocode_change start
      suggestion: Record<string, SuggestionRequest[]>
      network: Record<string, SessionNetworkWait[]>
      // kilocode_change end
      config: Config
      globalConfig: Config // kilocode_change
      session: Session[]
      session_status: {
        [sessionID: string]: SessionStatus
      }
      session_diff: {
        [sessionID: string]: SnapshotFileDiff[]
      }
      todo: {
        [sessionID: string]: Todo[]
      }
      background_process: Record<string, BackgroundProcessInfo[]> // kilocode_change
      message: {
        [sessionID: string]: Message[]
      }
      part: {
        [messageID: string]: Part[]
      }
      lsp: LspStatus[]
      mcp: {
        [key: string]: McpStatus
      }
      mcp_resource: {
        [key: string]: McpResource
      }
      formatter: FormatterStatus[]
      vcs: VcsInfo | undefined
      indexing: IndexingStatus // kilocode_change
    }>({
      provider_next: {
        all: [],
        default: {},
        connected: [],
        failed: [],
        failures: [], // kilocode_change
      },
      console_state: emptyConsoleState,
      permission_policy: undefined, // kilocode_change
      policy_error: {}, // kilocode_change
      capabilities: {
        experimentalBackgroundSubagents: true, // kilocode_change - background subagents are enabled by default
      },
      provider_auth: {},
      config: {},
      globalConfig: {}, // kilocode_change
      status: "loading",
      agent: [],
      permission: {},
      question: {},
      suggestion: {}, // kilocode_change
      network: {}, // kilocode_change
      command: [],
      provider: [],
      provider_default: {},
      session: [],
      session_status: {},
      session_diff: {},
      todo: {},
      background_process: {}, // kilocode_change
      message: {},
      part: {},
      lsp: [],
      mcp: {},
      mcp_resource: {},
      formatter: [],
      vcs: undefined,
      indexing: { state: "Disabled", message: "Indexing disabled.", processedFiles: 0, totalFiles: 0, percent: 0 }, // kilocode_change
    })

    const event = useEvent()
    const project = useProject()
    const sdk = useSDK()
    const toast = useToast() // kilocode_change
    GoalSync.watch(sdk, project.workspace.current, store, (fn) => setStore(produce(fn))) // kilocode_change

    // kilocode_change start
    function evict(sessionID: string) {
      const children = store.session.filter((session) => session.parentID === sessionID).map((session) => session.id)
      setStore(
        produce((draft) => {
          for (const message of draft.message[sessionID] ?? []) delete draft.part[message.id]
          delete draft.message[sessionID]
          delete draft.session_diff[sessionID]
          delete draft.session_status[sessionID]
          delete draft.todo[sessionID]
          const processes = draft.background_process[sessionID]?.filter((item) => item.lifetime === "persistent")
          if (processes?.length) draft.background_process[sessionID] = processes
          else delete draft.background_process[sessionID]
          // pending asks are one-shot events; an unanswered ask hangs its session forever, so
          // eviction keeps them and permission.replied/question.replied remove them
          delete draft.suggestion[sessionID]
          delete draft.network[sessionID]
          delete draft.policy_error[sessionID]
        }),
      )
      fullSyncedSessions.delete(sessionID)
      for (const child of children) evict(child)
    }

    // pending asks are one-shot events; refetch them so an evicted or missed ask cannot strand a session
    // The server refuses automated approvals for protected asks, so keep them visible in auto mode.
    const temporaryPermission = (request: PermissionRequest) =>
      !!request.managed || request.metadata?.["skillShell"] === true || request.metadata?.["sandboxEscalation"] === true
    function mergePending<T extends PermissionRequest | QuestionRequest>(
      list: T[],
      current: Record<string, T[]>,
      before: Set<string>,
      settled: Set<string>,
    ): Record<string, T[]> {
      const fresh: Record<string, T[]> = {}
      for (const request of list) (fresh[request.sessionID] ??= []).push(request)
      const next: Record<string, T[]> = {}
      for (const sessionID of new Set([...Object.keys(current), ...Object.keys(fresh)])) {
        const merged = new Map<string, T>()
        for (const request of fresh[sessionID] ?? []) {
          if (settled.has(request.id)) continue // kilocode_change - answered while the list was in flight
          // skip entries the store already dropped (replied mid-fetch): the stale list resurrects answered asks
          if (before.has(request.id) && !(current[sessionID] ?? []).some((r) => r.id === request.id)) continue
          merged.set(request.id, request)
        }
        for (const request of current[sessionID] ?? []) {
          if (merged.has(request.id)) continue
          if (before.has(request.id)) continue // the server list no longer holds it
          merged.set(request.id, request)
        }
        if (merged.size) next[sessionID] = [...merged.values()].sort((a, b) => a.id.localeCompare(b.id))
      }
      return next
    }

    // kilocode_change start - the in-flight recovery is keyed by run and workspace, so each
    // workspace selection fetches its own pending asks and publishes only under that selection
    let pending: { run: number; workspace: string | undefined; task: Promise<void> } | undefined
    // a session load has no run of its own, so it joins the current run: both callers then share one
    // fetch per workspace and finish together
    function syncPending(run: number = bootstrapRun) {
      const workspace = project.workspace.current()
      if (pending?.run === run && pending.workspace === workspace) return pending.task // an in-flight recovery serves both callers
      const task = recover(run, workspace).finally(() => {
        if (pending?.task === task) pending = undefined
      })
      // only the newest run owns the shared entry: a run that a newer one replaced must not evict
      // the live recovery, or a later caller would start a duplicate fetch and join the wrong task
      if (run === bootstrapRun) pending = { run, workspace, task }
      return task
    }

    async function recover(run: number, workspace: string | undefined) {
      const before = {
        permission: new Set(Object.values(store.permission).flatMap((list) => list.map((r) => r.id))),
        question: new Set(Object.values(store.question).flatMap((list) => list.map((r) => r.id))),
      }
      const [permissions, questions] = await Promise.all([
        // throwOnError so a failed list fetch rejects into the caller's catch instead of
        // merging an empty list, which would drop live asks and re-hang the session
        sdk.client.permission.list({ workspace }, { throwOnError: true }).then((x) => x.data ?? []),
        sdk.client.question.list({ workspace }, { throwOnError: true }).then((x) => x.data ?? []),
      ])
      // auto mode answers asks on the server, so its replies go out even after the selection moved
      const retained = new Set<string>()
      if (permission.mode === "auto") {
        await Promise.all(
          permissions.map(async (request) => {
            if (terminal.has(request.id)) return
            if (temporaryPermission(request)) {
              retained.add(request.id)
              return
            }
            const result = await sdk.client.permission
              .reply({ requestID: request.id, reply: "once", workspace })
              .catch(() => undefined)
            if (result?.data !== true) retained.add(request.id)
          }),
        )
      }
      // store writes apply only while this run still owns the selection
      if (!currentRun(run, workspace)) return
      // kilocode_change end
      if (permission.mode === "auto") {
        // keep protected asks visible; clear only what was settled
        const protectedList = permissions.filter((request) => retained.has(request.id))
        const protectedCurrent: Record<string, PermissionRequest[]> = {}

        for (const list of Object.values(store.permission)) {
          for (const request of list) {
            if (!temporaryPermission(request) && !retained.has(request.id)) continue
            ;(protectedCurrent[request.sessionID] ??= []).push(request)
          }
        }
        setStore("permission", reconcile(mergePending(protectedList, protectedCurrent, before.permission, terminal)))
      } else {
        setStore("permission", reconcile(mergePending(permissions, store.permission, before.permission, terminal)))
      }
      setStore("question", reconcile(mergePending(questions, store.question, before.question, terminal)))
    }

    function strip(message: Message): Message {
      if (message.role !== "user" || !message.summary?.diffs) return message
      return { ...message, summary: { ...message.summary, diffs: [] } } as Message
    }
    // kilocode_change end

    const fullSyncedSessions = new Set<string>()
    const deleted = new Set<string>() // kilocode_change
    const terminal = new Set<string>() // kilocode_change
    // kilocode_change start
    // replied/rejected asks are terminal: a stale pending list must not resurrect them; cap the set so it cannot grow unbounded
    const terminalCap = 512
    function markTerminal(id: string) {
      terminal.add(id)
      if (terminal.size <= terminalCap) return
      const oldest = terminal.values().next().value
      if (oldest != null) terminal.delete(oldest)
    }
    // kilocode_change end
    let syncedWorkspace = project.workspace.current() // kilocode_change
    let bootstrapRun = 0 // kilocode_change - newest bootstrap run owns the store
    let vcsVersion = 0 // kilocode_change - invalidates an in-flight vcs.get within a run
    // kilocode_change start - a bootstrap run owns the store only while it is the newest run
    // and its workspace is still selected; every write from the run goes through this guard
    function currentRun(run: number, workspace: string | undefined) {
      return run === bootstrapRun && workspace === project.workspace.current()
    }
    // kilocode_change end
    const syncingSessions = new Map<string, Promise<void>>()
    const hydratingSessions = new Map<string, { messages: Set<string>; parts: Set<string> }>()
    const touchMessage = (sessionID: string, messageID: string) => {
      hydratingSessions.get(sessionID)?.messages.add(messageID)
    }
    const touchPart = (sessionID: string, partID: string) => {
      hydratingSessions.get(sessionID)?.parts.add(partID)
    }

    function sessionListQuery(): { scope?: "project"; path?: string } {
      if (!kv.get("session_directory_filter_enabled", true)) return { scope: "project" }
      if (!project.data.instance.path.worktree || !project.data.instance.path.directory) return { scope: "project" }
      return {
        path: path
          .relative(path.resolve(project.data.instance.path.worktree), project.data.instance.path.directory)
          .replaceAll("\\", "/"),
      }
    }

    function listSessions() {
      return sdk.client.session
        .list({ start: Date.now() - 30 * 24 * 60 * 60 * 1000, ...sessionListQuery() })
        .then((x) => (x.data ?? []).toSorted((a, b) => a.id.localeCompare(b.id)))
    }

    event.subscribe((event, { directory, workspace }) => {
      switch (event.type) {
        case "server.instance.disposed":
          // kilocode_change start
          deleted.clear()
          terminal.clear()
          setStore("background_process", {})
          setStore("policy_error", {})
          // kilocode_change end
          // kilocode_change start - a resync after an instance disposal must never exit the TUI
          void bootstrap({ fatal: false }).catch((error) =>
            console.error("tui resync after instance disposal failed", error),
          )
          // kilocode_change end
          break
        case "permission.replied": {
          markTerminal(event.properties.requestID) // kilocode_change - a replied ask is terminal: a stale list must not resurrect it
          const requests = store.permission[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "permission",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "permission.asked": {
          const request = event.properties
          if (terminal.has(request.id)) break // kilocode_change - already answered, ignore straggler events
          // kilocode_change start - keep asks that require a human decision visible
          if (permission.mode === "auto" && !temporaryPermission(request)) {
            void sdk.client.permission
              .reply({
                requestID: request.id,
                reply: "once",
                directory,
                workspace,
              })
              .then(async (result) => {
                if (result.data === false) await syncPending()
              })
              .catch((err) => console.error("automatic permission reply failed", err))
            break
          }
          // kilocode_change end
          const requests = store.permission[request.sessionID]
          if (!requests) {
            setStore("permission", request.sessionID, [request])
            break
          }
          const match = search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("permission", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "permission",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        case "question.replied":
        case "question.rejected": {
          markTerminal(event.properties.requestID) // kilocode_change - a settled question is terminal: a stale list must not resurrect it
          const requests = store.question[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (r) => r.id)
          if (!match.found) break
          setStore(
            "question",
            event.properties.sessionID,
            produce((draft) => {
              draft.splice(match.index, 1)
            }),
          )
          break
        }

        case "question.asked": {
          const request = event.properties
          if (terminal.has(request.id)) break // kilocode_change - already answered, ignore straggler events
          const requests = store.question[request.sessionID]
          if (!requests) {
            setStore("question", request.sessionID, [request])
            break
          }
          const match = search(requests, request.id, (r) => r.id)
          if (match.found) {
            setStore("question", request.sessionID, match.index, reconcile(request))
            break
          }
          setStore(
            "question",
            request.sessionID,
            produce((draft) => {
              draft.splice(match.index, 0, request)
            }),
          )
          break
        }

        // kilocode_change start
        case "session.network.replied":
        case "session.network.rejected": {
          const requests = store.network[event.properties.sessionID]
          if (!requests) break
          const match = search(requests, event.properties.requestID, (request) => request.id)
          if (!match.found) break
          setStore(
            "network",
            event.properties.sessionID,
            produce((draft) => draft.splice(match.index, 1)),
          )
          break
        }
        case "session.network.asked": {
          const request = event.properties
          const requests = store.network[request.sessionID] ?? []
          const match = search(requests, request.id, (item) => item.id)
          if (match.found) setStore("network", request.sessionID, match.index, reconcile(request))
          if (!match.found)
            setStore(
              "network",
              request.sessionID,
              produce((draft) => draft.splice(match.index, 0, request)),
            )
          break
        }
        case "suggestion.accepted":
        case "suggestion.dismissed":
        case "suggestion.shown":
          handleSuggestionEvent(event, store, setStore)
          break
        // kilocode_change end

        case "todo.updated":
          setStore("todo", event.properties.sessionID, event.properties.todos)
          break

        case "session.diff":
          setStore("session_diff", event.properties.sessionID, event.properties.diff)
          break

        case "session.deleted": {
          const result = search(store.session, event.properties.info.id, (s) => s.id)
          if (result.found) {
            setStore(
              "session",
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          evict(event.properties.info.id) // kilocode_change
          break
        }
        case "session.updated": {
          const result = search(store.session, event.properties.info.id, (s) => s.id)
          if (result.found) {
            setStore("session", result.index, reconcile(event.properties.info))
            break
          }
          setStore(
            "session",
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.info)
            }),
          )
          break
        }

        case "session.next.moved": {
          const result = search(store.session, event.properties.sessionID, (s) => s.id)
          if (!result.found) break
          setStore(
            "session",
            result.index,
            produce((session) => {
              session.directory = event.properties.location.directory
              session.path = event.properties.subdirectory
              session.workspaceID = event.properties.location.workspaceID
              session.time.updated = event.properties.timestamp
            }),
          )
          break
        }

        case "session.status": {
          setStore("session_status", event.properties.sessionID, event.properties.status)
          break
        }

        // kilocode_change start
        case "background_process.updated": {
          const info = event.properties.info
          deleted.delete(info.id)
          setStore(
            "background_process",
            produce((draft) => {
              for (const [sessionID, list] of Object.entries(draft)) {
                const index = list.findIndex((item) => item.id === info.id)
                if (index < 0) continue
                list.splice(index, 1)
                if (!list.length) delete draft[sessionID]
              }
              const list = draft[info.sessionID] ?? []
              const match = search(list, info.id, (item) => item.id)
              list.splice(match.index, 0, info)
              draft[info.sessionID] = list
            }),
          )
          break
        }
        case "background_process.deleted": {
          deleted.add(event.properties.processID)
          setStore(
            "background_process",
            produce((draft) => {
              for (const [sessionID, list] of Object.entries(draft)) {
                const index = list.findIndex((item) => item.id === event.properties.processID)
                if (index < 0) continue
                list.splice(index, 1)
                if (!list.length) delete draft[sessionID]
              }
            }),
          )
          break
        }
        // kilocode_change end

        case "message.updated": {
          touchMessage(event.properties.info.sessionID, event.properties.info.id)
          const messages = store.message[event.properties.info.sessionID]
          if (!messages) {
            setStore("message", event.properties.info.sessionID, [event.properties.info])
            break
          }
          const result = slot(messages, event.properties.info) // kilocode_change - order by created time, ids wrap
          if (result.found) {
            setStore("message", event.properties.info.sessionID, result.index, reconcile(event.properties.info))
            break
          }
          setStore(
            "message",
            event.properties.info.sessionID,
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.info)
            }),
          )
          const updated = store.message[event.properties.info.sessionID]
          if (updated.length > 100) {
            const oldest = updated[0]
            batch(() => {
              setStore(
                "message",
                event.properties.info.sessionID,
                produce((draft) => {
                  draft.shift()
                }),
              )
              setStore(
                "part",
                produce((draft) => {
                  delete draft[oldest.id]
                }),
              )
            })
          }
          break
        }
        case "message.removed": {
          touchMessage(event.properties.sessionID, event.properties.messageID)
          const messages = store.message[event.properties.sessionID]
          const result = at(messages, event.properties.messageID) // kilocode_change - list is time-ordered, not id-sorted
          if (result.found) {
            setStore(
              "message",
              event.properties.sessionID,
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          break
        }
        case "message.part.updated": {
          touchPart(event.properties.part.sessionID, event.properties.part.id)
          const parts = store.part[event.properties.part.messageID]
          if (!parts) {
            setStore("part", event.properties.part.messageID, [event.properties.part])
            break
          }
          const result = search(parts, event.properties.part.id, (part) => part.id)
          if (result.found) {
            setStore("part", event.properties.part.messageID, result.index, reconcile(event.properties.part))
            break
          }
          setStore(
            "part",
            event.properties.part.messageID,
            produce((draft) => {
              draft.splice(result.index, 0, event.properties.part)
            }),
          )
          break
        }

        case "message.part.delta": {
          const parts = store.part[event.properties.messageID]
          if (!parts) break
          const result = search(parts, event.properties.partID, (part) => part.id)
          if (!result.found) break
          touchPart(event.properties.sessionID, event.properties.partID)
          setStore(
            "part",
            event.properties.messageID,
            produce((draft) => {
              const part = draft[result.index]
              const field = event.properties.field as keyof typeof part
              const existing = part[field] as string | undefined
              ;(part[field] as string) = (existing ?? "") + event.properties.delta
            }),
          )
          break
        }

        case "message.part.removed": {
          touchPart(event.properties.sessionID, event.properties.partID)
          const parts = store.part[event.properties.messageID]
          const result = search(parts, event.properties.partID, (part) => part.id)
          if (result.found) {
            setStore(
              "part",
              event.properties.messageID,
              produce((draft) => {
                draft.splice(result.index, 1)
              }),
            )
          }
          break
        }

        case "lsp.updated": {
          const workspace = project.workspace.current()
          // kilocode_change start - the status applies only while its workspace is still selected
          void sdk.client.lsp.status({ workspace }).then((x) => {
            if (workspace !== project.workspace.current()) return
            setStore("lsp", x.data ?? [])
          })
          // kilocode_change end
          break
        }

        case "vcs.branch.updated": {
          if (workspace === project.workspace.current()) {
            vcsVersion += 1 // kilocode_change
            setStore("vcs", { branch: event.properties.branch })
          }
          break
        }
        // kilocode_change start
        case "global.config.updated": {
          void sdk.client.global.config.get().then((result) => {
            if (result.data) setStore("globalConfig", reconcile(result.data))
          })
          // kilocode_change - the workspace config is workspace-scoped: name the active workspace and keep the reply under it
          const workspace = project.workspace.current()
          const run = bootstrapRun
          void sdk.client.config.get({ workspace }).then((result) => {
            if (!result.data) return
            if (!currentRun(run, workspace)) return
            setStore("config", reconcile(result.data))
          })
          break
        }
        case "indexing.status":
          setStore("indexing", reconcile(event.properties.status))
          break
        // kilocode_change end
      }
    })

    // kilocode_change start - retain versioned Sync events used by Kilo clients
    event.sync((event) => {
      switch (event.name) {
        case "session.created.1": {
          const info = event.data.info
          const match = search(store.session, info.id, (item) => item.id)
          if (match.found) setStore("session", match.index, reconcile(info))
          if (!match.found)
            setStore(
              "session",
              produce((draft) => draft.splice(match.index, 0, info)),
            )
          break
        }
        case "session.updated.1": {
          const id = event.data.sessionID
          const match = search(store.session, id, (item) => item.id)
          if (!match.found) break
          setStore(
            "session",
            match.index,
            reconcile(event.data.info), // kilocode_change - session.updated carries a full snapshot, including omitted optional fields
          )
          break
        }
        case "session.deleted.1": {
          const id = event.data.sessionID
          const match = search(store.session, id, (item) => item.id)
          if (match.found)
            setStore(
              "session",
              produce((draft) => draft.splice(match.index, 1)),
            )
          evict(id)
          break
        }
        case "message.updated.1": {
          touchMessage(event.data.info.sessionID, event.data.info.id)
          const info = strip(event.data.info)
          const messages = store.message[info.sessionID]
          if (!messages) {
            setStore("message", info.sessionID, [info])
            break
          }
          const match = slot(messages, info) // kilocode_change - order by created time, ids wrap
          if (match.found) {
            setStore("message", info.sessionID, match.index, reconcile(info))
            break
          }
          setStore(
            "message",
            info.sessionID,
            produce((draft) => draft.splice(match.index, 0, info)),
          )
          const updated = store.message[info.sessionID]
          if (updated.length <= 100) break
          const oldest = updated[0]
          batch(() => {
            setStore(
              "message",
              info.sessionID,
              produce((draft) => draft.shift()),
            )
            setStore(
              "part",
              produce((draft) => void delete draft[oldest.id]),
            )
          })
          break
        }
        case "message.removed.1": {
          touchMessage(event.data.sessionID, event.data.messageID)
          const messages = store.message[event.data.sessionID]
          if (!messages) break
          const match = at(messages, event.data.messageID) // kilocode_change - list is time-ordered, not id-sorted
          if (!match.found) break
          setStore(
            "message",
            event.data.sessionID,
            produce((draft) => draft.splice(match.index, 1)),
          )
          break
        }
        case "message.part.updated.1": {
          touchPart(event.data.sessionID, event.data.part.id)
          const part = event.data.part
          const parts = store.part[part.messageID]
          if (!parts) {
            setStore("part", part.messageID, [part])
            break
          }
          const match = search(parts, part.id, (item) => item.id)
          if (match.found) {
            setStore("part", part.messageID, match.index, reconcile(part))
            break
          }
          setStore(
            "part",
            part.messageID,
            produce((draft) => draft.splice(match.index, 0, part)),
          )
          break
        }
        case "message.part.removed.1": {
          touchPart(event.data.sessionID, event.data.partID)
          const parts = store.part[event.data.messageID]
          if (!parts) break
          const match = search(parts, event.data.partID, (item) => item.id)
          if (!match.found) break
          setStore(
            "part",
            event.data.messageID,
            produce((draft) => draft.splice(match.index, 1)),
          )
          break
        }
      }
    })
    // kilocode_change end

    const exit = useExit()
    const args = useArgs()

    async function bootstrap(input: { fatal?: boolean } = {}) {
      const fatal = input.fatal ?? true
      const run = ++bootstrapRun // kilocode_change
      const workspace = project.workspace.current()
      // kilocode_change start - isolate workspace-scoped Kilo state
      if (workspace !== syncedWorkspace) {
        fullSyncedSessions.clear()
        deleted.clear()
        setStore("background_process", {})
        syncedWorkspace = workspace
      }
      // kilocode_change end
      const projectPromise = project.sync()
      const sessionListPromise = projectPromise.then(() => listSessions())
      const version = vcsVersion // kilocode_change

      // blocking - include session.list when continuing a session
      const providersPromise = sdk.client.config.providers({ workspace }, { throwOnError: true })
      const providerListPromise = sdk.client.provider.list({ workspace }, { throwOnError: true })
      const capabilitiesPromise = sdk.client.experimental.capabilities
        .get({ workspace }, { throwOnError: true })
        .then((x) => x.data)
        .catch(() => undefined)
      const consoleStatePromise = sdk.client.experimental.console
        .get({ workspace }, { throwOnError: true })
        .then((x) => x.data)
        .catch(() => emptyConsoleState)
      const agentsPromise = sdk.client.app.agents({ workspace }, { throwOnError: true })
      const configPromise = sdk.client.config.get({ workspace }, { throwOnError: true })
      const globalConfigPromise = sdk.client.global.config.get({ throwOnError: true }) // kilocode_change
      // kilocode_change start - sync the resolved organization permission policy
      const policyPromise = sdk.client.permission
        .policy({ workspace }, { throwOnError: true })
        .then((x) => x.data)
        .catch(() => undefined)
      // kilocode_change end
      await Promise.all([
        providersPromise,
        providerListPromise,
        capabilitiesPromise,
        agentsPromise,
        configPromise,
        globalConfigPromise, // kilocode_change
        policyPromise, // kilocode_change
        projectPromise,
        ...(args.continue ? [sessionListPromise] : []),
      ])
        .then(async () => {
          const providersResponse = providersPromise.then((x) => x.data!)
          const providerListResponse = providerListPromise.then((x) => x.data!)
          const capabilitiesResponse = capabilitiesPromise
          const consoleStateResponse = consoleStatePromise
          const agentsResponse = agentsPromise.then((x) => x.data ?? [])
          const configResponse = configPromise.then((x) => x.data!)
          const globalConfigResponse = globalConfigPromise.then((x) => x.data!) // kilocode_change
          const policyResponse = policyPromise // kilocode_change
          const sessionListResponse = args.continue ? sessionListPromise : undefined

          return Promise.all([
            providersResponse,
            providerListResponse,
            capabilitiesResponse,
            consoleStateResponse,
            agentsResponse,
            configResponse,
            globalConfigResponse, // kilocode_change
            policyResponse, // kilocode_change
            ...(sessionListResponse ? [sessionListResponse] : []),
          ]).then((responses) => {
            const providers = responses[0]
            const providerList = responses[1]
            const capabilities = responses[2]
            const consoleState = responses[3]
            const agents = responses[4]
            const config = responses[5]
            const globalConfig = responses[6] // kilocode_change
            const policy = responses[7] // kilocode_change
            const sessions = responses[8] // kilocode_change

            // kilocode_change start - workspace-scoped slices apply only while this run owns the selection;
            // globalConfig is not workspace-scoped, so it applies while this run is the newest
            if (run === bootstrapRun) setStore("globalConfig", reconcile(globalConfig))
            if (!currentRun(run, workspace)) return
            batch(() => {
              setStore("provider", reconcile(providers.providers))
              setStore("provider_default", reconcile(providers.default))
              setStore("provider_next", reconcile(providerList))
              // kilocode_change start - fail closed when the backend omits the capability
              setStore("capabilities", "experimentalBackgroundSubagents", capabilities?.backgroundSubagents === true)
              // kilocode_change end
              setStore("console_state", reconcile(consoleState))
              setStore("permission_policy", policy ? reconcile(policy) : undefined) // kilocode_change
              // kilocode_change start - drop policy errors the refreshed policy resolves
              setStore(
                "policy_error",
                produce((draft) => {
                  for (const [id, error] of Object.entries(draft)) {
                    if (!policyRefusalActive(error, policy)) delete draft[id]
                  }
                }),
              )
              // kilocode_change end
              setStore("agent", reconcile(agents))
              setStore("config", reconcile(config))
              if (sessions !== undefined) setStore("session", reconcile(sessions))
            })
            // kilocode_change end
          })
        })
        .then(() => {
          if (currentRun(run, workspace) && store.status !== "complete") setStore("status", "partial")
          // kilocode_change start - the toast store keeps a single toast, so each notice below
          // re-shows the combined set instead of calling show() with only its own text, which
          // let whichever fetch resolved last silently replace the others. Each notice still
          // surfaces on its own fetch, so a rejected sibling cannot suppress it.
          const notify = collector((notice) => toast.show(notice))
          // kilocode_change end
          // non-blocking
          void Promise.all([
            ...(args.continue
              ? []
              : [
                  sessionListPromise.then((sessions) => {
                    if (!currentRun(run, workspace)) return
                    setStore("session", reconcile(sessions))
                  }),
                ]),
            consoleStatePromise.then((consoleState) => {
              if (!currentRun(run, workspace)) return
              setStore("console_state", reconcile(consoleState))
            }),
            // kilocode_change start - an empty slash menu must not be the only sign the list failed
            sdk.client.command.list({ workspace }).then((x) => {
              if (!currentRun(run, workspace)) return
              if (x.error) {
                notify({ title: "Commands Unavailable", message: errorMessage(x.error) })
                return
              }
              setStore("command", reconcile(x.data ?? []))
            }),
            // kilocode_change end
            sdk.client.lsp.status({ workspace }).then((x) => {
              if (!currentRun(run, workspace)) return
              setStore("lsp", reconcile(x.data ?? []))
            }),
            sdk.client.mcp.status({ workspace }).then((x) => {
              if (!currentRun(run, workspace)) return
              setStore("mcp", reconcile(x.data ?? {}))
            }),
            sdk.client.experimental.resource.list({ workspace }).then((x) => {
              if (!currentRun(run, workspace)) return
              setStore("mcp_resource", reconcile(x.data ?? {}))
            }),
            sdk.client.formatter.status({ workspace }).then((x) => {
              if (!currentRun(run, workspace)) return
              setStore("formatter", reconcile(x.data ?? []))
            }),
            // kilocode_change start
            sdk.client.network.list().then((result) => {
              if (!currentRun(run, workspace)) return
              const next: Record<string, SessionNetworkWait[]> = {}
              for (const item of result.data ?? []) (next[item.sessionID] ??= []).push(item)
              setStore("network", reconcile(next))
            }),
            sdk.client.backgroundProcess.list({ workspace }).then((result) => {
              if (!currentRun(run, workspace)) return
              const next: Record<string, BackgroundProcessInfo[]> = {}
              for (const item of result.data ?? []) {
                if (deleted.has(item.id)) continue
                ;(next[item.sessionID] ??= []).push(item)
              }
              for (const list of Object.values(next)) list.sort((a, b) => a.id.localeCompare(b.id))
              setStore("background_process", reconcile(next))
            }),
            // kilocode_change end
            sdk.client.session.status({ workspace }).then((x) => {
              if (!currentRun(run, workspace)) return
              setStore("session_status", reconcile(x.data ?? {}))
            }),
            sdk.client.provider.auth({ workspace }).then((x) => {
              if (!currentRun(run, workspace)) return
              setStore("provider_auth", reconcile(x.data ?? {}))
            }),
            sdk.client.vcs.get({ workspace }).then((x) => {
              if (version === vcsVersion && currentRun(run, workspace)) {
                setStore("vcs", reconcile(x.data))
              }
            }),
            project.workspace.sync(),
            // kilocode_change start
            sdk.client.config.warnings().then((result) => {
              if (!currentRun(run, workspace)) return
              const list = result.data ?? []
              const first = list.at(0)
              if (!first) return
              const suffix = list.length > 1 ? ` (and ${list.length - 1} more)` : ""
              notify({ title: "Config Warning", message: first.message + suffix })
            }),
            sdk.client.indexing.status().then((result) => {
              if (!currentRun(run, workspace)) return
              setStore("indexing", reconcile(result.data ?? store.indexing))
            }),
            syncPending(run).catch((err) => console.error("pending-ask recovery failed", err)), // kilocode_change - recover pending asks missed while disconnected
            // kilocode_change end
          ]).then(() => {
            if (!currentRun(run, workspace)) return
            setStore("status", "complete")
          })
        })
        .catch(async (e) => {
          // kilocode_change start - a run that a newer one replaced reports nothing and does not exit
          if (run !== bootstrapRun) return
          if (!currentRun(run, workspace)) {
            // newest run, but the selection moved on before it failed: leave the status to the run
            // that now owns it, and do not end the session for a selection nobody is looking at
            return
          }
          // the newest run for the current selection failed: it must not leave the store waiting
          console.error("tui bootstrap failed", {
            error: e instanceof Error ? e.message : String(e),
            name: e instanceof Error ? e.name : undefined,
            stack: e instanceof Error ? e.stack : undefined,
          })
          if (store.status === "loading") setStore("status", "partial")
          // kilocode_change end
          if (fatal) {
            exit(e)
          } else {
            throw e
          }
        })
    }

    onMount(() => {
      void bootstrap()
    })

    // kilocode_change start - re-bootstrap when Agent Manager changes workspace
    createEffect(
      on(
        () => project.workspace.current(),
        () => {
          fullSyncedSessions.clear()
          void bootstrap()
        },
        { defer: true },
      ),
    )
    // kilocode_change end

    const result = {
      data: store,
      set: setStore,
      get status() {
        return store.status
      },
      get ready() {
        if (startup.skipInitialLoading) return true
        return store.status !== "loading"
      },
      get path() {
        return project.instance.path()
      },
      session: {
        evict, // kilocode_change
        get(sessionID: string) {
          const match = search(store.session, sessionID, (s) => s.id)
          if (match.found) return store.session[match.index]
          return undefined
        },
        query() {
          return sessionListQuery()
        },
        async refresh() {
          const list = await listSessions()
          setStore("session", reconcile(list))
        },
        status(sessionID: string) {
          const session = result.session.get(sessionID)
          if (!session) return "idle"
          if (session.time.compacting) return "compacting"
          const messages = store.message[sessionID] ?? []
          const last = messages.at(-1)
          if (!last) return "idle"
          if (last.role === "user") return "working"
          return last.time.completed ? "idle" : "working"
        },
        async sync(sessionID: string) {
          if (fullSyncedSessions.has(sessionID)) return
          const syncing = syncingSessions.get(sessionID)
          if (syncing) return syncing
          const tracker = { messages: new Set<string>(), parts: new Set<string>() }
          hydratingSessions.set(sessionID, tracker)
          const task = (async () => {
            const [session, messages, todo, diff] = await Promise.all([
              sdk.client.session.get({ sessionID }, { throwOnError: true }),
              sdk.client.session.messages({ sessionID, limit: 100 }),
              sdk.client.session.todo({ sessionID }),
              sdk.client.session.diff({ sessionID }),
            ])
            setStore(
              produce((draft) => {
                const match = search(draft.session, sessionID, (s) => s.id)
                if (match.found) draft.session[match.index] = session.data!
                if (!match.found) draft.session.splice(match.index, 0, session.data!)
                draft.todo[sessionID] = todo.data ?? []
                const currentMessages = draft.message[sessionID] ?? []
                const infos = (messages.data ?? []).flatMap((message) => {
                  if (!tracker.messages.has(message.info.id)) return [strip(message.info)] // kilocode_change
                  const current = currentMessages.find((item) => item.id === message.info.id)
                  return current ? [current] : []
                })
                infos.push(
                  ...currentMessages.filter(
                    (message) => tracker.messages.has(message.id) && !infos.some((item) => item.id === message.id),
                  ),
                )
                // kilocode_change start - window by created time so wrapped ids stay visible
                const visible = recent(infos)
                const visibleIDs = new Set(visible.map((message) => message.id))
                const removed = infos.filter((message) => !visibleIDs.has(message.id))
                // kilocode_change end
                for (const message of messages.data ?? []) {
                  if (!visibleIDs.has(message.info.id)) {
                    delete draft.part[message.info.id]
                    continue
                  }
                  const currentParts = draft.part[message.info.id] ?? []
                  const parts = message.parts.flatMap((part) => {
                    const current = currentParts.find((item) => item.id === part.id)
                    if (tracker.parts.has(part.id)) return current ? [current] : []
                    if (
                      current &&
                      (part.type === "text" || part.type === "reasoning") &&
                      (current.type === "text" || current.type === "reasoning") &&
                      part.text.length === 0 &&
                      current.text.length > 0
                    ) {
                      return [current]
                    }
                    return [part]
                  })
                  parts.push(
                    ...currentParts.filter(
                      (part) => tracker.parts.has(part.id) && !parts.some((item) => item.id === part.id),
                    ),
                  )
                  draft.part[message.info.id] = parts
                }
                for (const message of removed) delete draft.part[message.id]
                draft.message[sessionID] = visible
                draft.session_diff[sessionID] = diff.data ?? []
              }),
            )
            fullSyncedSessions.add(sessionID)
            // a failed pending-ask recovery must not fail the session load; the next visit retries it // kilocode_change
            await syncPending().catch((err) => console.error("pending-ask recovery failed", err)) // kilocode_change - recover pending asks lost to eviction or a missed one-shot event
          })().finally(() => {
            syncingSessions.delete(sessionID)
            hydratingSessions.delete(sessionID)
          })
          syncingSessions.set(sessionID, task)
          return task
        },
      },
      // kilocode_change start - organization policy error card state
      policy: {
        error(sessionID: string) {
          return store.policy_error[sessionID]
        },
        setError(sessionID: string, error: PolicyRefusal) {
          setStore("policy_error", sessionID, error)
        },
        clearError(sessionID: string) {
          setStore(
            "policy_error",
            produce((draft) => {
              delete draft[sessionID]
            }),
          )
        },
      },
      // kilocode_change end
      bootstrap,
    }
    return result
  },
})

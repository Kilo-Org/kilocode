import { $ } from "bun"
import { expect, test } from "bun:test"
import { fixture } from "@kilocode/gateway-core/testing"
import { OpenCode, type JsonValue, type RpcClient } from "@opencode/client"
import { Agent } from "@opencode/core/agent"
import { Environment } from "@opencode/core/environment/index"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { PermissionPolicy } from "@opencode/core/permission/policy"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { Tool } from "@opencode/core/tool"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { KiloBoardRpc } from "@opencode/schema/kilocode/board"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { Location } from "@opencode/schema/location"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { AbsolutePath } from "@opencode/schema/schema"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool as ToolSchema } from "@opencode/schema/tool"
import { createRoutes } from "@opencode/server/routes"
import { Global } from "@opencode/util/global"
import { Hash } from "@opencode/util/hash"
import { Context, Effect, Fiber, Layer, References } from "effect"
import { HttpEffect, HttpRouter, HttpServer } from "effect/http"
import { access, mkdir, mkdtemp, realpath, rm, symlink, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { KiloHost } from "../src/host"
import { loadPlugins } from "./lib/plugins"

type Closable = { readonly type: string; readonly data?: Record<string, unknown> }

const boot =
  (
    body: (input: {
      readonly client: ReturnType<typeof OpenCode.make>
      readonly directory: string
    }) => Effect.Effect<void, unknown, LocationServiceMap.Service | Project.Service | Global.Service>,
  ) =>
  async () => {
    using backend = fixture()
    // Resolve the temp root once: Windows returns 8.3 short names, and the snapshot check compares real paths.
    const root = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-agent-manager-rpc-")))
    await Bun.write(path.join(root, "repo", "placeholder.txt"), "hello")
    const directory = path.join(root, "repo")
    const previous = {
      KILO_API_URL: process.env.KILO_API_URL,
      KILO_API_KEY: process.env.KILO_API_KEY,
      KILO_AGENT_MANAGER_HOST: process.env.KILO_AGENT_MANAGER_HOST,
      KILO_SWARM_WORKTREES: process.env.KILO_SWARM_WORKTREES,
      OPENCODE_CLIENT: process.env.OPENCODE_CLIENT,
    }
    // The extension is the Agent Manager host, and only a host gets the tool that calls its RPC.
    process.env.KILO_AGENT_MANAGER_HOST = "1"
    process.env.KILO_SWARM_WORKTREES = "1"
    process.env.OPENCODE_CLIENT = "vscode"
    process.env.KILO_API_URL = backend.url
    delete process.env.KILO_API_KEY
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const context = yield* Layer.build(
              createRoutes(
                {
                  password: "secret",
                  database: { path: ":memory:" },
                  models: { fetch: false },
                  fs: { filewatcher: false },
                  config: { directory: path.join(root, "global"), project: false },
                },
                () => [],
                KiloHost.overrides,
              ).pipe(Layer.provide(HttpServer.layerServices)),
            )
            const handler = Context.get(context, HttpRouter.HttpRouter)
              .asHttpEffect()
              .pipe(HttpEffect.toWebHandlerWith(context))
            const client = OpenCode.make({
              baseUrl: "http://kilo.local",
              headers: { authorization: `Basic ${btoa("opencode:secret")}` },
              fetch: Object.assign(
                async (input: string | URL | Request, init?: RequestInit) =>
                  handler(input instanceof Request ? input : new Request(input, init)),
                { preconnect: fetch.preconnect },
              ),
            })
            yield* body({ client, directory }).pipe(Effect.provide(context), Effect.orDie)
          }),
        ).pipe(Effect.provideService(References.MinimumLogLevel, "Error")),
      )
    } finally {
      Object.entries(previous).forEach(([key, value]) => {
        if (value === undefined) delete process.env[key]
        else process.env[key] = value
      })
      await rm(root, { recursive: true, force: true })
    }
  }

test(
  "the agent-manager RPC lists, replies, rejects, and publishes events through the client",
  boot(({ client, directory }) =>
    Effect.gen(function* () {
      const location = { directory }
      const session = yield* Effect.promise(() =>
        client.session.create({
          location,
          title: "Agent Manager RPC",
          permissions: [
            { action: "agent_manager", resource: "overview", effect: "allow" },
            { action: "agent_manager", resource: "prompt", effect: "allow" },
            { action: "agent_manager", resource: "local", effect: "allow" },
          ],
        }),
      )
      const sessionID = Session.ID.make(session.id)
      const ref = Location.Ref.make({ directory: AbsolutePath.make(session.location.directory) })

      const collected: Closable[] = []
      const controller = new AbortController()
      const subscription = (async () => {
        for await (const event of client.event.subscribe({ signal: controller.signal }))
          collected.push(event as Closable)
      })()
      yield* Effect.promise(() => waitFor(() => collected.some((event) => event.type === "server.connected")))
      const events = () => collected.filter((event) => event.type.startsWith("rpc.kilocode.agent-manager."))
      const rpc = client.rpc(KiloAgentManagerRpc.Definition)
      const toolContext = {
        sessionID,
        agent: Agent.ID.make("build"),
        messageID: SessionMessage.ID.make("msg_agent_manager_rpc"),
        id: ToolSchema.CallID.make("call_agent_manager_rpc"),
        tool: { call: () => Effect.die("Unexpected nested tool call") },
        progress: () => Effect.void,
      }

      yield* Effect.gen(function* () {
        const tools = yield* Tool.Service
        const agentManager = yield* retry(() =>
          tools.list().pipe(
            Effect.map((items) => items.find((item) => item.name === "agent_manager")),
            Effect.orDie,
          ),
        )

        const roundTrip = Effect.gen(function* () {
          const toolFiber = yield* agentManager.execute({ action: "list" }, toolContext).pipe(Effect.forkChild)
          const pending = yield* waitForPending(rpc, location)
          expect(pending).toHaveLength(1)
          expect(pending[0]?.operation).toBe("overview")
          // The event stream is independent of the pending list, so it can arrive after the poll.
          yield* Effect.promise(() =>
            waitFor(() =>
              events().some(
                (event) => event.type === "rpc.kilocode.agent-manager.requested" && event.data?.operation === "overview",
              ),
            ),
          )

          yield* Effect.promise(() =>
            rpc.reply(
              {
                requestID: pending[0]!.id,
                result: { operation: "overview", overview: { sections: [], ungrouped: [] } },
              },
              { location },
            ),
          )
          const result = yield* Fiber.join(toolFiber)
          expect(JSON.parse(result.output ?? "")).toMatchObject({ sections: [], ungrouped: [] })
          expect(result.output).not.toContain("action=reopen")
          expect(yield* Effect.promise(() => rpc.list({}, { location }))).toEqual([])

          const rejected = yield* agentManager
            .execute({ action: "prompt", sessionID, prompt: "hello" }, toolContext)
            .pipe(Effect.forkChild)
          const waiting = yield* waitForPending(rpc, location)
          yield* Effect.promise(() =>
            rpc.reject(
              { requestID: waiting[0]!.id, error: { code: "stale_session", message: "The target session is stale" } },
              { location },
            ),
          )
          const failure = yield* Fiber.join(rejected).pipe(Effect.flip)
          expect(failure.message).toBe("The target session is stale")

          const cancelled = yield* agentManager.execute({ action: "list" }, toolContext).pipe(Effect.forkChild)
          yield* waitForPending(rpc, location)
          yield* Fiber.interrupt(cancelled)
          yield* Effect.promise(() =>
            waitFor(() =>
              events().some(
                (event) =>
                  event.type === "rpc.kilocode.agent-manager.cancelled" && event.data?.reason === "cancelled",
              ),
            ),
          )

          const started = yield* agentManager.execute({ mode: "local", tasks: [{ prompt: "hello" }] }, toolContext)
          expect(started.output).toContain("Requested 1 Agent Manager local session")
          yield* Effect.promise(() =>
            waitFor(() =>
              events().some(
                (event) => event.type === "rpc.kilocode.agent-manager.start" && event.data?.mode === "local" && event.data.swarm === false,
              ),
            ),
          )
        })

        yield* roundTrip

        const projects = yield* Project.Service
        const global = yield* Global.Service
        const resolved = yield* projects.resolve(AbsolutePath.make(directory))
        const canonicalRoot = yield* Effect.promise(() => canonical(resolved.directory))
        const name = "removed-snapshot"
        const worktree = path.join(resolved.directory, ".kilo", "worktrees", name)
        const canonicalWorktree = path.join(canonicalRoot, ".kilo", "worktrees", name)
        const snapshot = path.join(global.data, "snapshot", resolved.id, Hash.fast(canonicalWorktree))
        yield* Effect.promise(() => mkdir(path.join(canonicalRoot, ".kilo", "worktrees"), { recursive: true }))
        yield* Effect.promise(() => mkdir(path.join(snapshot, "objects"), { recursive: true }))
        yield* Effect.promise(() => writeFile(path.join(snapshot, "objects", "pack-test.pack"), "pack"))

        expect(yield* Effect.promise(() => rpc.removeSnapshot({ worktree }, { location }))).toEqual({ removed: true })
        expect(yield* Effect.promise(() => exists(snapshot))).toBe(false)
        expect(yield* Effect.promise(() => rpc.removeSnapshot({ worktree }, { location }))).toEqual({ removed: false })
        const rejectedSnapshot = yield* Effect.tryPromise({
          try: () => rpc.removeSnapshot({ worktree: path.join(resolved.directory, "outside") }, { location }),
          catch: (error) => ({
            type:
              typeof error === "object" && error !== null && "type" in error ? String(error.type) : "unknown",
          }),
        }).pipe(Effect.flip)
        expect(rejectedSnapshot.type).toBe("invalid_worktree")
      }).pipe(Effect.provide(LocationServiceMap.Service.get(ref)))

      controller.abort()
      yield* Effect.promise(() => subscription)
      expect(events().map((event) => event.type)).toEqual(
        expect.arrayContaining([
          "rpc.kilocode.agent-manager.requested",
          "rpc.kilocode.agent-manager.cancelled",
          "rpc.kilocode.agent-manager.start",
        ]),
      )
    }),
  ),
  30_000,
)

test(
  "Code delegates across worktrees without sharing its board or notes with unrelated sessions",
  boot(({ client, directory }) =>
    Effect.gen(function* () {
      const context = yield* Effect.context<LocationServiceMap.Service>()
      const global = yield* Global.Service
      const workerDir = path.join(directory, "worker")
      const peerDir = path.join(directory, "peer")
      // Separate non-Git directories are different projects and cannot share a board.
      yield* Effect.promise(async () => {
        await $`git init -q -b main ${directory}`.quiet()
        await $`git -C ${directory} -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m init`.quiet()
        await $`git -C ${directory} worktree add -q -b worker ${workerDir}`.quiet()
        await $`git -C ${directory} worktree add -q -b peer ${peerDir}`.quiet()
      })
      const participant = Effect.fnUntraced(function* (
        dir: string,
        options: { parentID?: Session.ID; metadata?: Record<string, JsonValue>; existing?: Session.ID } = {},
        role = options.parentID ? "explore" : "code",
      ) {
        yield* loadPlugins(context, dir)
        const location = { directory: dir }
        const agent = Agent.ID.make(role)
        const session = yield* Effect.promise(() =>
          options.existing
            ? client.session.get({ sessionID: options.existing })
            : client.session.create({ location, agent, ...options }),
        )
        expect(session.location.directory).toBe(dir)
        const sessionID = Session.ID.make(session.id)
        const ref = Location.Ref.make({ directory: AbsolutePath.make(dir) })
        return yield* Effect.gen(function* () {
          const agents = yield* Agent.Service
          const info = yield* agents.get(agent)
          if (!info) throw new Error(`Missing ${agent}`)
          const tools = yield* Tool.Service
          const environment = yield* Environment.Service
          const snapshot = yield* tools.snapshot(PermissionPolicy.fromRules(info.permissions), { sessionID })
          const hooks = yield* PluginHooks.Service
          const prompt = Effect.gen(function* () {
            const system: Array<{ type: "text"; text: string }> = []
            yield* hooks.trigger("session", "context", {
              sessionID, agent, system, messages: [], options: {},
              model: { providerID: Provider.ID.make("kilo"), id: Model.ID.make("test") },
              tools: Object.fromEntries(snapshot.definitions.map((t) => [t.name, { description: t.description, input: t.inputSchema }])),
            })
            return system.map((part) => part.text).join("\n")
          })
          const run = (name: string, input: Record<string, unknown>) =>
            snapshot.execute({
              sessionID, agent, messageID: SessionMessage.ID.create(),
              call: { type: "tool-call", id: `call_${crypto.randomUUID()}`, name, input },
            }).pipe(Effect.map((result) => result.content.flatMap((p) => p.type === "text" ? [p.text] : []).join("")))
          const board = Effect.promise(() => client.rpc(KiloBoardRpc.Definition).get({ sessionID }, { location }))
          return { sessionID, prompt, run, board, environment }
        }).pipe(Effect.provide(LocationServiceMap.Service.get(ref)))
      })

      const metadata = { [KiloGatewayRpc.PLATFORM_METADATA_KEY]: "agent-manager" }
      const parent = yield* participant(directory, { metadata })
      const folder = path.join(global.data, "scratchpads", parent.sessionID)
      const initial = yield* parent.prompt
      expect(initial).toContain(`Shared scratchpad: ${folder}`)
      expect(initial).not.toMatch(/Swarm board across worktrees|## Supervise PRs/)
      const workflow = yield* parent.run("skill", { id: "swarm-worktrees" })
      expect(workflow).toContain("open the requested PR here")
      expect(workflow).toContain("instead of starting another worker")
      expect(workflow).toContain("conflict with an unrelated branch")
      expect(workflow).toContain('mode: "worktree"')
      expect(workflow).toContain("Carry the user's goal into clearly related follow-ups and worker prompts")
      expect(workflow).toMatch(/"create the PR".*"also in parallel".*gets its own PR/)
      expect(workflow).toMatch(/verified local edits.*"implement this" alone does not authorize publishing/)
      expect(workflow).toMatch(/"open PRs".*"get these PRs green".*stop at review-ready/)
      expect(workflow).toMatch(/"Get these changes merged".*only the root coordinator to merge those changes/)
      expect(workflow).toContain("explicit merge authorization for the same scope without asking again")
      expect(workflow).toContain("A readiness notice never authorizes a merge")
      expect(workflow).toMatch(/long, multi-stage work.*autonomously.*`schedule_wakeup`.*at most one per task/)
      expect(workflow).toMatch(/`cancel_wakeup`.*Skip routine supervised work/)
      expect(workflow).toContain("## Supervise PRs")
      expect(workflow).toContain("Do not forward the notification itself")
      expect(yield* Effect.promise(() => exists(folder))).toBe(false)

      const note = path.join(folder, "contracts", "wire.md")
      yield* parent.run("write", { path: note, content: "Transport contract" })
      const open = (file: string, member = parent) =>
        member.run("execute", { code: `return await tools.open_plan({path:${JSON.stringify(file)}})` })
      expect(yield* open(note)).toContain(note)
      expect(yield* parent.prompt).not.toContain("Swarm board across worktrees")
      const otherParent = yield* participant(directory, { metadata })
      expect(yield* otherParent.prompt).not.toContain(folder)
      expect((yield* otherParent.run("read", { path: note }).pipe(Effect.flip)).message).toContain("another session")
      expect((yield* otherParent.run("write", { path: note, content: "overwrite" }).pipe(Effect.flip)).message).toContain("another session")

      const notes = { ...metadata, [KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY]: parent.sessionID }
      const worker = yield* participant(workerDir, {
        metadata: { ...notes, [KiloAgentManagerRpc.SWARM_METADATA_KEY]: parent.sessionID },
      })
      const local = yield* participant(workerDir, { metadata: notes })
      const sub = yield* participant(workerDir, { parentID: worker.sessionID })
      const general = yield* participant(workerDir, { parentID: worker.sessionID }, "general")
      const solo = yield* participant(directory)
      expect((yield* solo.run("skill", { id: "swarm-worktrees" }).pipe(Effect.flip)).message).toContain("only in Agent Manager")
      for (const action of ["release", "reopen", "restart"]) {
        const error = yield* solo.run("agent_manager", { action, sessionID: worker.sessionID }).pipe(Effect.flip)
        expect(error.message).toContain("only in Agent Manager")
      }
      expect(yield* solo.prompt).not.toMatch(/swarm-worktrees|Shared scratchpad:/)
      expect(yield* worker.prompt).toContain(folder)
      expect(yield* parent.prompt).toContain("Swarm board across worktrees")
      yield* worker.run("board_post", { to: "main", type: "RESULT", body: "Ready" })
      expect((yield* parent.board).messages).toMatchObject([{ from: worker.sessionID, body: "Ready" }])
      expect(yield* local.prompt).toContain(folder)
      expect((yield* local.board).messages).toEqual([])

      // One shared decision, including for a worker joining later in another checkout.
      yield* parent.run("board_post", { to: "ALL", type: "INFO", body: "Keep API v1" })
      const peer = yield* participant(peerDir, {
        metadata: { ...notes, [KiloAgentManagerRpc.SWARM_METADATA_KEY]: parent.sessionID },
      })
      const unrelated = yield* participant(peerDir, {
        metadata: { ...metadata, [KiloAgentManagerRpc.SWARM_METADATA_KEY]: otherParent.sessionID },
      })
      expect(yield* unrelated.prompt).not.toContain("New Swarm activity")
      for (const recipient of [worker, peer]) {
        const prompt = yield* recipient.prompt
        expect(prompt).toContain('board_post({to: "ALL"')
        expect(prompt).toContain("Agent Manager notifies the parent")
        expect(prompt).toContain("New Swarm activity")
        expect(prompt).not.toContain("Keep API v1")
        expect(yield* recipient.run("board_read", {})).toContain("Keep API v1")
        expect(yield* recipient.prompt).not.toContain("New Swarm activity")
      }
      yield* peer.run("board_post", { to: "ALL", type: "INFO", body: "Use the v1 fixture" })
      for (const recipient of [parent, worker]) {
        expect(yield* recipient.prompt).toContain("New Swarm activity")
        expect(yield* recipient.run("board_read", {})).toContain("Use the v1 fixture")
      }
      expect(yield* peer.prompt).not.toContain("New Swarm activity")
      expect((yield* peer.board).messages).toMatchObject([
        { from: worker.sessionID, to: "main", body: "Ready" },
        { from: "main", to: "ALL", body: "Keep API v1" },
        { from: peer.sessionID, to: "ALL", body: "Use the v1 fixture" },
      ])
      expect((yield* local.board).messages).toEqual([])
      expect((yield* solo.board).messages).toEqual([])
      expect((yield* unrelated.board).messages).toEqual([])
      expect(yield* otherParent.prompt).not.toContain("New Swarm activity")

      // The worker is the only bridge. Native siblings share local context, not the worktree feed.
      for (const child of [sub, general]) {
        expect(yield* child.prompt).not.toMatch(/New Swarm activity|New local activity|Swarm board across worktrees/)
        expect((yield* child.board).ownerSessionID).toBe(worker.sessionID)
        expect((yield* child.board).messages).toEqual([])
      }
      const denied = yield* sub.run("board_read", { scope: "swarm" }).pipe(Effect.flip)
      expect(denied.message).toContain("not a participant")
      const fixture = { to: "ALL", type: "INFO", body: "Check parser case" }
      const ambiguous = yield* worker.run("board_post", { ...fixture, scope: null }).pipe(Effect.flip)
      expect(ambiguous.message).toContain("Two audiences")
      yield* worker.run("board_post", { ...fixture, scope: "local" })
      expect(yield* sub.prompt).toContain("New local activity")
      expect(yield* sub.run("board_read", {})).toContain("Check parser case")
      expect(yield* general.prompt).toContain("New local activity")
      expect(yield* general.run("execute", { code: 'return await tools.board_read({scope:"local"})' })).toContain("Check parser case")
      yield* sub.run("board_post", { to: "main", type: "INFO", body: "Parser case failed" })
      expect(yield* worker.prompt).toContain("New local activity")
      expect(yield* worker.run("board_read", { scope: "local" })).toContain("Parser case failed")
      expect(yield* worker.prompt).not.toContain("New local activity")
      for (const bridge of [parent, peer, worker]) {
        expect(yield* bridge.prompt).not.toMatch(/New Swarm activity|New local activity/)
        expect((yield* bridge.board).messages).toHaveLength(3)
      }
      yield* worker.run("board_post", { to: peer.sessionID, type: "INFO", body: "Use a client fallback" })
      expect(yield* peer.prompt).toContain("New Swarm activity")
      expect(yield* parent.prompt).not.toContain("New Swarm activity")
      expect((yield* sub.board).messages).toMatchObject([
        { from: "main", body: "Check parser case" },
        { from: sub.sessionID, to: "main", body: "Parser case failed" },
      ])

      const own = path.join(directory, "parent.ts")
      yield* parent.run("write", { path: own, content: "export const x = 1\n" })
      expect(yield* Effect.promise(() => Bun.file(own).text())).toContain("export const x = 1")
      const state = path.join(workerDir, ".kilo2")
      const blocked = yield* worker.run("write", { path: "agent-manager.json", content: "{}" }).pipe(
        Effect.provideService(Environment.CurrentWorkingDirectory, {
          absolute: AbsolutePath.make(state),
          environment: worker.environment,
        }),
        Effect.flip,
      )
      expect(blocked.message).toContain("Do not edit Agent Manager state directly")
      const plan = path.join(folder, "AGENTS.md")
      expect(yield* worker.run("read", { path: folder })).toContain("contracts")
      expect(yield* worker.run("read", { path: note })).toContain("Transport contract")
      expect(yield* worker.run("glob", { path: folder, pattern: "**/*.md" })).toContain("wire.md")
      expect(yield* worker.run("grep", { path: `local:${folder}`, pattern: "Transport" })).toContain("Transport contract")
      expect(yield* open(note, worker)).toContain(note)
      expect(yield* open(note, solo)).toContain("Cannot open this scratchpad document")
      expect(yield* open("\\\\server\\share\\note.md")).toContain("Cannot open a network path")
      expect(yield* open("//server/share/note.md")).toContain("Cannot open a network path")
      expect(yield* open(note, general)).toContain("parent session")
      yield* parent.run("write", { path: plan, content: "Run the smoke test" })
      yield* worker.run("write", { path: path.join(folder, "skills", "ui.md"), content: "UI checks\nDetails here" })
      const skill = path.join(folder, "skills", "epic-testing", "SKILL.md")
      yield* parent.run("write", { path: skill, content: "Epic checks\nRun the local fixture" })
      expect(yield* sub.run("read", { path: plan })).toContain("Run the smoke test")
      for (const member of [parent, worker, sub, general]) {
        const shared = yield* member.prompt
        expect(shared).toContain("Run the smoke test")
        expect(shared).toContain("UI checks")
        expect(shared).toContain("Epic checks")
        expect(shared).toContain(skill)
        expect(shared).not.toContain("Details here")
        expect(shared).not.toContain("Run the local fixture")
        expect(shared).not.toContain("Transport contract")
      }
      expect(yield* worker.run("read", { path: skill })).toContain("Run the local fixture")
      // An independent same-checkout tab gets context at its first request, without a worker assignment.
      const link = { ...metadata, [KiloAgentManagerRpc.SWARM_TAB_METADATA_KEY]: { sessionID: parent.sessionID, directory } }
      const tab = yield* participant(directory, { metadata: link })
      const first = yield* tab.prompt
      expect(first).toContain("independent chat")
      expect(first).toContain("Run the smoke test")
      expect(first).toContain(skill)
      expect(first).not.toContain("swarm-worktrees")
      expect(yield* tab.run("read", { path: note })).toContain("Transport contract")
      expect(yield* open(note, tab)).toContain(note)
      const review = path.join(folder, "review.md")
      yield* tab.run("write", { path: review, content: "Use V3" })
      expect(yield* parent.run("read", { path: review })).toContain("Use V3")
      expect(yield* tab.run("board_read", {})).toContain("Keep API v1")
      yield* tab.run("board_post", { to: "main", type: "INFO", body: "Reviewed V3" })
      expect((yield* parent.board).messages.at(-1)).toMatchObject({ from: tab.sessionID, to: "main", body: "Reviewed V3" })
      expect((yield* otherParent.board).messages).toEqual([])
      const native = yield* participant(directory, { parentID: tab.sessionID })
      expect((yield* native.board).ownerSessionID).toBe(tab.sessionID)
      expect((yield* native.board).messages).toEqual([])
      expect((yield* native.run("board_read", { scope: "swarm" }).pipe(Effect.flip)).message).toContain("not a participant")
      const misplaced = yield* participant(peerDir, { metadata: link })
      expect(yield* misplaced.prompt).not.toContain(folder)
      expect((yield* misplaced.board).messages).toEqual([])
      expect((yield* misplaced.run("read", { path: review }).pipe(Effect.flip)).message).toContain("another session")
      const resumed = yield* participant(directory, { existing: tab.sessionID })
      expect(yield* resumed.prompt).toContain(skill)
      expect((yield* resumed.board).ownerSessionID).toBe(parent.sessionID)
      const reset = yield* Effect.promise(() =>
        client.rpc(KiloBoardRpc.Definition)
          .reset({ sessionID: tab.sessionID, revision: 0 }, { location: { directory } })
          .catch((error: Error) => error.message),
      )
      expect(reset).toContain("owning session")
      expect(yield* solo.prompt).not.toContain(folder)
      expect((yield* solo.run("read", { path: note }).pipe(Effect.flip)).message).toContain("no shared scratchpad")
      expect((yield* solo.run("write", { path: plan, content: "overwrite" }).pipe(Effect.flip)).message).toContain("no shared scratchpad")
      yield* Effect.promise(() => symlink(directory, path.join(folder, "outside"), "junction"))
      const other = path.join(global.data, "scratchpads", solo.sessionID, "private.md")
      yield* Effect.promise(() => Bun.write(other, "unrelated group"))
      yield* Effect.promise(() => Bun.write(path.join(directory, "private.md"), "outside"))
      yield* Effect.promise(() => Bun.write(path.join(folder, "private.txt"), "not Markdown"))
      const outside = path.join(folder, "outside", "private.md")
      for (const file of [other, outside, path.join(folder, "private.txt")]) {
        expect(yield* open(file)).toContain("Cannot open this scratchpad document")
      }
      if (process.platform !== "win32") {
        const loop = path.join(folder, "loop.md")
        yield* Effect.promise(() => symlink(loop, loop))
        expect(yield* open(loop)).toContain("Cannot open this scratchpad document")
      }
      if (process.platform === "darwin") {
        const mixed = other.replace("scratchpads", "Scratchpads")
        expect((yield* worker.run("read", { path: mixed }).pipe(Effect.flip)).message).toContain("another session")
      }
      for (const file of [other, outside, `local:${other}`]) {
        expect((yield* worker.run("read", { path: file }).pipe(Effect.flip)).message).toContain(folder)
      }
      for (const name of ["grep", "glob"]) {
        const pattern = name === "grep" ? "unrelated" : "*.md"
        expect((yield* worker.run(name, { pattern, path: path.dirname(other) }).pipe(Effect.flip)).message).toContain(folder)
      }
      // Only glob treats these spellings as omitted. A literal lookup would follow the foreign link.
      yield* Effect.promise(() => Bun.write(path.join(workerDir, "local.md"), "worker"))
      for (const root of ["null", "undefined"]) {
        yield* Effect.promise(() => symlink(path.dirname(other), path.join(workerDir, root), "junction"))
        expect(yield* worker.run("glob", { path: root, pattern: "*.md" })).toContain("local.md")
        expect((yield* worker.run("grep", { path: root, pattern: "unrelated" }).pipe(Effect.flip)).message).toContain(folder)
      }
      for (const [from, to, original] of [[note, other, "Transport contract"], [other, note, "unrelated group"]]) {
        const patchText = `*** Begin Patch\n*** Update File: ${from}\n*** Move to: ${to}\n@@\n-${original}\n+changed\n*** End Patch`
        expect((yield* worker.run("patch", { patchText }).pipe(Effect.flip)).message).toContain(folder)
      }
      // Unknown machines use POSIX paths even when the host uses a drive letter.
      const remote = `fixture:/${path.relative(path.parse(other).root, other).split(path.sep).join("/")}`
      const failed = yield* worker.run("read", { path: remote }).pipe(Effect.flip)
      expect(failed.message).toContain(`Unable to read ${remote}`)
      const cwd = { absolute: AbsolutePath.make(path.dirname(other)), environment: worker.environment }
      for (const [name, input] of [
        ["read", { path: "private.md" }],
        ["write", { path: "private.md", content: "overwrite" }],
        ["grep", { pattern: "unrelated" }],
        ["glob", { pattern: "*.md" }],
      ] as const) {
        const error = yield* worker.run(name, input).pipe(
          Effect.provideService(Environment.CurrentWorkingDirectory, cwd),
          Effect.flip,
        )
        expect(error.message).toContain(folder)
      }
      expect(yield* Effect.promise(() => Bun.file(other).text())).toBe("unrelated group")
      const escape = path.join(folder, "outside", "other.ts")
      expect((yield* worker.run("write", { path: escape, content: "escape" }).pipe(Effect.flip)).message).toContain(folder)

      // Resolve the same worker's board and scratchpad in its new Location.
      const fresh = path.join(directory, "fresh")
      const before = yield* worker.board
      yield* Effect.promise(async () => {
        await $`git -C ${directory} worktree add -q -b fresh ${fresh}`.quiet()
        await client.session.move({ sessionID: worker.sessionID, directory: fresh })
      })
      yield* retry(() =>
        Effect.promise(async () => {
          const session = await client.session.get({ sessionID: worker.sessionID })
          if (session.location.directory === fresh) return session
        }),
      )
      const moved = yield* participant(fresh, { existing: worker.sessionID })
      expect(yield* moved.prompt).toContain(folder)
      expect(yield* moved.run("read", { path: note })).toContain("Transport contract")
      expect((yield* moved.board).messages).toEqual(before.messages)

      const rpc = client.rpc(KiloAgentManagerRpc.Definition)
      const remove = (sessionID: Session.ID) => Effect.promise(() => rpc.removeScratchpad({ sessionID }, { location: { directory } }))
      expect(yield* remove(worker.sessionID)).toEqual({ removed: false })
      expect(yield* remove(solo.sessionID)).toEqual({ removed: true })
      expect(yield* remove(parent.sessionID)).toEqual({ removed: true })
      expect(yield* tab.prompt).not.toContain(folder)
      expect((yield* tab.board).messages).toEqual([])
      expect(yield* Effect.promise(() => exists(folder))).toBe(false)
      expect((yield* moved.board).messages).toEqual([])
    }),
  ),
  30_000,
)

function retry<A>(read: () => Effect.Effect<A | undefined>) {
  return Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      const value = yield* read()
      if (value !== undefined) return value
      yield* Effect.sleep("20 millis")
    }
    return yield* Effect.die(new Error("timed out waiting for plugin registration"))
  })
}

async function waitFor(check: () => boolean) {
  for (let attempt = 0; attempt < 100; attempt++) {
    if (check()) return
    await Bun.sleep(20)
  }
  throw new Error("timed out waiting for a condition")
}

async function canonical(file: string) {
  return realpath(file)
}

async function exists(file: string) {
  return access(file).then(
    () => true,
    () => false,
  )
}

function waitForPending(
  rpc: RpcClient<typeof KiloAgentManagerRpc.Definition>,
  location: { readonly directory: string },
) {
  return Effect.gen(function* () {
    for (let attempt = 0; attempt < 100; attempt++) {
      const pending = yield* Effect.promise(() => rpc.list({}, { location }))
      if (pending.length > 0) return pending
      yield* Effect.sleep("20 millis")
    }
    return yield* Effect.die(new Error("no pending Agent Manager request"))
  })
}

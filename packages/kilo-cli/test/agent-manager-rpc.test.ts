import { $ } from "bun"
import { expect, test } from "bun:test"
import { fixture } from "@kilocode/gateway-core/testing"
import { OpenCode, type RpcClient } from "@opencode/client"
import { Agent } from "@opencode/core/agent"
import { LocationServiceMap } from "@opencode/core/location-service-map"
import { PermissionPolicy } from "@opencode/core/permission/policy"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { Project } from "@opencode/core/project"
import { Tool } from "@opencode/core/tool"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { KiloBoardRpc } from "@opencode/schema/kilocode/board"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { KiloPlanRpc } from "@opencode/schema/kilocode/plan"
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
      // Separate non-Git directories are different projects and cannot share a board.
      yield* Effect.promise(async () => {
        await $`git init -q -b main ${directory}`.quiet()
        await $`git -C ${directory} -c user.name=t -c user.email=t@t -c commit.gpgsign=false commit -q --allow-empty -m init`.quiet()
        await $`git -C ${directory} worktree add -q -b worker ${workerDir}`.quiet()
      })
      const participant = Effect.fnUntraced(function* (
        dir: string,
        options: { parentID?: Session.ID; metadata?: Record<string, string> } = {},
      ) {
        yield* loadPlugins(context, dir)
        const location = { directory: dir }
        const agent = Agent.ID.make(options.parentID ? "explore" : "code")
        const session = yield* Effect.promise(() => client.session.create({
          location, agent, ...options,
          // A worker still needs its usual read approval for the parent's external plan directory.
          permissions: [{ action: "external_directory", resource: path.join(directory, ".plans", "*").replaceAll("\\", "/"), effect: "allow" }],
        }))
        const sessionID = Session.ID.make(session.id)
        const ref = Location.Ref.make({ directory: AbsolutePath.make(dir) })
        return yield* Effect.gen(function* () {
          const agents = yield* Agent.Service
          const info = yield* agents.get(agent)
          if (!info) throw new Error(`Missing ${agent}`)
          const tools = yield* Tool.Service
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
          const run = Effect.fnUntraced(function* (name: string, input: Record<string, unknown>, caller = agent) {
            const active = caller === agent ? info : yield* agents.get(caller)
            if (!active) throw new Error(`Missing ${caller}`)
            const current = yield* tools.snapshot(PermissionPolicy.fromRules(active.permissions), { sessionID })
            return yield* current.execute({
              sessionID, agent: caller, messageID: SessionMessage.ID.create(),
              call: { type: "tool-call", id: `call_${crypto.randomUUID()}`, name, input },
            }).pipe(Effect.map((result) => result.content.flatMap((p) => p.type === "text" ? [p.text] : []).join("")))
          })
          const board = Effect.promise(() => client.rpc(KiloBoardRpc.Definition).get({ sessionID }, { location }))
          const sharedPlan = Effect.promise(() => client.rpc(KiloPlanRpc.Definition).shared({ sessionID }, { location }))
          return { sessionID, prompt, run, board, sharedPlan, tools: snapshot.definitions.map((tool) => tool.name) }
        }).pipe(Effect.provide(LocationServiceMap.Service.get(ref)))
      })

      const metadata = { [KiloGatewayRpc.PLATFORM_METADATA_KEY]: "agent-manager" }
      const parent = yield* participant(directory, { metadata })
      const folder = path.join(global.data, "scratchpads", parent.sessionID)
      expect(yield* parent.prompt).not.toMatch(/Shared scratchpad:|Swarm board across worktrees|## Supervise PRs/)
      const workflow = yield* parent.run("skill", { id: "swarm-worktrees" })
      expect(workflow).toContain("open the requested PR here")
      expect(workflow).toContain("instead of starting another worker")
      expect(workflow).toContain("conflict with an unrelated branch")
      expect(workflow).toContain('mode: "worktree"')
      expect(workflow).toContain("clearly related follow-ups and worker prompts without asking again")
      expect(workflow).toMatch(/"create the PR".*"also in parallel".*gets its own PR/)
      expect(workflow).toContain("default to verified local edits")
      expect(workflow).toContain("Only the parent may merge, with explicit user authorization")
      expect(workflow).toContain("## Supervise PRs")
      const original = path.join(directory, "plans", "launch.md")
      yield* Effect.promise(() => Bun.write(original, "# Launch details"))
      const finalize = (file: string) => parent.run("plan_exit", { path: file }, Agent.ID.make("plan"))
      expect(yield* finalize("plans/launch.md")).toContain("plans/launch.md")
      expect(yield* Effect.promise(() => exists(folder))).toBe(false)
      expect(yield* parent.sharedPlan).toBeNull()
      yield* Effect.promise(() => mkdir(folder, { recursive: true }))

      const notes = { ...metadata, [KiloAgentManagerRpc.SCRATCHPAD_METADATA_KEY]: parent.sessionID }
      const worker = yield* participant(workerDir, {
        metadata: { ...notes, [KiloAgentManagerRpc.SWARM_METADATA_KEY]: parent.sessionID },
      })
      const local = yield* participant(workerDir, { metadata: notes })
      const sameCheckout = yield* participant(directory, {
        metadata: { ...notes, [KiloAgentManagerRpc.SWARM_METADATA_KEY]: parent.sessionID },
      })
      const sub = yield* participant(workerDir, { parentID: worker.sessionID })
      const solo = yield* participant(directory)
      expect((yield* solo.run("skill", { id: "swarm-worktrees" }).pipe(Effect.flip)).message).toContain("only in Agent Manager")
      for (const action of ["release", "reopen"]) {
        const error = yield* solo.run("agent_manager", { action, sessionID: worker.sessionID }).pipe(Effect.flip)
        expect(error.message).toContain("only in Agent Manager")
      }
      expect(yield* solo.prompt).not.toContain("swarm-worktrees")
      expect(solo.tools).not.toContain("swarm_documents")
      expect(worker.tools).toContain("swarm_documents")
      expect(yield* solo.sharedPlan).toBeNull()
      expect(yield* local.sharedPlan).toBeNull()
      expect(yield* sameCheckout.sharedPlan).toBeNull()
      expect(yield* worker.sharedPlan).toEqual({ owner: parent.sessionID, path: original })
      expect(JSON.parse(yield* worker.run("swarm_documents", {}))).toEqual([{ ref: "swarm:plan", path: original }])
      const revision = path.join(directory, ".plans", "revised.md")
      yield* Effect.promise(() => Bun.write(revision, "# Revised scope"))
      yield* finalize(".plans/revised.md")
      expect(yield* worker.sharedPlan).toEqual({ owner: parent.sessionID, path: revision })
      expect(yield* worker.run("read", { path: "swarm:plan" })).toContain("Revised scope")
      expect(yield* worker.run("execute", { code: `return await tools.open_plan({path:"swarm:plan"})` })).toContain(revision)
      expect(yield* worker.prompt).toContain(folder)
      expect(yield* parent.prompt).toContain("Swarm board across worktrees")
      yield* worker.run("board_post", { to: "main", type: "RESULT", body: "Ready" })
      expect((yield* parent.board).messages).toMatchObject([{ from: worker.sessionID, body: "Ready" }])
      expect(yield* local.prompt).toContain(folder)
      expect((yield* local.board).messages).toEqual([])

      const own = path.join(directory, "parent.ts")
      yield* parent.run("write", { path: own, content: "export const x = 1\n" })
      expect(yield* Effect.promise(() => Bun.file(own).text())).toContain("export const x = 1")
      const plan = path.join(folder, "AGENTS.md")
      const note = path.join(folder, "contracts", "wire.md")
      yield* parent.run("write", { path: note, content: "Transport contract" })
      expect(yield* worker.run("read", { path: "swarm:notes/contracts/wire.md" })).toContain("Transport contract")
      expect(yield* worker.run("execute", { code: `return await tools.open_plan({path:${JSON.stringify(note)}})` })).toContain(note)
      expect(yield* worker.run("swarm_documents", {})).toContain("swarm:notes/contracts/wire.md")
      yield* parent.run("write", { path: plan, content: "Run the smoke test" })
      yield* worker.run("write", { path: path.join(folder, "skills", "ui.md"), content: "UI checks\nDetails here" })
      expect(yield* sub.run("read", { path: plan })).toContain("Run the smoke test")
      const shared = yield* worker.prompt
      expect(shared).toContain("Run the smoke test")
      expect(shared).toContain("UI checks")
      expect(shared).not.toContain("Details here")
      expect(shared).not.toContain("Transport contract")
      expect(shared).not.toContain("Revised scope")
      expect(yield* solo.prompt).not.toContain(folder)
      expect((yield* solo.run("read", { path: note }).pipe(Effect.flip)).message).toContain("no shared scratchpad")
      expect((yield* solo.run("write", { path: plan, content: "overwrite" }).pipe(Effect.flip)).message).toContain("no shared scratchpad")
      yield* Effect.promise(() => symlink(directory, path.join(folder, "outside"), "junction"))
      const other = path.join(global.data, "scratchpads", solo.sessionID, "private.md")
      yield* Effect.promise(() => Bun.write(other, "unrelated group"))
      yield* Effect.promise(() => Bun.write(path.join(folder, "private.txt"), "not Markdown"))
      const rejected = [
        "swarm:notes/outside/plans/launch.md",
        `swarm:notes/../${solo.sessionID}/private.md`,
        other,
        original,
        path.join(folder, "private.txt"),
      ]
      for (const file of rejected) {
        const code = `return await tools.open_plan({path:${JSON.stringify(file)}})`
        expect(yield* worker.run("execute", { code })).toContain("Shared document unavailable")
      }
      expect((yield* worker.run("read", { path: other }).pipe(Effect.flip)).message).toContain("another session")
      yield* Effect.promise(() => rm(path.dirname(revision), { recursive: true }))
      yield* Effect.promise(() => Bun.write(path.join(directory, "plans", "revised.md"), "different file"))
      yield* Effect.promise(() => symlink(path.join(directory, "plans"), path.dirname(revision), "junction"))
      expect(yield* worker.sharedPlan).toBeNull()
      expect((yield* worker.run("read", { path: "swarm:plan" }).pipe(Effect.flip)).message).toContain("unavailable")
      const escape = path.join(folder, "outside", "other.ts")
      expect((yield* worker.run("write", { path: escape, content: "escape" }).pipe(Effect.flip)).message).toContain(folder)

      const rpc = client.rpc(KiloAgentManagerRpc.Definition)
      const remove = (sessionID: Session.ID) => Effect.promise(() => rpc.removeScratchpad({ sessionID }, { location: { directory } }))
      expect(yield* remove(worker.sessionID)).toEqual({ removed: false })
      expect(yield* remove(solo.sessionID)).toEqual({ removed: true })
      expect(yield* remove(parent.sessionID)).toEqual({ removed: true })
      expect(yield* Effect.promise(() => exists(folder))).toBe(false)
      expect((yield* worker.board).messages).toEqual([])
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

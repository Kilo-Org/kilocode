import { Effect } from "effect"
import { mkdir, rm } from "fs/promises"
import path from "path"
import { parse as parseJsonc } from "jsonc-parser"
import { KiloMemory } from "@kilocode/kilo-memory/effect"
import { MemoryPaths } from "@kilocode/kilo-memory/effect/paths"
import { Database } from "@opencode-ai/core/database/database"
import { BoardStore } from "../../../src/kilocode/board/store"
import producer from "../../../../kilo-gateway/test/fixtures/permission-policy-v1.json"
import { pollWithTimeout } from "../../lib/effect"
import { array, check, isRecord, object, stable } from "../../server/httpapi-exercise/assertions"
import { request } from "../../server/httpapi-exercise/backend"
import { http, route } from "../../server/httpapi-exercise/dsl"
import { exerciseDatabasePath } from "../../server/httpapi-exercise/environment"
import type { Scenario, ScenarioContext } from "../../server/httpapi-exercise/types"
import { anacondaDesktopScenarios } from "../anaconda-desktop/httpapi-exercise-scenarios"
import { profilePath, profile } from "../fixture/client-context"

function directory(ctx: ScenarioContext) {
  if (!ctx.directory) throw new Error("scenario needs a project directory")
  return ctx.directory
}

function file(ctx: ScenarioContext, name: string, content: string) {
  const target = path.join(directory(ctx), name)
  return Effect.promise(async () => {
    await mkdir(path.dirname(target), { recursive: true })
    await Bun.write(target, content)
    return target
  })
}

const skill = async (dir: string) => {
  await Bun.write(
    path.join(dir, ".kilo/skill/httpapi-remove/SKILL.md"),
    "---\nname: httpapi-remove\ndescription: HTTP API removal fixture.\n---\n# HTTP API remove\n",
  )
  await Bun.write(path.join(dir, ".kilo/skill/httpapi-remove/KEEP.txt"), "synthetic sentinel\n")
}

const agent = async (dir: string) => {
  await Bun.write(
    path.join(dir, ".kilo/agent/httpapi-remove.md"),
    "---\ndescription: HTTP API remove\n---\nRemove me.\n",
  )
}

const MARKETPLACE_MCP_ID = "httpapi-marketplace"

// Seed a project config that already contains the marketplace MCP so the remove scenario
// exercises the real deletion path instead of the missing-entry short circuit.
const marketplaceMcp = async (dir: string) => {
  await mkdir(path.join(dir, ".kilo"), { recursive: true })
  await Bun.write(
    path.join(dir, ".kilo", "kilo.jsonc"),
    JSON.stringify({ mcp: { [MARKETPLACE_MCP_ID]: { type: "local", command: ["npx", "server"] } } }, null, 2),
  )
}

async function projectMcp(dir: string, id: string) {
  for (const name of ["kilo.jsonc", "kilo.json"]) {
    const file = Bun.file(path.join(dir, ".kilo", name))
    if (await file.exists()) return !!(parseJsonc(await file.text())?.mcp ?? {})[id]
  }
  const root = Bun.file(path.join(dir, "opencode.json"))
  if (await root.exists()) return !!(parseJsonc(await root.text())?.mcp ?? {})[id]
  return false
}

const duplicates = async (dir: string) => {
  for (const name of ["kilo.jsonc", "opencode.jsonc"]) {
    await Bun.write(
      path.join(dir, ".kilo", name),
      JSON.stringify({
        default_agent: "httpapi-duplicate",
        agent: {
          "httpapi-duplicate": { description: `Duplicate in ${name}` },
          keep: { description: "Keep this agent" },
        },
      }),
    )
  }
}

const command = async (dir: string) => {
  await Bun.write(
    path.join(dir, ".kilo/command/httpapi-remove.md"),
    "---\ndescription: HTTP API command remove\nmodel: anthropic/claude-sonnet-4-6\nvariant: high\n---\nRun command.\n",
  )
}

function memory(ctx: ScenarioContext) {
  const dir = directory(ctx)
  return MemoryPaths.root({ ctx: { directory: dir, worktree: dir } })
}

function enable(ctx: ScenarioContext) {
  const dir = directory(ctx)
  return Effect.promise(() => KiloMemory.enable({ ctx: { directory: dir, worktree: dir } }))
}

function board(ctx: ScenarioContext) {
  return Effect.gen(function* () {
    const root = yield* ctx.session({ title: "Board owner" })
    const child = yield* ctx.session({ title: "Board reviewer", parentID: root.id })
    const message = yield* ctx.message(child.id, { text: "Review the changes and report on the board." })
    const first = yield* BoardStore.post({
      sessionID: child.id,
      messageID: message.info.id,
      callID: "board-start",
      to: "ALL",
      type: "INFO",
      body: "Review started",
    })
    const last = yield* BoardStore.post({
      sessionID: child.id,
      messageID: message.info.id,
      callID: "board-result",
      to: "main",
      type: "RESULT",
      body: "Review complete",
      reply_to: first.id,
    })
    return { root, child, first, last, transcript: yield* ctx.messages(child.id) }
  }).pipe(Effect.provide(Database.layerFromPath(exerciseDatabasePath)), Effect.orDie)
}

function managedApproval(ctx: ScenarioContext) {
  return Effect.gen(function* () {
    const org = producer.enabled_empty.organization_id
    const token = "httpapi-managed-permission"
    const revision = producer.layered.revision
    yield* Effect.acquireRelease(
      Effect.sync(() => {
        const server = Bun.serve({
          hostname: "127.0.0.1",
          port: 0,
          fetch(req) {
            if (req.headers.get("authorization") !== `Bearer ${token}`) return new Response(null, { status: 401 })
            const url = new URL(req.url)
            const pathname = url.pathname
            if (pathname + url.search === profilePath)
              return profile("oauth/httpapi-managed-permission", [{ id: org, managed: true }])
            if (pathname === `/api/v1/organizations/${org}/models`) return Response.json({ data: [] })
            if (pathname !== `/api/organizations/${org}/policy/permission`) return new Response(null, { status: 404 })
            return Response.json(
              { ...producer.enabled_empty, revision, policy: { client_configuration: { disable_auto_approve: true } } },
              { headers: { etag: '"httpapi-managed-policy"' } },
            )
          },
        })
        const env = { KILO_API_URL: server.url.origin, KILO_API_KEY: token, KILO_ORG_ID: org }
        const prior = Object.keys(env).map((key) => [key, process.env[key]] as const)
        Object.assign(process.env, env)
        return { server, prior }
      }),
      ({ server, prior }) =>
        Effect.promise(async () => {
          for (const [key, value] of prior) {
            if (value === undefined) delete process.env[key]
            else process.env[key] = value
          }
          await server.stop(true)
        }),
    )
    const session = yield* ctx.session({ title: "Managed approval" })
    const target = path.join(directory(ctx), "managed-approval.txt")
    yield* ctx.llmTool("write", { filePath: target, content: "approved\n" })
    yield* ctx.llmText("Fixture finished.")
    const sent = yield* request("POST", {
      path: route("/session/{sessionID}/prompt_async", { sessionID: session.id }),
      headers: ctx.headers(),
      body: {
        agent: "code",
        model: { providerID: "test", modelID: "test-model" },
        parts: [{ type: "text", text: "Apply the fixture edit." }],
      },
    })
    check(sent.status === 204, `managed prompt should start asynchronously: ${sent.text}`)
    const pending = request("GET", { path: "/permission", headers: ctx.headers() }).pipe(
      Effect.map(({ body }) => {
        array(body)
        return body.find(
          (item): item is { id: string; managed: unknown } =>
            isRecord(item) && typeof item.id === "string" && item.sessionID === session.id && "managed" in item,
        )
      }),
    )
    const ask = yield* pollWithTimeout(
      pending,
      "managed edit never became visible in the permission list",
      "10 seconds",
    )
    check(stable(ask.managed) === stable({ revision }), "pending edit should carry the managed revision")
    return { ask, pending, target }
  }).pipe(Effect.orDie)
}

export const kiloScenarios: Scenario[] = [
  ...anacondaDesktopScenarios,
  http.protected.get("/background-process", "backgroundProcess.list").json(200, array),
  http.protected
    .get("/background-process/{processID}", "backgroundProcess.get")
    .at((ctx) => ({
      path: route("/background-process/{processID}", { processID: "bgp_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .status(404),
  http.protected
    .get("/background-process/{processID}/logs", "backgroundProcess.logs")
    .at((ctx) => ({
      path: route("/background-process/{processID}/logs", { processID: "bgp_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .status(404),
  http.protected
    .post("/background-process/{processID}/stop", "backgroundProcess.stop")
    .at((ctx) => ({
      path: route("/background-process/{processID}/stop", { processID: "bgp_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .status(404),
  http.protected
    .post("/background-process/{processID}/restart", "backgroundProcess.restart")
    .at((ctx) => ({
      path: route("/background-process/{processID}/restart", { processID: "bgp_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .status(404),
  http.protected
    .post("/background-process/session/{sessionID}/stop", "backgroundProcess.stopSession")
    .at((ctx) => ({
      path: route("/background-process/session/{sessionID}/stop", { sessionID: "ses_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => check(body === true, "session process stop should return true")),
  http.protected.get("/config/warnings", "config.warnings").json(200, array),
  http.protected.get("/config/effective", "config.effective").json(200, object),
  http.protected.get("/config/model-state", "config.modelState").json(200, object),
  http.protected
    .patch("/config/model-state", "config.modelStateUpdate")
    .at((ctx) => ({ path: "/config/model-state", headers: ctx.headers(), body: { favorite: [] } }))
    .json(200, object),
  http.protected.get("/config/overlay", "config.overlay").json(200, object),
  http.protected
    .patch("/config/overlay", "config.overlayUpdate")
    .mutating()
    .at((ctx) => ({ path: "/config/overlay", headers: ctx.headers(), body: { scope: "project", set: {} } }))
    .json(200, object),
  http.protected.get("/config/rules", "config.rules").json(200, object),
  http.protected
    .put("/config/rules", "config.rulesUpdate")
    .mutating()
    .at((ctx) => ({ path: "/config/rules", headers: ctx.headers(), body: { content: "Use small changes." } }))
    .json(200, object),
  http.protected
    .put("/auth/{providerID}", "auth.set")
    .mutating()
    .at((ctx) => ({
      path: route("/auth/{providerID}", { providerID: "openai" }),
      headers: ctx.headers(),
      body: { type: "api", key: "sk-httpapi-test" },
    }))
    .json(200, (body) => check(body === true, "provider auth set should return true")),
  http.protected
    .post("/mcp", "mcp.add")
    .mutating()
    .at((ctx) => ({
      path: "/mcp",
      headers: ctx.headers(),
      body: { name: "httpapi-mcp", config: { type: "remote", url: "https://mcp.example.test" } },
    }))
    .json(200, object),
  http.protected
    .post("/mcp", "mcp.add")
    .mutating()
    .at((ctx) => ({
      path: "/mcp",
      headers: ctx.headers(),
      body: { name: "httpapi-mcp", config: { type: "remote", url: "https://mcp-edit.example.test" } },
    }))
    .json(200, object),
  // MCP Apps experimental endpoints are gated behind experimentalMcpApps; the exerciser runs with the
  // flag off, so both routes return 404 before touching any MCP client.
  http.protected
    .post("/experimental/resource/read", "mcp.readResource")
    .at((ctx) => ({
      path: "/experimental/resource/read",
      headers: ctx.headers(),
      body: { server: "httpapi-missing", uri: "ui://httpapi/missing" },
    }))
    .status(404),
  http.protected
    .post("/experimental/mcp/call-tool", "mcp.callTool")
    .at((ctx) => ({
      path: "/experimental/mcp/call-tool",
      headers: ctx.headers(),
      body: { server: "httpapi-missing", name: "noop", arguments: {} },
    }))
    .status(404),
  http.protected.get("/config/sources", "config.sources").json(200, object),
  http.protected.get("/tui/config", "tui.config.get").json(200, object),
  http.protected.get("/tui/keybinds", "tui.keybind.list").json(200, object),
  http.protected
    .patch("/tui/config", "tui.config.update")
    .mutating()
    .at((ctx) => ({ path: "/tui/config?scope=project", headers: ctx.headers(), body: { theme: "nord" } }))
    .json(200, object),
  http.protected
    .post("/agent-builder/preview", "agent.builder.preview")
    .at((ctx) => ({
      path: "/agent-builder/preview",
      headers: ctx.headers(),
      body: { id: "httpapi-agent", scope: "project", mode: "subagent", prompt: "Review changes." },
    }))
    .json(200, object),
  http.protected
    .put("/agent-builder/{id}", "agent.builder.save")
    .mutating()
    .at((ctx) => ({
      path: route("/agent-builder/{id}", { id: "httpapi-agent" }),
      headers: ctx.headers(),
      body: { id: "httpapi-agent", scope: "project", mode: "subagent", prompt: "Review changes." },
    }))
    .json(200, object),
  http.protected
    .get("/experimental/worktree/diff", "worktree.diff")
    .inProject({ git: true })
    .at((ctx) => ({ path: "/experimental/worktree/diff?base=HEAD", headers: ctx.headers() }))
    .json(200, array),
  http.protected
    .get("/experimental/worktree/diff/summary", "worktree.diffSummary")
    .inProject({ git: true })
    .at((ctx) => ({ path: "/experimental/worktree/diff/summary?base=HEAD", headers: ctx.headers() }))
    .json(200, array),
  http.protected
    .get("/experimental/worktree/diff/file", "worktree.diffFile")
    .inProject({ git: true })
    .at((ctx) => ({
      path: `/experimental/worktree/diff/file?${new URLSearchParams({ base: "HEAD", file: "missing.txt" })}`,
      headers: ctx.headers(),
    }))
    .json(200, (body) => check(body === null, "missing worktree diff detail should return null")),
  http.protected.get("/indexing/status", "indexing.status").json(200, object),
  http.protected.get("/indexing/models", "indexing.models").json(200, object),
  http.protected.get("/indexing/warnings", "indexing.warnings").json(200, array),
  http.protected
    .put("/indexing/consent", "indexing.consent")
    .mutating()
    .at((ctx) => ({ path: "/indexing/consent", headers: ctx.headers(), body: { enabled: false } }))
    .json(200, object),
  http.protected.get("/memory/status", "memory.status").json(200, (body) => {
    object(body)
    object(body.state)
    object(body.index)
    check(body.state.enabled === false, "memory should start disabled")
    check(body.state.autoConsolidate === true, "memory auto-save should be configured on by default")
    check(body.index.estimatedTokens === 0, "missing memory should report zero tokens")
  }),
  http.protected
    .post("/memory/enable", "memory.enable")
    .mutating()
    .json(200, (body) => {
      object(body)
      object(body.state)
      object(body.index)
      check(body.state.enabled === true, "enable should turn memory on")
      check(typeof body.index.text === "string", "enable should return index text")
    }),
  http.protected
    .post("/memory/configure", "memory.configure")
    .mutating()
    .seeded(enable)
    .at((ctx) => ({
      path: "/memory/configure",
      headers: ctx.headers(),
      body: { autoConsolidate: false },
    }))
    .json(200, (body) => {
      object(body)
      object(body.state)
      check(body.state.enabled === true, "configure should preserve enabled state")
      check(body.state.autoConsolidate === false, "configure should update auto-save")
    }),
  http.protected
    .post("/memory/rebuild", "memory.rebuild")
    .mutating()
    .seeded(enable)
    .json(200, (body) => {
      object(body)
      object(body.state)
      object(body.index)
      check(body.state.enabled === true, "rebuild should preserve enabled state")
    }),
  http.protected
    .post("/memory/remember", "memory.remember")
    .mutating()
    .seeded(enable)
    .at((ctx) => ({
      path: "/memory/remember",
      headers: ctx.headers(),
      body: { key: "httpapi_memory", text: "Use the HTTP API memory scenario as a stable test fact." },
    }))
    .json(200, (body) => {
      object(body)
      object(body.index)
      check(body.operationCount === 1, "remember should apply one operation")
      check(String(body.index.text).includes("httpapi_memory"), "remember should update the index")
    }),
  http.protected
    .post("/memory/correct", "memory.correct")
    .mutating()
    .seeded(enable)
    .at((ctx) => ({
      path: "/memory/correct",
      headers: ctx.headers(),
      body: { key: "httpapi_correction", text: "Prefer correction memory when a prior fact is wrong." },
    }))
    .json(200, (body) => {
      object(body)
      object(body.index)
      check(body.operationCount === 1, "correction should apply one operation")
      check(String(body.index.text).includes("httpapi_correction"), "correction should update the index")
    }),
  http.protected
    .post("/memory/forget", "memory.forget")
    .mutating()
    .seeded((ctx) =>
      Effect.gen(function* () {
        const root = memory(ctx)
        yield* enable(ctx)
        yield* Effect.promise(() =>
          KiloMemory.apply({
            root,
            ops: [{ action: "add", key: "httpapi_forget", text: "This fact should be removed by the route." }],
          }),
        )
        return root
      }),
    )
    .at((ctx) => ({ path: "/memory/forget", headers: ctx.headers(), body: { query: "httpapi_forget" } }))
    .json(200, (body) => {
      object(body)
      object(body.index)
      check(body.removed === 1, "forget should remove one matching line")
      check(!String(body.index.text).includes("httpapi_forget"), "forget should rebuild without the removed fact")
    }),
  http.protected
    .post("/memory/purge", "memory.purge")
    .mutating()
    .seeded(enable)
    .at((ctx) => ({
      path: "/memory/purge",
      headers: ctx.headers(),
      body: { confirm: true },
    }))
    .json(200, (body) => {
      object(body)
      check(body.purged === true, "purge should remove the memory root")
    }),
  http.protected
    .get("/memory/show", "memory.show")
    .seeded((ctx) =>
      Effect.gen(function* () {
        yield* enable(ctx)
        yield* Effect.promise(() =>
          KiloMemory.apply({
            root: memory(ctx),
            ops: [{ action: "add", key: "httpapi_show", text: "Show should expose persisted memory." }],
          }),
        )
      }),
    )
    .json(200, (body) => {
      object(body)
      object(body.sources)
      check(String(body.index).includes("httpapi_show"), "show should include generated index")
      check(String(body.items).includes("httpapi_show"), "show should include generated items")
      check(String(body.sources.project).includes("httpapi_show"), "show should include source memory")
    }),
  http.protected
    .post("/memory/disable", "memory.disable")
    .mutating()
    .seeded(enable)
    .json(200, (body) => {
      object(body)
      object(body.state)
      check(body.state.enabled === false, "disable should turn memory off")
    }),
  http.protected.get("/kilo/profile", "kilo.profile").probe({ path: "/path" }).status(401),
  http.protected.get("/kilo/auth-status", "kilo.authStatus").json(200, (body) => {
    object(body)
    check(body.authenticated === false, "Kilo auth status should report signed out")
    check(body.type === undefined, "Kilo auth status should not expose a credential type while signed out")
  }),
  http.protected.get("/kilo/modes", "kilo.modes").json(200, (body) => {
    object(body)
    array(body.modes)
  }),
  http.protected
    .post("/kilo/fim", "kilo.fim")
    .at((ctx) => ({ path: "/kilo/fim", headers: ctx.headers(), body: { prefix: "const value = ", suffix: "\n" } }))
    .status(401),
  http.protected
    .post("/kilo/audio/transcriptions", "kilo.audio.transcriptions")
    .at((ctx) => ({
      path: "/kilo/audio/transcriptions",
      headers: ctx.headers(),
      body: { model: "whisper-1", input_audio: { data: "", format: "wav" } },
    }))
    .status(401),
  http.protected.get("/kilo/notifications", "kilo.notifications").json(200, array),
  http.protected.get("/kilo/models/images", "kilo.models.images").probe({ path: "/path" }).status(401),
  http.protected.get("/kilo/models/transcriptions", "kilo.models.transcriptions").probe({ path: "/path" }).status(401),
  http.protected
    .post("/kilo/organization", "kilo.organization.set")
    .at((ctx) => ({ path: "/kilo/organization", headers: ctx.headers(), body: { organizationId: null } }))
    .status(401),
  http.protected.get("/kilo/cloud-sessions", "kilo.cloudSessions").probe({ path: "/path" }).status(401),
  http.protected
    .get("/kilo/cloud/session/{id}", "kilo.cloud.session.get")
    .probe({ path: "/path" })
    .at((ctx) => ({ path: route("/kilo/cloud/session/{id}", { id: "httpapi-missing" }), headers: ctx.headers() }))
    .status(401),
  http.protected
    .post("/kilo/cloud/session/import", "kilo.cloud.session.import")
    .at((ctx) => ({ path: "/kilo/cloud/session/import", headers: ctx.headers(), body: { sessionId: "missing" } }))
    .status(401),
  http.protected
    .get("/cloud-agent/event", "cloudAgent.systemEvents")
    .at((ctx) => ({ path: "/cloud-agent/event", headers: ctx.headers() }))
    .status(400, (_ctx, result) =>
      Effect.sync(() => {
        check(result.text.includes("hosted attachment"), "system events without a hosted attachment should be rejected")
      }),
    ),
  http.protected.get("/kilocode/session-host/provider", "sessionHost.providers").json(200, (body) => {
    object(body)
    array(body.providers)
  }),
  http.protected
    .get("/kilocode/session-host/session", "sessionHost.list")
    .at((ctx) => ({ path: "/kilocode/session-host/session", headers: ctx.headers() }))
    .json(200, (body) => {
      object(body)
      array(body.items)
    }),
  http.protected
    .post("/kilocode/session-host/session", "sessionHost.start")
    .at((ctx) => ({
      path: "/kilocode/session-host/session",
      headers: ctx.headers(),
      body: {
        repository: { type: "github", repo: "owner/repo" },
        prompt: "hello",
        agent: { mode: "build", model: "test/fake" },
      },
    }))
    .status(401),
  http.protected
    .get("/kilocode/session-host/session/{providerID}/{sessionID}", "sessionHost.get")
    .at((ctx) => ({
      path: route("/kilocode/session-host/session/{providerID}/{sessionID}", {
        providerID: "kilo-cloud",
        sessionID: "ses_00000000000000000000000001",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .get("/kilocode/session-host/session/{providerID}/{sessionID}/message", "sessionHost.transcript")
    .at((ctx) => ({
      path: route("/kilocode/session-host/session/{providerID}/{sessionID}/message", {
        providerID: "kilo-cloud",
        sessionID: "ses_00000000000000000000000001",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .post("/kilocode/session-host/session/{providerID}/{sessionID}/attach", "sessionHost.attach")
    .at((ctx) => ({
      path: route("/kilocode/session-host/session/{providerID}/{sessionID}/attach", {
        providerID: "kilo-cloud",
        sessionID: "ses_00000000000000000000000001",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .delete("/kilocode/session-host/attachment/{attachmentID}", "sessionHost.detach")
    .at((ctx) => ({
      path: route("/kilocode/session-host/attachment/{attachmentID}", {
        attachmentID: "wrk_att_0000000000000000000000000Z",
      }),
      headers: ctx.headers(),
    }))
    .status(404),
  http.protected
    .get("/kilocode/session-host/workspace", "sessionHost.listWorkspaces")
    .probe({ path: "/kilocode/session-host/workspace?limit=0" })
    .at((ctx) => ({ path: "/kilocode/session-host/workspace", headers: ctx.headers() }))
    .status(401),
  http.protected
    .get("/kilocode/session-host/workspace/profiles", "sessionHost.listWorkspaceProfiles")
    .probe({ path: "/path" })
    .status(401),
  // A shared attachment selector must not route the catalog to a hosted session.
  http.protected
    .get("/kilocode/session-host/workspace/repositories", "sessionHost.listWorkspaceRepositories")
    .probe({ path: "/kilocode/session-host/workspace/repositories" })
    .at((ctx) => ({
      path: "/kilocode/session-host/workspace/repositories?organizationID=22222222-2222-4222-8222-222222222222&primaryRepo=owner%2Frepo&page=1",
      headers: ctx.headers({ "x-kilo-workspace": "wrk_att_0000000000000000000000000Z" }),
    }))
    .status(401),
  http.protected
    .get("/kilocode/session-host/workspace/repositories/catalog", "sessionHost.listWorkspaceRepositoryCatalog")
    .probe({ path: "/kilocode/session-host/workspace/repositories/catalog?personal=false" })
    .at((ctx) => ({
      path: "/kilocode/session-host/workspace/repositories/catalog?personal=true",
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .post(
      "/kilocode/session-host/workspace/profiles/personal-default",
      "sessionHost.setWorkspacePersonalDefaultProfile",
    )
    .at((ctx) => ({
      path: "/kilocode/session-host/workspace/profiles/personal-default",
      headers: ctx.headers(),
      body: { id: "33333333-3333-4333-8333-333333333333" },
    }))
    .status(401),
  http.protected
    .delete(
      "/kilocode/session-host/workspace/profiles/personal-default/{profileID}",
      "sessionHost.clearWorkspacePersonalDefaultProfile",
    )
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/profiles/personal-default/{profileID}", {
        profileID: "33333333-3333-4333-8333-333333333333",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .post("/kilocode/session-host/workspace", "sessionHost.createWorkspace")
    .at((ctx) => ({
      path: "/kilocode/session-host/workspace",
      headers: ctx.headers(),
      body: {
        repository: { type: "github", repo: "owner/repo" },
        profile: { id: "33333333-3333-4333-8333-333333333333" },
        prompt: "hello",
        agent: { mode: "build", model: "test/fake" },
        operationKey: "11111111-1111-4111-8111-111111111111",
        messageID: "msg_00000000000000000000000002",
      },
    }))
    .status(401),
  http.protected
    .post("/kilocode/session-host/workspace/continue", "sessionHost.continueWorkspace")
    .at((ctx) => ({
      path: "/kilocode/session-host/workspace/continue",
      headers: ctx.headers(),
      body: {
        operationKey: "11111111-1111-4111-8111-111111111111",
        directory: "/tmp/example",
        sessionIDs: ["ses_00000000000000000000000001"],
        activeSessionID: "ses_00000000000000000000000001",
      },
    }))
    .status(401),
  http.protected
    .get("/kilocode/session-host/workspace/{providerID}/{workspaceID}", "sessionHost.getWorkspace")
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}", {
        providerID: "kilo-cloud",
        workspaceID: "worktree_00000000-0000-4000-8000-000000000001",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .delete("/kilocode/session-host/workspace/{providerID}/{workspaceID}", "sessionHost.deleteWorkspace")
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}", {
        providerID: "kilo-cloud",
        workspaceID: "worktree_00000000-0000-4000-8000-000000000001",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .get("/kilocode/session-host/workspace/{providerID}/{workspaceID}/status", "sessionHost.getWorkspaceStatus")
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/status", {
        providerID: "kilo-cloud",
        workspaceID: "httpapi-missing",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .get(
      "/kilocode/session-host/workspace/{providerID}/{workspaceID}/pull-request",
      "sessionHost.getWorkspacePullRequest",
    )
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/pull-request", {
        providerID: "kilo-cloud",
        workspaceID: "worktree_00000000-0000-4000-8000-000000000001",
      }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      object(body)
      object(body.id)
      check(body.id.providerID === "kilo-cloud", "PR read should preserve the provider identity")
      check(
        body.id.workspaceID === "worktree_00000000-0000-4000-8000-000000000001",
        "PR read should preserve the workspace identity",
      )
      check(body.state === "signed_out", "PR read should distinguish missing local credentials from no PR")
      check(body.pullRequest === null, "signed-out PR read should contain an explicit nullable projection")
      check(body.refresh === undefined, "passive PR read must not request a refresh")
    }),
  http.protected
    .post(
      "/kilocode/session-host/workspace/{providerID}/{workspaceID}/pull-request/refresh",
      "sessionHost.refreshWorkspacePullRequest",
    )
    .mutating()
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/pull-request/refresh", {
        providerID: "kilo-cloud",
        workspaceID: "worktree_00000000-0000-4000-8000-000000000001",
      }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      object(body)
      object(body.id)
      check(body.id.providerID === "kilo-cloud", "PR refresh should preserve the provider identity")
      check(
        body.id.workspaceID === "worktree_00000000-0000-4000-8000-000000000001",
        "PR refresh should preserve the workspace identity",
      )
      check(body.state === "signed_out", "bodyless PR refresh should distinguish missing credentials from no PR")
      check(body.pullRequest === null, "signed-out PR refresh should contain an explicit nullable projection")
      check(body.refresh === undefined, "signed-out PR refresh must not fabricate an upstream refresh outcome")
    }),
  http.protected
    .get("/kilocode/session-host/workspace/{providerID}/{workspaceID}/changes", "sessionHost.getWorkspaceChanges")
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/changes", {
        providerID: "kilo-cloud",
        workspaceID: "httpapi-missing",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .post(
      "/kilocode/session-host/workspace/{providerID}/{workspaceID}/changes/refresh",
      "sessionHost.refreshWorkspaceChanges",
    )
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/changes/refresh", {
        providerID: "kilo-cloud",
        workspaceID: "httpapi-missing",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .get(
      "/kilocode/session-host/workspace/{providerID}/{workspaceID}/changes/file",
      "sessionHost.getWorkspaceChangeFile",
    )
    .at((ctx) => ({
      path:
        route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/changes/file", {
          providerID: "kilo-cloud",
          workspaceID: "httpapi-missing",
        }) + "?path=src%2Findex.ts&expectedRevision=1",
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .get(
      "/kilocode/session-host/workspace/{providerID}/{workspaceID}/pull-request-diff",
      "sessionHost.getWorkspacePullRequestDiff",
    )
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/pull-request-diff", {
        providerID: "kilo-cloud",
        workspaceID: "httpapi-missing",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .get(
      "/kilocode/session-host/workspace/{providerID}/{workspaceID}/pull-request-diff/file",
      "sessionHost.getWorkspacePullRequestDiffFile",
    )
    .at((ctx) => ({
      path:
        route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/pull-request-diff/file", {
          providerID: "kilo-cloud",
          workspaceID: "httpapi-missing",
        }) +
        "?path=src%2Findex.ts&expectedHeadSha=" +
        "a".repeat(40),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .get("/kilocode/session-host/workspace/{providerID}/{workspaceID}/session", "sessionHost.listWorkspaceSessions")
    .probe({
      path:
        route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/session", {
          providerID: "kilo-cloud",
          workspaceID: "httpapi-missing",
        }) + "?limit=0",
    })
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/session", {
        providerID: "kilo-cloud",
        workspaceID: "httpapi-missing",
      }),
      headers: ctx.headers(),
    }))
    .status(401),
  http.protected
    .post("/kilocode/session-host/workspace/{providerID}/{workspaceID}/session", "sessionHost.startWorkspaceSession")
    .at((ctx) => ({
      path: route("/kilocode/session-host/workspace/{providerID}/{workspaceID}/session", {
        providerID: "kilo-cloud",
        workspaceID: "worktree_00000000-0000-4000-8000-000000000001",
      }),
      headers: ctx.headers(),
      body: {
        prompt: "hello",
        agent: { mode: "build", model: "test/fake" },
        operationKey: "22222222-2222-4222-8222-222222222222",
        messageID: "msg_00000000000000000000000003",
      },
    }))
    .status(401),
  http.protected.get("/network", "network.list").json(200, array),
  http.protected
    .post("/network/{requestID}/reply", "network.reply")
    .at((ctx) => ({
      path: route("/network/{requestID}/reply", { requestID: "que_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => check(body === true, "missing network reply should remain a no-op success")),
  http.protected
    .post("/network/{requestID}/reject", "network.reject")
    .at((ctx) => ({
      path: route("/network/{requestID}/reject", { requestID: "que_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => check(body === true, "missing network reject should remain a no-op success")),
  http.protected.get("/sandbox/support", "sandbox.support").json(200, (body) => {
    object(body)
    check(typeof body.available === "boolean", "sandbox support should report backend availability")
  }),
  http.protected
    .get("/session/{sessionID}/sandbox", "sandbox.status")
    .seeded((ctx) => ctx.session({ title: "Sandbox status" }))
    .at((ctx) => ({
      path: route("/session/{sessionID}/sandbox", { sessionID: ctx.state.id }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      object(body)
      check(typeof body.enabled === "boolean", "sandbox status should report enabled state")
      check(typeof body.available === "boolean", "sandbox status should report backend availability")
      check(typeof body.version === "number", "sandbox status should report its revision")
    }),
  http.protected
    .post("/session/{sessionID}/sandbox/toggle", "sandbox.toggle")
    .mutating()
    .seeded((ctx) => ctx.session({ title: "Sandbox toggle" }))
    .at((ctx) => ({
      path: route("/session/{sessionID}/sandbox/toggle", { sessionID: ctx.state.id }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      object(body)
      check(typeof body.enabled === "boolean", "sandbox toggle should report enabled state")
      check(typeof body.available === "boolean", "sandbox toggle should report backend availability")
      check(typeof body.version === "number", "sandbox toggle should report its revision")
    }),
  http.protected.get("/remote/status", "remote.status").json(200, (body) => {
    object(body)
    check(body.enabled === false && body.connected === false, "remote should start disabled")
  }),
  http.protected.post("/remote/disable", "remote.disable").json(200, (body) => {
    object(body)
    check(body.enabled === false && body.connected === false, "remote disable should report disconnected state")
  }),
  http.protected
    .post("/remote/enable", "remote.enable")
    .probe({ path: "/path" })
    .json(200, (body) => {
      object(body)
      check(body.enabled === false && body.connected === false, "disabled ingest should keep remote disconnected")
    }),
  http.protected.get("/suggestion", "suggestion.list").json(200, array),
  http.protected
    .post("/suggestion/{requestID}/accept", "suggestion.accept")
    .at((ctx) => ({
      path: route("/suggestion/{requestID}/accept", { requestID: "sug_httpapi_missing" }),
      headers: ctx.headers(),
      body: { index: 0 },
    }))
    .status(404),
  http.protected
    .post("/suggestion/{requestID}/dismiss", "suggestion.dismiss")
    .at((ctx) => ({
      path: route("/suggestion/{requestID}/dismiss", { requestID: "sug_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .status(404),
  http.protected
    .post("/commit-message", "commitMessage.generate")
    .at((ctx) => ({ path: "/commit-message", headers: ctx.headers(), body: {} }))
    .status(400),
  http.protected
    .post("/commit-message", "commitMessage.generate")
    .at((ctx) => ({ path: "/commit-message", headers: ctx.headers(), body: { path: directory(ctx) } }))
    .json(422, (body) => {
      object(body)
      check(
        body.message === "No changes found to generate a commit message for",
        "no changes should surface a real 422 message, not a masked 500",
      )
    }),
  http.protected
    .post("/session/{sessionID}/branch-name", "branchName.generate")
    .at((ctx) => ({
      path: route("/session/{sessionID}/branch-name", { sessionID: "ses_httpapi_missing" }),
      headers: ctx.headers(),
      body: {},
    }))
    .status(400),
  http.protected
    .post("/enhance-prompt", "enhancePrompt.enhance")
    .at((ctx) => ({ path: "/enhance-prompt", headers: ctx.headers(), body: { text: "" } }))
    .status(400),
  http.protected
    .post("/kilocode/session/{sessionID}/resume", "kilocode.resumeSession")
    .seeded((ctx) => ctx.session({ title: "Empty resume" }))
    .at((ctx) => ({
      path: route("/kilocode/session/{sessionID}/resume", { sessionID: ctx.state.id }),
      headers: ctx.headers(),
      body: { messageID: "msg_httpapi_missing" },
    }))
    .status(400),
  http.protected
    .post("/kilocode/session/{sessionID}/drain", "kilocode.drainSession")
    .seeded((ctx) => ctx.session({ title: "Empty drain" }))
    .at((ctx) => ({
      path: route("/kilocode/session/{sessionID}/drain", { sessionID: ctx.state.id }),
      headers: ctx.headers(),
      body: { token: "httpapi-drain" },
    }))
    .json(200, (body) => check(body === true, "an empty session should drain")),
  http.protected
    .post("/kilocode/session/{sessionID}/drain", "kilocode.drainSession.invalid")
    .seeded((ctx) => ctx.session({ title: "Invalid drain token" }))
    .at((ctx) => ({
      path: route("/kilocode/session/{sessionID}/drain", { sessionID: ctx.state.id }),
      headers: ctx.headers(),
      body: { token: "" },
    }))
    .status(400),
  http.protected
    .get("/kilocode/session/{sessionID}/board", "kilocode.sessionBoard")
    .probe({ path: "/kilocode/session/ses_httpapi_missing/board" })
    .seeded(board)
    .at((ctx) => ({
      path: `${route("/kilocode/session/{sessionID}/board", { sessionID: ctx.state.child.id })}?limit=1`,
      headers: ctx.headers(),
    }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        check(
          stable(body) ===
            stable({
              ownerSessionID: ctx.state.root.id,
              revision: 2,
              messages: [ctx.state.last],
              cursor: ctx.state.last.id,
              hasMore: true,
            }),
          "child board should return the owner, newest post, and pagination cursor",
        )
        const older = yield* request("GET", {
          path: `${route("/kilocode/session/{sessionID}/board", { sessionID: ctx.state.root.id })}?before=${ctx.state.last.id}&limit=1`,
          headers: ctx.headers(),
        })
        check(older.status === 200, "older board page should succeed")
        check(
          stable(older.body) ===
            stable({
              ownerSessionID: ctx.state.root.id,
              revision: 2,
              messages: [ctx.state.first],
              hasMore: false,
            }),
          "before should return the older post without changing the board revision",
        )
        check(
          stable(yield* ctx.messages(ctx.state.child.id)) === stable(ctx.state.transcript),
          "observing the board should not change the conversation",
        )
      }),
    ),
  http.protected
    .post("/kilocode/session/{sessionID}/board/reset", "kilocode.resetSessionBoard")
    .probe({ path: "/kilocode/session/ses_httpapi_missing/board/reset", body: { revision: 0 } })
    .mutating()
    .seeded((ctx) =>
      Effect.gen(function* () {
        const state = yield* board(ctx)
        const path = route("/kilocode/session/{sessionID}/board", { sessionID: state.root.id })
        const stale = yield* request("POST", {
          path: `${path}/reset`,
          headers: ctx.headers(),
          body: { revision: 0 },
        })
        check(stale.status === 409, "reset should reject a stale board revision")
        const current = yield* request("GET", { path, headers: ctx.headers() })
        check(current.status === 200, "board should remain readable after a stale reset")
        object(current.body)
        check(current.body.revision === 2, "stale reset should preserve the board revision")
        check(
          stable(current.body.messages) === stable([state.first, state.last]),
          "stale reset should preserve visible posts",
        )
        return { ...state, revision: current.body.revision }
      }),
    )
    .at((ctx) => ({
      path: route("/kilocode/session/{sessionID}/board/reset", { sessionID: ctx.state.root.id }),
      headers: ctx.headers(),
      body: { revision: ctx.state.revision },
    }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        check(
          stable(body) ===
            stable({
              ownerSessionID: ctx.state.root.id,
              revision: ctx.state.revision,
              messages: [],
              hasMore: false,
            }),
          "reset should return an empty board without rewinding its revision",
        )
        const current = yield* request("GET", {
          path: route("/kilocode/session/{sessionID}/board", { sessionID: ctx.state.child.id }),
          headers: ctx.headers(),
        })
        check(current.status === 200 && stable(current.body) === stable(body), "reset should persist for child viewers")
        check(
          (yield* ctx.sessionGet(ctx.state.child.id))?.parentID === ctx.state.root.id,
          "reset should preserve the session family",
        )
        check(
          stable(yield* ctx.messages(ctx.state.child.id)) === stable(ctx.state.transcript),
          "reset should preserve the conversation",
        )
      }),
    ),
  http.protected
    .get("/session/{sessionID}/model-usage", "kilocode.sessionModelUsage")
    .seeded((ctx) => ctx.session({ title: "Model usage" }))
    .at((ctx) => ({
      path: route("/session/{sessionID}/model-usage", { sessionID: ctx.state.id }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      object(body)
      array(body.models)
      object(body.totals)
      check(body.models.length === 0, "a new session should have no model usage")
    }),
  http.protected.get("/kilocode/agent-usage/summary", "agentUsage.summary").json(200, (body) => {
    array(body)
    for (const item of body) {
      object(item)
      check(typeof item.agent === "string", "summary row should include an agent")
      check(typeof item.runs === "number", "summary row should include a run count")
      check(typeof item.cost === "number", "summary row should include direct cost")
      check(typeof item.activeMs === "number", "summary row should include active time")
    }
  }),
  http.protected
    .get("/kilocode/agent-usage/runs", "agentUsage.runs")
    .at((ctx) => ({ path: "/kilocode/agent-usage/runs?limit=1", headers: ctx.headers() }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        object(body)
        array(body.items)
        check(
          body.next === undefined || typeof body.next === "string",
          "runs page should return an optional opaque next cursor",
        )
        const invalid = yield* request("GET", {
          path: "/kilocode/agent-usage/runs?cursor=not-a-cursor",
          headers: ctx.headers(),
        })
        check(invalid.status === 400, "a malformed cursor should be rejected with 400")
      }),
    ),
  http.protected
    .get("/kilocode/background-jobs", "kilocode.backgroundJobs")
    .at((ctx) => ({
      path: "/kilocode/background-jobs?sessionID=ses_httpapi_missing",
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      array(body)
      for (const item of body) {
        object(item)
        check(typeof item.id === "string", "background job should include an id")
        check(typeof item.status === "string", "background job should include a status")
      }
    }),
  http.protected
    .get("/kilocode/wakeups", "kilocode.wakeups")
    .at((ctx) => ({
      path: "/kilocode/wakeups",
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      array(body)
      for (const item of body) {
        object(item)
        check(typeof item.sessionID === "string", "wakeup should include a session id")
        check(typeof item.pending === "number" && item.pending > 0, "wakeup should include a positive pending count")
      }
    }),
  http.protected
    .get("/kilocode/retention", "kilocode.retention.status")
    .at((ctx) => ({
      path: "/kilocode/retention",
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      object(body)
      object(body.policy)
      check(typeof body.policy.enabled === "boolean", "retention status should include the enabled flag")
      check(
        typeof body.policy.maxAgeDays === "number" &&
          Number.isInteger(body.policy.maxAgeDays) &&
          body.policy.maxAgeDays >= 1,
        "retention status should include a whole-day retention window",
      )
      if (body.last !== undefined) {
        object(body.last)
        check(typeof body.last.at === "number", "last run should include a timestamp")
        check(typeof body.last.deleted === "number", "last run should include a deleted count")
        check(typeof body.last.skippedActive === "number", "last run should include a skipped-active count")
      }
    }),
  http.protected
    .post("/kilocode/retention/run", "kilocode.retention.run")
    .mutating()
    .at((ctx) => ({
      path: "/kilocode/retention/run",
      headers: ctx.headers(),
      body: { force: true },
    }))
    .json(200, (body) => {
      object(body)
      object(body.policy)
      check(typeof body.policy.enabled === "boolean", "retention run should echo the policy")
      if (body.last !== undefined) {
        object(body.last)
        check(typeof body.last.scanned === "number", "run result should include a scanned count")
        check(typeof body.last.failed === "number", "run result should include a failed count")
        check(typeof body.last.durationMs === "number", "run result should include a duration")
      }
    }),
  http.protected
    .post("/kilocode/retention/cancel", "kilocode.retention.cancel")
    .mutating()
    .at((ctx) => ({
      path: "/kilocode/retention/cancel",
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      object(body)
      check(typeof body.requested === "boolean", "retention cancel should report whether a pass was running")
    }),
  http.protected
    .post("/kilocode/background-jobs/{jobID}/cancel", "kilocode.backgroundJob.cancel")
    .at((ctx) => ({
      path: route("/kilocode/background-jobs/{jobID}/cancel", { jobID: "job_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .status(404),
  http.protected
    .post("/kilocode/background-jobs/{jobID}/promote", "kilocode.backgroundJob.promote")
    .at((ctx) => ({
      path: route("/kilocode/background-jobs/{jobID}/promote", { jobID: "job_httpapi_missing" }),
      headers: ctx.headers(),
    }))
    .status(404),
  http.protected
    .post("/kilocode/heap/snapshot", "kilocode.heap.snapshot")
    .mutating()
    .jsonEffect(200, (body) =>
      Effect.gen(function* () {
        check(typeof body === "string", "heap snapshot should return its file path")
        yield* Effect.promise(() => rm(body, { force: true }))
      }),
    ),
  http.protected
    .post("/kilocode/snapshot/prepare", "kilocode.snapshot.prepare")
    .mutating()
    .inProject({ git: true })
    .at((ctx) => ({
      path: `/kilocode/snapshot/prepare?directory=${encodeURIComponent(directory(ctx))}`,
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      object(body)
      check(typeof body.prepared === "boolean", "snapshot preparation should report whether it prepared")
      check(typeof body.durationMs === "number", "snapshot preparation should report its duration")
    }),
  http.protected
    .post("/kilocode/snapshot/remove", "kilocode.removeSnapshot")
    .mutating()
    .inProject({ git: true })
    .seeded((ctx) =>
      Effect.gen(function* () {
        const worktree = path.join(directory(ctx), ".kilo", "worktrees", "api-snapshot-remove")
        yield* Effect.promise(() => mkdir(worktree, { recursive: true }))
        yield* Effect.promise(() => rm(worktree, { recursive: true, force: true }))
        return worktree
      }),
    )
    .at((ctx) => ({
      path: `/kilocode/snapshot/remove?directory=${encodeURIComponent(directory(ctx))}`,
      headers: ctx.headers(),
      body: { worktree: ctx.state },
    }))
    .status(401),
  http.protected
    .post("/kilocode/worktree/teardown", "kilocode.teardownWorktree")
    .mutating()
    .inProject({ git: true })
    .at((ctx) => ({
      path: `/kilocode/worktree/teardown?directory=${encodeURIComponent(directory(ctx))}`,
      headers: ctx.headers(),
      body: { worktree: path.join(directory(ctx), ".kilo", "worktrees", "api-worktree-teardown") },
    }))
    .status(401),
  http.protected
    .get("/kilocode/command/files", "kilocode.commandFiles")
    .inProject({ git: true, init: command })
    .json(200, (body, ctx) => {
      array(body)
      const item = body.find((item) => isRecord(item) && item.name === "httpapi-remove")
      object(item)
      check(item.description === "HTTP API command remove", "command file should include description")
      check(
        item.location === path.join(directory(ctx), ".kilo/command/httpapi-remove.md"),
        "command file should include location",
      )
      check(item.editable === true, "command file should be editable")
      check(item.builtin === false, "command file should not be builtin")
      check(item.model === "anthropic/claude-sonnet-4-6", "command file should include model metadata")
      check(item.variant === "high", "command file should include variant metadata")
      check(
        typeof item.content === "string" && item.content.includes("Run command."),
        "command file should include content",
      )
    }),
  http.protected
    .post("/kilocode/command/remove", "kilocode.removeCommand")
    .inProject({ git: true, init: command })
    .mutating()
    .preserveDatabase()
    .at((ctx) => ({
      path: "/kilocode/command/remove",
      headers: ctx.headers(),
      body: { location: path.join(directory(ctx), ".kilo/command/httpapi-remove.md") },
    }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        check(body === true, "command removal should return true")
        const location = path.join(directory(ctx), ".kilo/command/httpapi-remove.md")
        check(!(yield* Effect.promise(() => Bun.file(location).exists())), "removed command should not remain on disk")
      }),
    ),
  http.protected
    .post("/kilocode/skill/remove", "kilocode.removeSkill")
    .inProject({ git: true, init: skill })
    .mutating()
    .preserveDatabase()
    .at((ctx) => ({
      path: "/kilocode/skill/remove",
      headers: ctx.headers(),
      body: { location: path.join(directory(ctx), ".kilo/skill/httpapi-remove/SKILL.md") },
    }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        check(body === true, "skill removal should return true")
        const location = path.join(directory(ctx), ".kilo/skill/httpapi-remove/SKILL.md")
        const sentinel = path.join(directory(ctx), ".kilo/skill/httpapi-remove/KEEP.txt")
        check(!(yield* Effect.promise(() => Bun.file(location).exists())), "removed skill should not remain on disk")
        check(yield* Effect.promise(() => Bun.file(sentinel).exists()), "skill removal should preserve sibling files")
      }),
    ),
  http.protected
    .post("/kilocode/agent/remove", "kilocode.removeAgent")
    .inProject({ git: true, init: agent })
    .mutating()
    .at((ctx) => ({ path: "/kilocode/agent/remove", headers: ctx.headers(), body: { name: "httpapi-remove" } }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        check(body === true, "agent removal should return true")
        const location = path.join(directory(ctx), ".kilo/agent/httpapi-remove.md")
        check(!(yield* Effect.promise(() => Bun.file(location).exists())), "removed agent should not remain on disk")
      }),
    ),
  http.protected
    .get("/kilocode/provider-usage", "kilocode.providerUsage.get")
    .inProject({ git: true })
    .json(200, (body) => {
      object(body)
      array(body.items)
    }),
  http.protected
    .post("/kilocode/provider-usage/refresh", "kilocode.providerUsage.refresh")
    .inProject({ git: true })
    .json(200, (body) => {
      object(body)
      array(body.items)
    }),
  http.protected
    .post("/kilocode/agent/remove", "kilocode.removeAgent.duplicates")
    .inProject({ git: true, init: duplicates })
    .mutating()
    .at((ctx) => ({ path: "/kilocode/agent/remove", headers: ctx.headers(), body: { name: "httpapi-duplicate" } }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        check(body === true, "duplicate agent removal should return true")
        for (const name of ["kilo.jsonc", "opencode.jsonc"]) {
          const cfg = yield* Effect.promise(() => Bun.file(path.join(directory(ctx), ".kilo", name)).json())
          check(!cfg.agent["httpapi-duplicate"], `removed agent should not remain in ${name}`)
          check(cfg.agent.keep.description === "Keep this agent", `unrelated agent should remain in ${name}`)
          check(cfg.default_agent === undefined, `removed default agent should not remain in ${name}`)
        }
      }),
    ),
  http.protected
    .post("/kilocode/agent/remove", "kilocode.removeAgent")
    .at((ctx) => ({ path: "/kilocode/agent/remove", headers: ctx.headers(), body: { name: "httpapi-missing" } }))
    .json(400, (body) => {
      object(body)
      check(body.message === "agent not found", "agent removal should preserve the backend error message")
    }),
  http.protected.get("/kilocode/marketplace", "kilocode.marketplace.list").json(200, (body) => {
    object(body)
    // The catalog fetch degrades to an empty list on failure, so only the shape is asserted.
    array(body.items)
    object(body.installed)
  }),
  http.protected
    .post("/kilocode/marketplace/install", "kilocode.marketplace.install")
    .inProject({ git: true })
    .mutating()
    .at((ctx) => ({
      path: "/kilocode/marketplace/install",
      headers: ctx.headers(),
      body: {
        target: "project",
        item: {
          type: "mcp",
          id: MARKETPLACE_MCP_ID,
          name: "HTTP API Marketplace",
          description: "HTTP API marketplace fixture",
          category: "development",
          url: "https://example.com",
          content: JSON.stringify({ command: "npx", args: ["server"] }),
        },
      },
    }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        object(body)
        check(body.success === true, "marketplace install should succeed")
        const written = yield* Effect.promise(() => projectMcp(directory(ctx), MARKETPLACE_MCP_ID))
        check(written, "installed MCP should be written to the project config")
      }),
    ),
  http.protected
    .post("/kilocode/marketplace/remove", "kilocode.marketplace.remove")
    .inProject({ git: true, init: marketplaceMcp })
    .mutating()
    .at((ctx) => ({
      path: "/kilocode/marketplace/remove",
      headers: ctx.headers(),
      body: { scope: "project", item: { id: MARKETPLACE_MCP_ID, type: "mcp" } },
    }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        object(body)
        check(body.success === true, "marketplace remove should succeed")
        const present = yield* Effect.promise(() => projectMcp(directory(ctx), MARKETPLACE_MCP_ID))
        check(!present, "removed MCP should be gone from the project config")
      }),
    ),
  http.protected
    .post("/kilocode/session-import/project", "kilocode.sessionImport.project")
    .mutating()
    .at((ctx) => ({
      path: "/kilocode/session-import/project",
      headers: ctx.headers(),
      body: {
        id: "prj_httpapi_import",
        worktree: directory(ctx),
        timeCreated: 0,
        timeUpdated: 0,
        sandboxes: [],
      },
    }))
    .json(200, (body) => {
      object(body)
      check(body.ok === true && typeof body.id === "string", "project import should return the resolved project")
    }),
  http.protected
    .post("/kilocode/session-import/session", "kilocode.sessionImport.session")
    .mutating()
    .seeded((ctx) => ctx.project())
    .at((ctx) => ({
      path: "/kilocode/session-import/session",
      headers: ctx.headers(),
      body: {
        id: "ses_httpapi_import",
        projectID: ctx.state.id,
        slug: "httpapi-import",
        directory: directory(ctx),
        title: "HTTP API import",
        version: "httpapi",
        timeCreated: 0,
        timeUpdated: 0,
      },
    }))
    .json(200, (body) => {
      object(body)
      check(body.ok === true && body.id === "ses_httpapi_import", "session import should return imported ID")
    }),
  http.protected
    .post("/kilocode/session-import/message", "kilocode.sessionImport.message")
    .mutating()
    .seeded((ctx) => ctx.session({ title: "Import message" }))
    .at((ctx) => ({
      path: "/kilocode/session-import/message",
      headers: ctx.headers(),
      body: {
        id: "msg_httpapi_import",
        sessionID: ctx.state.id,
        timeCreated: 0,
        data: {
          role: "user",
          time: { created: 0 },
          agent: "code",
          model: { providerID: "test", modelID: "test" },
        },
      },
    }))
    .json(200, (body) => {
      object(body)
      check(body.ok === true && body.id === "msg_httpapi_import", "message import should return imported ID")
    }),
  http.protected
    .post("/kilocode/session-import/part", "kilocode.sessionImport.part")
    .mutating()
    .seeded((ctx) =>
      Effect.gen(function* () {
        const session = yield* ctx.session({ title: "Import part" })
        const message = yield* ctx.message(session.id)
        return { session, message }
      }),
    )
    .at((ctx) => ({
      path: "/kilocode/session-import/part",
      headers: ctx.headers(),
      body: {
        id: "prt_httpapi_import",
        messageID: ctx.state.message.info.id,
        sessionID: ctx.state.session.id,
        timeCreated: 0,
        data: { type: "text", text: "imported part" },
      },
    }))
    .json(200, (body) => {
      object(body)
      check(body.ok === true && body.id === "prt_httpapi_import", "part import should return imported ID")
    }),
  // The exerciser runs against a throwaway project directory with no Claude Code
  // or Codex transcripts on the host, so migration correctly finds nothing to do.
  // That is the no-op contract; the import itself is covered by
  // test/kilocode/session-resume-integration.test.ts, which can redirect the
  // harness discovery roots.
  http.protected
    .post("/kilocode/migrate/sessions", "kilocode.migrate.sessions")
    .withLlm()
    .mutating()
    .at((ctx) => ({ path: "/kilocode/migrate/sessions", headers: ctx.headers(), body: {} }))
    .json(200, (body) => {
      object(body)
      array(body.sessions)
      check(body.sessions.length === 0, "migration should find no sources in a throwaway project")
      check(body.migrated === 0, "migration should report nothing migrated")
      check(body.skipped === 0, "migration should report nothing skipped")
      array(body.dropped)
    }),
  http.protected
    .post("/kilocode/migrate/sessions", "kilocode.migrate.sessions.missing")
    .withLlm()
    .at((ctx) => ({
      path: "/kilocode/migrate/sessions",
      headers: ctx.headers(),
      body: { ids: ["11111111-1111-4111-8111-111111111111"] },
    }))
    .json(422, (body) => {
      object(body)
      check(
        typeof body.message === "string" && body.message.includes("No Claude Code or OpenAI Codex session found"),
        "requesting an unknown source ID should report a user-actionable failure",
      )
    }),
  http.protected
    .post("/kilocode/migrate/sessions/discover", "kilocode.migrate.discover")
    .at((ctx) => ({ path: "/kilocode/migrate/sessions/discover", headers: ctx.headers(), body: {} }))
    .json(200, (body) => {
      object(body)
      array(body.sessions)
      array(body.dropped)
    }),
  http.protected.get("/permission/policy", "permission.policy.personal").json(200, (body) => {
    check(
      stable(body) === stable({ status: "personal" }),
      "policy should report personal scope without an organization",
    )
  }),
  http.protected
    .get("/session/{sessionID}/visibility", "session.visibility.personal")
    .seeded((ctx) => ctx.session({ title: "Personal visibility" }))
    .at((ctx) => ({
      path: route("/session/{sessionID}/visibility", { sessionID: ctx.state.id }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      check(stable(body) === stable({ status: "visible" }), "a new personal session should display dollar values")
    }),
  http.protected
    .get("/kilocode/session-visibility/cloud/{sessionID}", "session.visibility.cloud.signedOut")
    .at((ctx) => ({
      path: route("/kilocode/session-visibility/cloud/{sessionID}", { sessionID: "ses_httpapi_cloud" }),
      headers: ctx.headers(),
    }))
    .json(200, (body) => {
      check(stable(body) === stable({ status: "unavailable" }), "unverified Cloud session scope must fail closed")
    }),
  http.protected
    .post("/permission/{requestID}/reply", "permission.reply.managed")
    .inProject({
      config: {
        enabled_providers: ["test"],
        permission: { edit: "ask" },
        agent: { title: { disable: true } },
        snapshot: false,
        formatter: false,
        lsp: false,
      },
    })
    .withLlm()
    .seeded(managedApproval)
    .at((ctx) => ({
      path: route("/permission/{requestID}/reply", { requestID: ctx.state.ask.id }),
      headers: ctx.headers(),
      body: { reply: "once" },
    }))
    .jsonEffect(200, (body, ctx) =>
      Effect.gen(function* () {
        check(body === false, "automatic approval must report refusal rather than success")
        const path = route("/permission/{requestID}/reply", { requestID: ctx.state.ask.id })
        const permanent = yield* request("POST", {
          path,
          headers: ctx.headers(),
          body: { reply: "always", interactive: true },
        })
        check(permanent.status === 200 && permanent.body === false, "permanent approval must report refusal")
        check(
          stable(yield* ctx.state.pending) === stable(ctx.state.ask),
          "refused edit must remain pending with its capability",
        )
        check(
          !(yield* Effect.promise(() => Bun.file(ctx.state.target).exists())),
          "refused approval must not write the file",
        )
        const approved = yield* request("POST", {
          path,
          headers: ctx.headers(),
          body: { reply: "once", interactive: true },
        })
        check(approved.status === 200 && approved.body === true, "interactive one-time approval must report success")
        yield* pollWithTimeout(
          Effect.promise(async () => {
            const file = Bun.file(ctx.state.target)
            return ((await file.exists()) && (await file.text()) === "approved\n") || undefined
          }),
          "one-time approval did not write the expected content",
          "10 seconds",
        ).pipe(Effect.orDie)
      }),
    ),
  http.protected
    .post("/permission/{requestID}/always-rules", "permission.saveAlwaysRules")
    .at((ctx) => ({
      path: route("/permission/{requestID}/always-rules", { requestID: "per_httpapi_missing" }),
      headers: ctx.headers(),
      body: {},
    }))
    .status(404),
  http.protected
    .post("/permission/allow-everything", "permission.allowEverything")
    .mutating()
    .seeded((ctx) => ctx.session({ title: "Allow everything" }))
    .at((ctx) => ({
      path: "/permission/allow-everything",
      headers: ctx.headers(),
      body: { enable: true, sessionID: ctx.state.id },
    }))
    .status(401),
  http.protected
    .post("/session/viewed", "session.viewed")
    .at((ctx) => ({
      path: "/session/viewed",
      headers: ctx.headers(),
      body: {
        viewer: { id: "11111111-1111-4111-8111-111111111111", active: true },
        attached: [],
        visible: [],
      },
    }))
    .json(200, (body) => check(body === true, "session viewed should return true")),
  http.protected
    .post("/session/viewed", "session.viewed")
    .at((ctx) => ({ path: "/session/viewed", headers: ctx.headers(), body: { attached: [], visible: [] } }))
    .status(400),
  http.protected
    .post("/session/viewed", "session.viewed")
    .at((ctx) => ({
      path: "/session/viewed",
      headers: ctx.headers(),
      body: {
        viewer: { id: "not-a-uuid", active: true },
        attached: [],
        visible: [],
      },
    }))
    .status(400),
  http.protected
    .post("/session/viewed", "session.viewed")
    .at((ctx) => ({
      path: "/session/viewed",
      headers: ctx.headers(),
      body: {
        viewer: { id: "11111111-1111-4111-8111-111111111111", active: true },
        attached: ["ses_" + "x".repeat(231)],
        visible: [],
      },
    }))
    .status(400),
  http.protected
    .post("/session/viewed", "session.viewed")
    .at((ctx) => ({
      path: "/session/viewed",
      headers: ctx.headers(),
      body: {
        viewer: { id: "11111111-1111-4111-8111-111111111111", active: true },
        attached: Array.from({ length: 1001 }, () => "ses_1"),
        visible: [],
      },
    }))
    .status(400),
  http.protected
    .post("/telemetry/capture", "telemetry.capture")
    .at((ctx) => ({
      path: "/telemetry/capture",
      headers: ctx.headers(),
      body: { event: "httpapi_exercise", properties: { source: "httpapi" } },
    }))
    .json(200, (body) => check(body === true, "telemetry capture should return true")),
  http.protected
    .post("/telemetry/setEnabled", "telemetry.setEnabled")
    .mutating()
    .at((ctx) => ({ path: "/telemetry/setEnabled", headers: ctx.headers(), body: { enabled: true } }))
    .json(200, (body) => check(body === true, "telemetry enabled update should return true")),
  http.protected.get("/telemetry/level", "telemetry.level").json(200, (body) => {
    object(body)
    check(typeof body.enabled === "boolean", "telemetry level should be boolean")
  }),
  http.protected
    .post("/telemetry/level", "telemetry.setLevel")
    .mutating()
    .at((ctx) => ({ path: "/telemetry/level", headers: ctx.headers(), body: { enabled: false } }))
    .json(200, (body) => {
      object(body)
      check(body.enabled === false, "telemetry level should be off")
    }),
  http.protected
    .post("/instance/reload", "instance.reload")
    .skipValidAuthProbe()
    .mutating()
    .seeded((ctx) => ctx.session({ title: "Reload" }))
    .at((ctx) => ({
      path: `/instance/reload?directory=${encodeURIComponent(directory(ctx))}`,
      headers: ctx.headers(),
      body: {},
    }))
    .json(200, (body) => check(body === true, "instance reload should return true")),
]

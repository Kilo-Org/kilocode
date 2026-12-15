import type { Context } from "@opencode/plugin/effect/plugin"
import { define } from "@opencode/plugin/effect/plugin"
import { Agent } from "@opencode/schema/agent"
import { KiloAgentManagerRpc } from "@opencode/schema/kilocode/agent-manager"
import { KiloBoardRpc } from "@opencode/schema/kilocode/board"
import { AbsolutePath } from "@opencode/schema/schema"
import { SessionID } from "@opencode/schema/session-id"
import { Skill } from "@opencode/schema/skill"
import { Tool } from "@opencode/schema/tool"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { Effect, Ref, Schema, type Scope } from "effect"
import COORDINATION from "./coordination.txt"
import { swarmDescription, swarmSession, swarmWorktreesEnabled } from "./enabled"
import { guard } from "./guard"
import { installPermission } from "./permission"
import { createService, type Emit } from "./service"
import { Scratchpad } from "./scratchpad"
import { SnapshotCleanup } from "./snapshot"
import { makeTools, type Runtime } from "./tool"

const worktreeSkill = Schema.is(Schema.Struct({ id: Schema.Literal("swarm-worktrees") }))

/**
 * The Agent Manager RPC is answered by the VS Code extension. A session without that host must not advertise the tool,
 * because a call would wait for the RPC until it times out and fails. The models tool reads the local catalog, so it
 * stays registered in every client.
 */
export const register = Effect.fn("AgentManager.register")(function* (
  ctx: Pick<Context, "tool" | "skill">,
  tools: ReturnType<typeof makeTools>,
) {
  const host = process.env.KILO_AGENT_MANAGER_HOST === "1"
  yield* ctx.tool.transform((editor) => {
    if (host) editor.add(tools.agentManager)
    editor.add(tools.models)
  })
  if (!host || !tools.swarm) return
  yield* ctx.skill.transform((editor) =>
    editor.add(
      Skill.Info.make({
        id: Skill.ID.make("swarm-worktrees"),
        name: Skill.Name.make("swarm-worktrees"),
        // The global skill list is shared with the sidebar. Advertise this in session-specific delegation instead.
        autoinvoke: false,
        description: swarmDescription,
        path: AbsolutePath.make("/builtin/swarm-worktrees.md"),
        content: COORDINATION,
      }),
    ),
  )
})

// The Agent Manager plugin: the `kilocode.agent-manager` RPC that the VS Code extension answers, the two model-facing
// tools that ask it, the state-file guard on the mutation tools, and the side-effect permission hardening.
export const KiloAgentManagerPlugin = define<FSUtil.Service | Global.Service | Scope.Scope>({
  id: "kilocode.agent-manager",
  effect: Effect.fn("KiloAgentManagerPlugin")(function* (ctx) {
    const fs = yield* FSUtil.Service
    const global = yield* Global.Service
    const emit = yield* Ref.make<Emit | undefined>(undefined)
    const manager = yield* createService({
      requested: (request) =>
        Ref.get(emit).pipe(
          Effect.flatMap((current) =>
            current ? current.requested(request) : Effect.die(new Error("Agent Manager RPC is not registered")),
          ),
        ),
      cancelled: (event) =>
        Ref.get(emit).pipe(
          Effect.flatMap((current) =>
            current ? current.cancelled(event) : Effect.die(new Error("Agent Manager RPC is not registered")),
          ),
        ),
    })

    const registration = yield* ctx.rpc
      .register(KiloAgentManagerRpc.Definition, {
        list: () => manager.list(),
        reply: (input, context) =>
          manager.reply(input).pipe(
            Effect.as({}),
            Effect.catchTags({
              "AgentManager.NotFoundError": () => Effect.fail(context.error("not_found", "Unknown Agent Manager request")),
              "AgentManager.InvalidReplyError": () =>
                Effect.fail(context.error("invalid_reply", "The result does not match the pending request")),
            }),
          ),
        reject: (input, context) =>
          manager.reject(input).pipe(
            Effect.as({}),
            Effect.catchTag("AgentManager.NotFoundError", () =>
              Effect.fail(context.error("not_found", "Unknown Agent Manager request")),
            ),
          ),
        // kilo_port(snapshot:8579451b046f)
        removeSnapshot: (input, context) =>
          SnapshotCleanup.remove({
            data: global.data,
            project: ctx.location.project.id,
            directory: ctx.location.project.directory,
            worktree: input.worktree,
            fs,
          }).pipe(
            Effect.map((removed) => ({ removed })),
            Effect.mapError((error) =>
              context.error("invalid_worktree", error instanceof Error ? error.message : String(error)),
            ),
          ),
        removeScratchpad: (input) =>
          Effect.gen(function* () {
            const removed = Scratchpad.remove(global.data, input.sessionID)
            if (removed) yield* ctx.rpc(KiloBoardRpc.Definition).removeEpic(input).pipe(Effect.ignore)
            return { removed }
          }),
      })
      .pipe(Effect.orDie)

    yield* Ref.set(emit, {
      requested: (request) => registration.events.emit("requested", request).pipe(Effect.orDie),
      cancelled: (event) => registration.events.emit("cancelled", event).pipe(Effect.orDie),
    })

    const lookup = (sessionID: SessionID) =>
      ctx.session.get({ sessionID }).pipe(Effect.orElseSucceed(() => undefined))

    const swarm = swarmWorktreesEnabled()
    const runtime: Runtime = {
      permission: { assert: (input) => ctx.permission.assert(input) },
      session: {
        swarm: (sessionID) => swarmSession(ctx, sessionID),
        model: (sessionID) =>
          lookup(SessionID.make(sessionID)).pipe(Effect.map((session) => session?.model)),
      },
      agents: {
        list: () => ctx.agent.list().pipe(Effect.map((result) => result.data), Effect.orDie),
        get: (id) =>
          ctx.agent
            .get({ agentID: Agent.ID.make(id) })
            .pipe(
              Effect.map((result) => result.data),
              Effect.orElseSucceed(() => undefined),
            ),
      },
      models: {
        list: () => ctx.model.list().pipe(Effect.map((result) => result.data), Effect.orDie),
        default: () => ctx.model.default().pipe(Effect.map((result) => result.data), Effect.orDie),
      },
      manager,
      start: (event) =>
        (event.swarm ? Scratchpad.ensureForStart({ lookup, data: global.data, sessionID: event.sessionID }) : Effect.void).pipe(
          Effect.andThen(registration.events.emit("start", event).pipe(Effect.orDie)),
        ),
    }

    const tools = makeTools(runtime, swarm)
    yield* register(ctx, tools)
    if (swarm)
      yield* ctx.tool.hook("execute.before", (event) =>
        Effect.gen(function* () {
          if (event.tool !== "skill" || !worktreeSkill(event.input)) return
          if (yield* swarmSession(ctx, event.sessionID)) return
          return yield* new Tool.Error({ message: "Swarm worktrees are available only in Agent Manager." })
        }),
      )
    yield* installPermission(ctx)
    yield* guard(ctx)
    yield* Scratchpad.install(ctx, global, swarm)
    yield* Effect.addFinalizer(() => manager.dispose)
  }),
})

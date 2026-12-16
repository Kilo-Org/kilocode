import { describe, expect } from "bun:test"
import { fixture } from "@kilocode/gateway-core/testing"
import { Message, SystemPart } from "@opencode/ai/effect"
import { CodeModeAgents } from "@opencode/core/codemode/agents"
import { CodeModeCatalog } from "@opencode/core/codemode/catalog"
import { CodeModeInstructions } from "@opencode/core/codemode/instructions"
import { Config } from "@opencode/core/config"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Flag } from "@opencode/core/flag"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { Integration } from "@opencode/core/integration"
import { Model } from "@opencode/core/model"
import { PermissionPolicy } from "@opencode/core/permission/policy"
import { Plugin } from "@opencode/core/plugin"
import { PluginHooks } from "@opencode/core/plugin/hooks"
import { PluginHost } from "@opencode/core/plugin/host"
import { OptimizePlugin } from "@opencode/core/plugin/optimize"
import { ClaudeInstructions } from "@opencode/core/plugin/provider/claude-agent/instructions"
import { ClaudeSystemPrompt } from "@opencode/core/plugin/provider/claude-agent/language-model/system-prompt"
import { ClaudeProvider } from "@opencode/core/plugin/provider/claude-agent/provider"
import { KiloPlugin } from "@opencode/core/plugin/provider/attribution"
import { Provider } from "@opencode/core/provider"
import { Skill } from "@opencode/core/skill"
import { SkillInstructions } from "@opencode/core/skill/instructions"
import { CodeModeAgentsPlugin } from "@opencode/core/tool/plugin/codemode-agents"
import type { SessionContext } from "@opencode/plugin/effect/session"
import { Agent } from "@opencode/schema/agent"
import { Document } from "@opencode/schema/config"
import { KiloGatewayRpc } from "@opencode/schema/kilocode/gateway"
import { AbsolutePath } from "@opencode/schema/schema"
import { Global } from "@opencode/util/global"
import { Effect, Layer } from "effect"
import { withEnv } from "../../core/test/fixture/env"
import { testEffect } from "../../core/test/lib/effect"
import { readInitial, readUpdate } from "../../core/test/lib/instructions"
import { PluginTestLayer } from "../../core/test/plugin/fixture"
import { explicitStart } from "../src/agent-manager/enabled"
import { KiloGatewayPlugin } from "../src/gateway"
import { KiloSoulPlugin } from "../src/soul"
import SOUL from "../src/soul/soul.txt"
import { KiloSubagentDelegationPlugin } from "../src/subagent-delegation"

const it = testEffect(PluginTestLayer)
const kilo = Provider.ID.make("kilo")
const code = Agent.ID.make("code")
const model = { providerID: kilo, id: Model.ID.make("anthropic/claude-sonnet-4.6") }
const soul = SystemPart.make(SOUL.trim())

// Starts the plugins in host order: the Gateway, which replaces the first system part with its model template, then
// the persona, which the host registers after the config plugins.
const start = Effect.fn(function* () {
  const providers = yield* Provider.Service
  yield* providers.transform((editor) => {
    editor.update(kilo, (provider) => {
      provider.integrationID = Integration.ID.make("kilo")
      provider.package = "@opencode/ai/providers/openai-compatible"
      provider.settings = { baseURL: "https://api.kilo.ai/api/gateway" }
    })
  })
  const plugins = yield* Plugin.Service
  const host = yield* PluginHost.make(plugins, "test")
  yield* OptimizePlugin.OpenAIPlugin.effect(host)
  yield* ClaudeInstructions.register(host)
  yield* KiloPlugin.effect(host)
  yield* KiloGatewayPlugin.effect(host).pipe(Effect.provide(Global.layerWith({})))
  yield* KiloSubagentDelegationPlugin.effect(host)
  yield* KiloSoulPlugin.effect(host)
  return host
})

function gateway<A, E, R>(body: Effect.Effect<A, E, R>) {
  return Effect.acquireUseRelease(
    Effect.sync(() => fixture()),
    (backend) => {
      backend.state.models = {
        data: [
          {
            id: model.id,
            name: "Claude Sonnet",
            context_length: 200000,
            opencode: { family: "claude", ai_sdk_provider: "anthropic" },
          },
          {
            id: "openai/gpt-5.5",
            name: "GPT-5.5",
            context_length: 200000,
            opencode: { family: "gpt", ai_sdk_provider: "openai-compatible", prompt: "gpt55" },
          },
        ],
      }
      return withEnv(
        {
          KILO_API_URL: backend.url,
          KILO_AI_GATEWAY_URL: undefined,
          KILO_API_KEY: "token",
          KILOCODE_TOKEN: undefined,
          KILO_AUTH_CONTENT: undefined,
          KILO_ORG_ID: undefined,
          KILO_AGENT_MANAGER_HOST: "1",
          KILO_SWARM_WORKTREES: "1",
        },
        () => body,
      )
    },
    (backend) => Effect.sync(() => backend[Symbol.dispose]()),
  )
}

describe("Kilo persona", () => {
  it.live("leads agent, compaction and generate requests, ahead of the Gateway model template", () =>
    gateway(
      Effect.gen(function* () {
        const host = yield* start()
        yield* host.agent.transform((editor) => editor.update("code", (agent) => void (agent.system = undefined)))
        const session = yield* host.session.create({ title: "Persona" })
        const hooks = yield* PluginHooks.Service
        const input = {
          sessionID: session.id,
          agent: code,
          model,
          system: [SystemPart.make("BASE"), SystemPart.make("INSTRUCTIONS")],
          messages: [],
          options: {},
          tools: {},
        }
        // A generate request replays the agent's prompt, so it carries the same parts as an agent step.
        for (const name of ["context", "compaction", "generate"] as const) {
          const request = yield* hooks.trigger("session", name, structuredClone(input))
          expect(request.system[0]).toEqual(soul)
          // The Gateway replaced the template part, not the persona.
          expect(request.system[1]?.text).toContain("# Code comments")
          expect(request.system[1]?.text).not.toContain("BASE")
          expect(request.system.slice(2)).toEqual([SystemPart.make("INSTRUCTIONS")])
          expect(request.system.filter((part) => part.text === soul.text)).toHaveLength(1)
        }
      }),
    ),
  )

  it.live("leads an agent's own system prompt", () =>
    gateway(
      Effect.gen(function* () {
        const host = yield* start()
        yield* host.agent.transform((editor) => editor.update("code", (agent) => void (agent.system = "CUSTOM")))
        const session = yield* host.session.create({ title: "Persona" })
        const hooks = yield* PluginHooks.Service
        const request = yield* hooks.trigger("session", "context", {
          sessionID: session.id,
          agent: code,
          model,
          system: [SystemPart.make("CUSTOM")],
          messages: [],
          options: {},
          tools: {},
        })
        expect(request.system).toEqual([soul, SystemPart.make("CUSTOM")])
      }),
    ),
  )

  it.live("is left out of title requests", () =>
    gateway(
      Effect.gen(function* () {
        const host = yield* start()
        const session = yield* host.session.create({ title: "Persona" })
        const hooks = yield* PluginHooks.Service
        const request = yield* hooks.trigger("session", "title", {
          sessionID: session.id,
          model,
          system: [SystemPart.make("TITLE")],
          messages: [],
          options: {},
        })
        expect(request.system).toEqual([SystemPart.make("TITLE")])
      }),
    ),
  )
})

describe("Kilo delegation", () => {
  const metadata = { [KiloGatewayRpc.PLATFORM_METADATA_KEY]: "agent-manager" }
  it.live("uses the current configured preference on each request", () =>
    gateway(
      Effect.gen(function* () {
        const host = yield* start()
        const config = yield* Config.Test
        const hooks = yield* PluginHooks.Service
        const session = yield* host.session.create({ title: "Delegation preference", metadata })
        for (const [mode, expected] of [
          ["only_when_asked", "unless the user explicitly requests agents"],
          ["prefer_parallel", "Start useful independent work early"],
          ["auto", "Handle routine work yourself"],
        ] as const) {
          yield* config.setEntries([new Document({ type: "document", info: new KiloConfigPolicy.Info({ subagent_delegation: mode }) })])
          const request = yield* hooks.trigger("session", "context", {
            sessionID: session.id, agent: code, model, messages: [], system: [], options: {}, tools: { subagent: tool, agent_manager: tool },
          })
          expect(request.system.at(-1)?.text).toContain(expected)
          expect(request.system.at(-1)?.text.includes("swarm-worktrees")).toBe(mode !== "only_when_asked")
        }
      }),
    ),
  )
  const tool = { description: "Tool", input: { type: "object" } } as const

  it.live("keeps compatible PRs here and routes isolated work only in Agent Manager, even with a partial catalog", () =>
    gateway(Effect.gen(function* () {
      const host = yield* start()
      const session = yield* host.session.create({ title: "Worktree routing", metadata })
      const sidebar = yield* host.session.create({ title: "Sidebar" })
      const hooks = yield* PluginHooks.Service
      for (const [caller, name, flag, budget] of [
        [session, "agent_manager_models", "1", 0],
        [session, "agent_manager", undefined, 0],
        [session, "agent_manager", "1", 0],
        [session, "agent_manager", "1", 2000],
        [sidebar, "agent_manager", "1", 2000],
      ] as const) {
        const catalog = CodeModeCatalog.summarize({ tools: [{ type: "tool", name, description: explicitStart, signature: "" }] }, { budget })
        const text = CodeModeInstructions.render(catalog)
        const instructions = [{ key: "core/codemode", text }]
        const request = yield* withEnv({ KILO_SWARM_WORKTREES: flag }, () => hooks.trigger("session", "context", {
          sessionID: caller.id, agent: code, model, tools: { execute: tool, subagent: tool }, messages: [], options: {},
          system: [SystemPart.make("BASE"), { ...SystemPart.make(text), metadata: { experimental: { instructions } } }],
        }))
        const guidance = request.system.at(-1)?.text
        expect(guidance).toContain("Kilo delegation")
        const routed = caller === session && name === "agent_manager" && !!flag
        expect(guidance?.includes("<id>swarm-worktrees</id>")).toBe(routed)
        expect(guidance?.includes("open the requested PR here")).toBe(routed)
        expect(guidance?.includes("absolute path and relevant section")).toBe(routed)
        expect(guidance?.includes("shared scratchpad")).toBe(routed)
        expect(guidance?.includes("PR goal into worker prompts for clearly related follow-ups")).toBe(routed)
        expect(guidance?.includes("multiple independent changes")).toBe(routed)
        expect(guidance?.includes("without delegating their assignment")).toBe(routed)
        if (budget) {
          const listing = request.system.find((part) => part.text.includes("\n- agent_manager ("))
          expect(listing?.text.includes('mode: "worktree"')).toBe(routed)
          expect(listing?.text.includes("Handle one compatible PR here")).toBe(routed)
        }
      }
    })),
  )

  for (const override of [false, true]) {
    it.live(`keeps the ${override ? "project" : "built-in"} workflow skill loadable and lists only project overrides`, () =>
      Effect.gen(function* () {
        const plugins = yield* Plugin.Service
        const host = yield* PluginHost.make(plugins, "test")
        yield* CodeModeAgentsPlugin.Plugin.effect(host).pipe(
          Effect.provide(CodeModeAgents.layer),
          Effect.provide(Flag.testLayer([], { overrides: "codemode_agents" })),
        )
        const skills = yield* Skill.Service
        if (override) {
          yield* skills.transform((editor) => {
            editor.update("codemode-agents", (skill) => {
              skill.path = AbsolutePath.make("/repo/skills/codemode-agents/SKILL.md")
              skill.content = "Project workflow"
            })
          })
        }
        const layer = AppNodeBuilder.build(SkillInstructions.node, [
          Skill.node.replace(Layer.succeed(Skill.Service, skills)),
        ])
        const instructions = yield* SkillInstructions.Service.pipe(Effect.provide(layer))
        const before = yield* instructions.load(PermissionPolicy.empty).pipe(Effect.flatMap(readInitial))
        yield* KiloSubagentDelegationPlugin.effect(host)
        const skill = yield* skills.resolve("codemode-agents")
        expect(skill?.content).toContain(override ? "Project workflow" : "agent.start(")
        const listing = yield* instructions.load(PermissionPolicy.empty)
        // Existing sessions must not receive a "no longer available and must not be used" delta.
        expect((yield* readUpdate(listing, before)).changed).toBe(false)
        const { text } = yield* readInitial(listing)
        expect(text).toContain("<id>codemode-agents</id>")
        const session = yield* host.session.create({ title: "Skill discovery" })
        const hooks = yield* PluginHooks.Service
        const request = yield* hooks.trigger("session", "context", {
          sessionID: session.id, agent: code, model, tools: { execute: tool }, messages: [], options: {},
          system: [SystemPart.make("BASE"), SystemPart.make(text, {
            metadata: { experimental: { instructions: [{ key: listing[0]!.key, text }] } },
          })],
        })
        expect(request.system[1]?.text.includes("<id>codemode-agents</id>")).toBe(override)
      }),
    )
  }

  it.live("uses current tools for Code Mode guidance even when the initial permissions differ", () =>
    gateway(Effect.gen(function* () {
      const host = yield* start()
      yield* host.agent.transform((editor) => editor.update("code", (agent) => void (agent.system = undefined)))
      const session = yield* host.session.create({ title: "Discovery" })
      const hooks = yield* PluginHooks.Service
      const full = yield* readInitial(CodeModeAgents.instructions(true))
      const llmOnly = yield* readInitial(CodeModeAgents.instructions(true, false))
      for (const [initial, current] of [
        [true, "agent"], [false, "llm"], [true, "llm"], [false, "agent"], [true, "off"],
      ] as const) {
        const source = CodeModeAgents.instructions(true, initial)
        const next = CodeModeAgents.instructions(current !== "off", current === "agent")
        const update = yield* readUpdate(next, initial ? full : llmOnly)
        const instructions = [
          { key: source[0]!.key, text: initial ? full.text : llmOnly.text },
          { key: "project", text: "Ask before parallel work" },
        ]
        const request = yield* hooks.trigger("session", "context", {
          sessionID: session.id, agent: code, model: { providerID: ClaudeProvider.ID, id: model.id },
          tools: current === "off" ? {} : current === "llm" ? { execute: tool } : { execute: tool, subagent: tool },
          messages: update.text ? [Message.system(`${update.text}\n\nKeep this update`)] : [], options: {},
          system: [SystemPart.make("BASE"), {
            ...SystemPart.make(instructions.map((item) => item.text).join("\n\n")), metadata: { experimental: { instructions } },
          }],
        })
        if (update.text) expect(request.messages.map(Message.text)).toEqual(["Keep this update"])
        for (const text of [
          request.system.map((part) => part.text).join("\n"),
          String(request.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION]),
        ]) {
          expect(text).toContain("Ask before parallel work")
          expect(text).not.toContain(full.text)
          expect(text.includes(llmOnly.text)).toBe(current === "llm")
          expect(text.includes("agent()")).toBe(current === "agent")
          expect(text.includes("codemode-agents skill")).toBe(current === "agent")
        }
      }
    })),
  )

  it.live("discovers Code Mode from instruction updates without editing conversation content", () =>
    Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const host = yield* PluginHost.make(plugins, "test")
      yield* KiloSubagentDelegationPlugin.effect(host)
      const hooks = yield* PluginHooks.Service
      const session = yield* host.session.create({ title: "Code Mode enabled later" })
      const full = yield* readInitial(CodeModeAgents.instructions(true))
      const removed = yield* readUpdate(CodeModeAgents.instructions(false), full)
      const messages = [Message.user(full.text), Message.system(full.text), Message.system(removed.text)]
      const request = yield* hooks.trigger("session", "context", {
        sessionID: session.id, agent: code, model, tools: { execute: tool, subagent: tool }, options: {},
        system: [SystemPart.make("BASE")], messages: [...messages, Message.system(full.text)],
      })
      expect(request.messages).toEqual([Message.user(full.text)])
      expect(request.system.map((part) => part.text).join("\n")).toContain("codemode-agents skill")
    }),
  )

  it.live("retires the saved v2.4.3 workflow guide when a resumed session denies spawning", () =>
    Effect.gen(function* () {
      const plugins = yield* Plugin.Service
      const host = yield* PluginHost.make(plugins, "test")
      yield* KiloSubagentDelegationPlugin.effect(host)
      const hooks = yield* PluginHooks.Service
      const session = yield* host.session.create({ title: "Upgraded after switching agents" })
      const legacy = [
        "## agent() and llm() in Code Mode",
        "",
        "Scripts you run with `execute` also have these globals:",
        "- `await agent(prompt, { schema?, agent?, model?, effort?, label?, retries? })` starts a subagent.",
        "- `await llm(prompt, { schema?, system?, model?, effort?, label?, retries? })` makes one fast model call.",
        "",
        "For speed, put scouting and writing final files in ONE `execute` call.",
        "",
        "Each `agent()` is a full subagent run. Load the `codemode-agents` skill.",
      ].join("\n")
      const llmOnly = yield* readInitial(CodeModeAgents.instructions(true, false))
      for (const update of [llmOnly.text, "agent() and llm() are no longer available in Code Mode scripts."]) {
        const request = yield* hooks.trigger("session", "context", {
          sessionID: session.id, agent: code, model, tools: { execute: tool }, options: {},
          system: [SystemPart.make("BASE")],
          messages: [Message.system(`Keep this\n\n${legacy}\n\nAnd this`), Message.system(update)],
        })
        expect(request.messages.map(Message.text).join("\n").split(/\n+/)).toEqual(["Keep this", "And this"])
        expect(request.system.map((part) => part.text)).toEqual(
          update === llmOnly.text ? ["BASE", llmOnly.text] : ["BASE"],
        )
      }
    }),
  )

  it.live("prefers background delegation across model templates without carrying the upstream opt-in rule", () =>
    gateway(
      Effect.gen(function* () {
        const host = yield* start()
        yield* host.agent.transform((editor) => editor.update("code", (agent) => void (agent.system = undefined)))
        const session = yield* host.session.create({ title: "Delegation" })
        const hooks = yield* PluginHooks.Service
        const input = {
          sessionID: session.id,
          agent: code,
          messages: [],
          options: {},
          tools: { subagent: tool },
        }

        for (const [selection, expected] of [
          [{ providerID: Provider.ID.make("openai"), id: Model.ID.make("gpt-6.2-sol") }, "# Destructive actions"],
          [{ providerID: kilo, id: Model.ID.make("openai/gpt-5.5") }, "# Editing and verification"],
          [model, "# Code comments"],
          [{ providerID: Provider.ID.make("other"), id: Model.ID.make("unknown") }, "BASE"],
        ] as const) {
          const request = yield* hooks.trigger("session", "context", {
            ...input,
            model: selection,
            system: [SystemPart.make("BASE"), SystemPart.make("PROJECT INSTRUCTIONS")],
          })
          expect(request.system[0]).toEqual(soul)
          expect(request.system[1]?.text).toContain(expected)
          expect(request.system[1]?.text).not.toContain("Do not spawn subagents unless")
          expect(request.system[2]?.text).toBe("PROJECT INSTRUCTIONS")
          expect(request.system[3]?.text).toContain("without waiting for an explicit request")
          expect(request.system[3]?.text).toContain("Every subagent runs in the background")
          expect(request.system[3]?.text).not.toContain("shared board")
          expect(request.system).toHaveLength(4)
        }
      }),
    ),
  )

  it.live("preserves custom restrictions and only offers delegation where the tool exists", () =>
    gateway(
      Effect.gen(function* () {
        const host = yield* start()
        const custom = "CUSTOM\n\n# Delegation\n\nDo not spawn subagents unless asked."
        yield* host.agent.transform((editor) => editor.update("code", (agent) => void (agent.system = custom)))
        const session = yield* host.session.create({ title: "Custom delegation" })
        const hooks = yield* PluginHooks.Service
        const input = {
          sessionID: session.id,
          agent: code,
          model,
          messages: [],
          options: {},
        }
        const request = yield* hooks.trigger("session", "context", {
          ...input,
          system: [SystemPart.make(custom)],
          tools: { subagent: tool, board_read: tool, board_post: tool },
        })
        expect(request.system[1]?.text).toBe(custom)
        expect(request.system[2]?.text).toContain("Every subagent runs in the background")
        expect(request.system[2]?.text).not.toContain("shared board")

        const withoutSubagent = yield* hooks.trigger("session", "context", {
          ...input,
          system: [SystemPart.make(custom)],
          tools: { board_read: tool, board_post: tool },
        })
        expect(withoutSubagent.system).toEqual([soul, SystemPart.make(custom)])
      }),
    ),
  )

  it.live("applies the same template and policy to compaction and generate requests", () =>
    gateway(
      Effect.gen(function* () {
        const host = yield* start()
        yield* host.agent.transform((editor) => editor.update("code", (agent) => void (agent.system = undefined)))
        const session = yield* host.session.create({ title: "Delegation request kinds" })
        const hooks = yield* PluginHooks.Service
        const input = {
          sessionID: session.id,
          agent: code,
          model: { providerID: Provider.ID.make("openai"), id: Model.ID.make("gpt-6.2-sol") },
          messages: [],
          options: {},
          tools: { subagent: tool },
        }
        for (const name of ["compaction", "generate"] as const) {
          const request = yield* hooks.trigger("session", name, { ...input, system: [SystemPart.make("BASE")] })
          expect(request.system[1]?.text).toContain("# Destructive actions")
          expect(request.system[1]?.text).not.toContain("Do not spawn subagents unless")
          expect(request.system.at(-1)?.text).toContain("Every subagent runs in the background")
        }
        const withoutTools = yield* hooks.trigger("session", "generate", {
          ...input,
          system: [SystemPart.make("BASE")],
          tools: {},
        })
        expect(withoutTools.system[1]?.text).toContain("# Destructive actions")
        expect(withoutTools.system[1]?.text).not.toContain("Do not spawn subagents unless")
        expect(withoutTools.system).toHaveLength(2)
      }),
    ),
  )

  it.live("passes the same guidance through the Claude Agent driver's instruction option", () =>
    gateway(
      Effect.gen(function* () {
        const host = yield* start()
        yield* host.agent.transform((editor) => editor.update("code", (agent) => void (agent.system = undefined)))
        const session = yield* host.session.create({ title: "Claude Agent delegation" })
        const hooks = yield* PluginHooks.Service
        const input: SessionContext = {
          sessionID: session.id,
          agent: code,
          model: { providerID: ClaudeProvider.ID, id: model.id },
          system: [SystemPart.make("BASE"), SystemPart.make("PROJECT INSTRUCTIONS")],
          messages: [],
          options: {},
          tools: { subagent: tool },
        }
        const request = yield* hooks.trigger("session", "context", input)
        expect(request.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION]).toStartWith("PROJECT INSTRUCTIONS\n\n")
        expect(request.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION]).toContain("Every subagent runs in the background")
      }),
    ),
  )
})

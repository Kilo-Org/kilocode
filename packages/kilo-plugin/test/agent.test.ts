import { describe, expect } from "bun:test"
import path from "path"
import { DateTime, Effect, PubSub, Schema, Stream } from "effect"
import { Agent } from "@opencode/core/agent"
import { Bus } from "@opencode/core/bus"
import { Config } from "@opencode/core/config"
import { ConfigAgentPlugin } from "@opencode/core/config/plugin/agent"
import { AppNodeBuilder } from "@opencode/core/effect/app-node-builder"
import { Permission } from "@opencode/core/permission"
import { AgentPlugin } from "@opencode/core/plugin/agent"
import { Session } from "@opencode/core/session"
import { SessionEvent } from "@opencode/core/session/event"
import { SessionInbox } from "@opencode/core/session/inbox"
import { SessionMessage } from "@opencode/core/session/message"
import { Document, Info } from "@opencode/schema/config"
import { Event } from "@opencode/schema/event"
import { LayerNode } from "@opencode/util/effect/layer-node"
import { FSUtil } from "@opencode/util/fs-util"
import { Global } from "@opencode/util/global"
import { agentHost, host } from "../../core/test/plugin/host"
import { testEffect } from "../../core/test/lib/effect"
import { KiloAgentPlugin } from "../src/agent"
import { generatePrompt } from "../src/review/prompt"

const it = testEffect(AppNodeBuilder.build(LayerNode.group([Agent.node, Bus.node, FSUtil.node, Global.node])))

const hooks = {
  hook: () => Effect.succeed({ dispose: Effect.void }),
}

const sessionID = Session.ID.make("ses_kilo_agent_test")

/** Runs the native agent and Plan plugins, then the Kilo plugin, in the built-in order. */
const setup = Effect.fnUntraced(function* () {
  const agents = yield* Agent.Service
  const events = yield* PubSub.unbounded<SessionEvent.AgentSelected>()
  const persisted = new Array<string>()
  const context = host({
    agent: agentHost(agents),
    tool: { ...host().tool, ...hooks },
    event: { subscribe: () => Stream.fromPubSub(events) },
    session: {
      ...hooks,
      synthetic: (input) => {
        persisted.push(input.text)
        return Effect.succeed(
          SessionInbox.Synthetic.make({
            id: SessionMessage.ID.make("msg_kilo_agent_test"),
            sessionID,
            time: { created: DateTime.makeUnsafe(0) },
            type: "synthetic",
            payload: { text: input.text },
            delivery: "steer",
          }),
        )
      },
    },
  })
  yield* AgentPlugin.Plugin.effect(context)
  yield* KiloAgentPlugin.Plugin.effect(context)
  return { agents, context, events, persisted }
})

/**
 * Runs the config agent plugin, then a later post plugin that appends a rule to every agent (as the browser
 * plugin does), then the Kilo ceiling, which the host registers after the internal post plugins.
 */
const configure = Effect.fnUntraced(function* (info: unknown) {
  const result = yield* setup()
  yield* ConfigAgentPlugin.Plugin.effect(result.context).pipe(
    Effect.provide(Config.testLayer([new Document({ type: "document", info: Schema.decodeUnknownSync(Info)(info) })])),
  )
  yield* result.agents.transform((editor) =>
    editor.list().forEach((agent) => editor.update(agent.id, (item) => item.permissions.push({ ...browser }))),
  )
  yield* KiloAgentPlugin.Ceiling.effect(result.context)
  return result
})

const browser = { action: "browser", resource: "*", effect: "deny" } as const

const selected = (agent: string, previous?: string): SessionEvent.AgentSelected => ({
  id: Event.ID.create(),
  created: 0,
  durable: { aggregateID: sessionID, seq: Event.Seq.make(0), version: Event.Version.make(1) },
  type: "session.agent.selected",
  data: {
    sessionID,
    agent: Agent.ID.make(agent),
    ...(previous === undefined ? {} : { previous: Agent.ID.make(previous) }),
  },
})

/** Waits until the plugin persisted the expected number of agent-switch reminders. */
const switches = (
  persisted: ReadonlyArray<string>,
  expected: number,
  remaining = 1000,
): Effect.Effect<string[], Error> =>
  Effect.gen(function* () {
    const found = persisted.filter((text) => text.includes("The active agent has changed"))
    if (found.length >= expected) return found
    if (remaining === 0) return yield* Effect.fail(new Error(`saw ${found.length} of ${expected} reminders`))
    yield* Effect.promise(() => Bun.sleep(1))
    return yield* switches(persisted, expected, remaining - 1)
  })

const permissions = Effect.fnUntraced(function* (id: string) {
  const agent = yield* (yield* Agent.Service).get(Agent.ID.make(id))
  if (!agent) throw new Error(`expected agent: ${id}`)
  return agent.permissions
})

describe("KiloAgentPlugin", () => {
  it.effect("ships the v1 agent set with Code as the default and the v1 cycle order", () =>
    Effect.gen(function* () {
      const { agents } = yield* setup()
      const list = yield* agents.list()
      expect(list.filter((agent) => agent.mode !== "subagent" && !agent.hidden).map((agent) => agent.id)).toEqual(
        ["code", "ask", "debug", "plan"].map((id) => Agent.ID.make(id)),
      )
      // `build` stays as a hidden copy of Code for callers that still name it.
      expect(yield* agents.get(Agent.ID.make("build"))).toMatchObject({ name: "Code", hidden: true })
      expect((yield* agents.select()).id).toBe(Agent.ID.make("code"))
      expect(yield* agents.get(Agent.ID.make("code"))).toMatchObject({
        name: "Code",
        description: "The default agent. Executes tools based on configured permissions.",
        mode: "primary",
      })
      expect((yield* agents.get(Agent.ID.make("ask")))?.system).toContain("You are in Ask mode")
      expect((yield* agents.get(Agent.ID.make("debug")))?.system).toContain("expert software debugger")
      // `orchestrator` stays as a hidden read-only copy so stored sessions that still name it resolve.
      expect(yield* agents.get(Agent.ID.make("orchestrator"))).toMatchObject({ name: "Orchestrator", hidden: true })
      expect(list.filter((agent) => agent.hidden).map((agent) => agent.id)).toContain(Agent.ID.make("orchestrator"))
    }),
  )

  it.effect("asks before shell commands that are not read-only for Code, Debug and General", () =>
    Effect.gen(function* () {
      yield* setup()
      for (const id of ["code", "build", "debug", "general"]) {
        const rules = yield* permissions(id)
        expect(Permission.evaluate("shell", "ls -la", rules).effect).toBe("allow")
        expect(Permission.evaluate("shell", "mkdir build", rules).effect).toBe("allow")
        expect(Permission.evaluate("shell", "rm -rf build", rules).effect).toBe("ask")
      }
      expect(Permission.evaluate("edit", "src/index.ts", yield* permissions("code")).effect).toBe("allow")
      expect(Permission.evaluate("edit", "src/index.ts", yield* permissions("debug")).effect).toBe("allow")
    }),
  )

  it.effect("keeps Ask read-only", () =>
    Effect.gen(function* () {
      yield* setup()
      const global = yield* Global.Service
      const rules = yield* permissions("ask")
      const effect = (action: string, resource: string) => Permission.evaluate(action, resource, rules).effect
      expect(effect("edit", "src/index.ts")).toBe("deny")
      expect(effect("subagent", "general")).toBe("deny")
      expect(effect("unknown_plugin_tool", "*")).toBe("deny")
      // A notebook MCP server emits `notebook_*`, so the read-only modes deny all three actions.
      expect(effect("notebook_read", "book.ipynb")).toBe("deny")
      expect(effect("notebook_edit", "book.ipynb")).toBe("deny")
      expect(effect("notebook_execute", "book.ipynb")).toBe("deny")
      expect(effect("shell", "git log -5")).toBe("allow")
      expect(effect("shell", "gh pr view 1")).toBe("allow")
      expect(effect("shell", "gh pr merge 1")).toBe("ask")
      expect(effect("shell", "git push")).toBe("deny")
      expect(effect("shell", "rm -rf src")).toBe("deny")
      expect(effect("shell", "cat a > b")).toBe("deny")
      expect(effect("shell", "rg --pre ./run x")).toBe("deny")
      expect(effect("read", "src/index.ts")).toBe("allow")
      expect(effect("read", ".env")).toBe("ask")
      expect(effect("read", ".env.example")).toBe("allow")
      expect(effect("question", "*")).toBe("allow")
      expect(effect("skill", "review")).toBe("allow")
      expect(effect("external_directory", path.join(global.data, "tool-output", "*"))).toBe("allow")
      expect(effect("external_directory", path.join(global.data, "scratchpads", "ses_parent", "*"))).toBe("allow")
      expect(effect("edit", path.join(global.data, "scratchpads", "ses_parent", "plan.md"))).toBe("deny")
      expect(effect("external_directory", "/outside/*")).toBe("deny")
    }),
  )

  it.effect("lets the hidden Orchestrator alias delegate but not run shell commands or edit", () =>
    Effect.gen(function* () {
      yield* setup()
      const rules = yield* permissions("orchestrator")
      expect(Permission.evaluate("subagent", "general", rules).effect).toBe("allow")
      expect(Permission.evaluate("skill", "review", rules).effect).toBe("allow")
      expect(Permission.evaluate("shell", "ls", rules).effect).toBe("deny")
      expect(Permission.evaluate("edit", "src/index.ts", rules).effect).toBe("deny")
    }),
  )

  it.effect("limits Explore to read-only shell and denies gh and find", () =>
    Effect.gen(function* () {
      yield* setup()
      const rules = yield* permissions("explore")
      const effect = (action: string, resource: string) => Permission.evaluate(action, resource, rules).effect
      // The 28 read-only commands in the shared allowlist.
      for (const command of [
        "cat a",
        "head a",
        "tail a",
        "less a",
        "ls -la",
        "tree .",
        "pwd",
        "echo hi",
        "wc -l a",
        "which node",
        "type cd",
        "file a",
        "diff a b",
        "du -sh .",
        "df -h",
        "date",
        "uname -a",
        "whoami",
        "printenv PATH",
        "man ls",
        "grep x a",
        "rg x",
        "ag x",
        "sort a",
        "uniq a",
        "cut -f1 a",
        "tr a b",
        "jq . a",
      ])
        expect(effect("shell", command)).toBe("allow")
      // The 21 read-only git subcommands.
      for (const command of [
        "git log -5",
        "git show HEAD",
        "git diff",
        "git merge-base HEAD main",
        "git status",
        "git blame a",
        "git rev-parse HEAD",
        "git rev-list HEAD",
        "git ls-files",
        "git ls-tree HEAD",
        "git ls-remote origin",
        "git shortlog",
        "git describe",
        "git cat-file -p HEAD",
        "git name-rev HEAD",
        "git stash list",
        "git tag -l",
        "git branch --list",
        "git branch -a",
        "git branch -r",
        "git remote -v",
      ])
        expect(effect("shell", command)).toBe("allow")
      // Mutating git and arbitrary commands still need approval or are denied.
      expect(effect("shell", "git push")).toBe("deny")
      expect(effect("shell", "rm -rf src")).toBe("deny")
      expect(effect("shell", "cat a > b")).toBe("deny")
      // Explore cannot answer a prompt, so gh is denied rather than asked, and find is denied outright.
      expect(effect("shell", "gh pr view 1")).toBe("deny")
      expect(effect("shell", "find . -name x")).toBe("deny")
      // The rest of the Explore tool set is unchanged.
      expect(effect("grep", "*")).toBe("allow")
      expect(effect("glob", "*")).toBe("allow")
      expect(effect("read", "src/index.ts")).toBe("allow")
      expect(effect("read", ".env")).toBe("ask")
      expect(effect("subagent", "general")).toBe("deny")
      expect(effect("edit", "src/index.ts")).toBe("deny")
    }),
  )

  it.effect("allows the branch and worktree diff commands delegated by /review", () =>
    Effect.gen(function* () {
      yield* configure({})
      const rules = yield* permissions("explore")
      const base = { ref: "origin/v2", source: "reflog" } as const
      const resolved = { branch: "feature", base, files: [], size: { lines: 0, files: 0, tier: "small" } } as const
      const prompts = [
        generatePrompt({ args: { effort: "normal", guidance: "" }, scope: { target: "branch", ...resolved } }),
        generatePrompt({ args: { effort: "normal", guidance: "" }, scope: { target: "worktree", ...resolved } }),
      ]
      const commands = prompts.flatMap((text) => [...text.matchAll(/`(git [^`]*)`/g)].map(([, command]) => command))
      // Every documented command must work under the review subagent's policy, and the branch and worktree reads
      // must keep the merge base: a bare `git diff` would pass the allowlist while silently dropping the review scope.
      expect(commands.length).toBeGreaterThanOrEqual(4)
      for (const text of prompts) expect(text).toContain("`git diff <merge-base>`")
      for (const command of commands)
        expect(
          Permission.evaluate(
            "shell",
            // The prompt shell-quotes refs; the shell strips the quotes before the command runs.
            command.replaceAll("<merge-base>", "abc1234").replaceAll("<file>", "a.ts").replaceAll("'", ""),
            rules,
          )
            .effect,
        ).toBe("allow")
    }),
  )

  it.effect("keeps Explore read-only when global config allows more shell", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({
        permissions: [{ action: "shell", resource: "*", effect: "allow" }],
      })
      const explore = yield* agents.get(Agent.ID.make("explore"))
      const effect = (action: string, resource: string) =>
        Permission.evaluate(action, resource, explore?.permissions ?? []).effect
      expect(effect("shell", "git log -5")).toBe("allow")
      expect(effect("shell", "git push")).toBe("deny")
      expect(effect("shell", "rm -rf src")).toBe("deny")
      expect(effect("shell", "gh pr view 1")).toBe("deny")
      expect(effect("shell", "find . -name x")).toBe("deny")
    }),
  )

  it.effect("keeps Explore read-only when a per-agent config allows more shell", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({
        agents: { explore: { permissions: [{ action: "shell", resource: "*", effect: "allow" }] } },
      })
      const explore = yield* agents.get(Agent.ID.make("explore"))
      const effect = (action: string, resource: string) =>
        Permission.evaluate(action, resource, explore?.permissions ?? []).effect
      expect(effect("shell", "git log -5")).toBe("allow")
      expect(effect("shell", "git push")).toBe("deny")
      expect(effect("shell", "rm -rf src")).toBe("deny")
      expect(effect("shell", "gh pr view 1")).toBe("deny")
      expect(effect("shell", "find . -name x")).toBe("deny")
    }),
  )

  it.effect("keeps a global shell deny on a read-only command denied for Explore", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({
        permissions: [{ action: "shell", resource: "git log *", effect: "deny" }],
      })
      const explore = yield* agents.get(Agent.ID.make("explore"))
      const effect = (resource: string) => Permission.evaluate("shell", resource, explore?.permissions ?? []).effect
      // A user deny on a command the table allows stays denied; other read-only commands still work.
      expect(effect("git log -5")).toBe("deny")
      expect(effect("cat a")).toBe("allow")
    }),
  )

  it.effect("keeps a per-agent shell deny on a read-only command denied for Explore", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({
        agents: { explore: { permissions: [{ action: "shell", resource: "cat *", effect: "deny" }] } },
      })
      const explore = yield* agents.get(Agent.ID.make("explore"))
      const effect = (resource: string) => Permission.evaluate("shell", resource, explore?.permissions ?? []).effect
      expect(effect("cat a")).toBe("deny")
      expect(effect("git log -5")).toBe("allow")
    }),
  )

  it.effect("keeps a broad global shell deny on Explore denied", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({ permissions: [{ action: "shell", resource: "*", effect: "deny" }] })
      const explore = yield* agents.get(Agent.ID.make("explore"))
      expect(Permission.evaluate("shell", "cat a", explore?.permissions ?? []).effect).toBe("deny")
    }),
  )

  it.effect("keeps a broad global catch-all deny on Explore shell denied", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({ permissions: [{ action: "*", resource: "*", effect: "deny" }] })
      const explore = yield* agents.get(Agent.ID.make("explore"))
      expect(Permission.evaluate("shell", "cat a", explore?.permissions ?? []).effect).toBe("deny")
    }),
  )

  it.effect("keeps a broad per-agent shell deny on Explore denied", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({
        agents: { explore: { permissions: [{ action: "shell", resource: "*", effect: "deny" }] } },
      })
      const explore = yield* agents.get(Agent.ID.make("explore"))
      expect(Permission.evaluate("shell", "cat a", explore?.permissions ?? []).effect).toBe("deny")
    }),
  )

  it.effect("limits Plan to read-only tools and the Kilo plan directories", () =>
    Effect.gen(function* () {
      const { agents } = yield* setup()
      const global = yield* Global.Service
      const directory = path.join(global.data, "plans")
      const rules = yield* permissions("plan")
      const effect = (action: string, resource: string) => Permission.evaluate(action, resource, rules).effect
      const plan = yield* agents.get(Agent.ID.make("plan"))
      expect(plan?.name).toBe(Agent.Name.make("Plan"))
      expect(plan?.mode).toBe("primary")
      expect(effect("edit", "src/index.ts")).toBe("deny")
      expect(effect("edit", ".kilo2/plans/1000-cache-plan.md")).toBe("allow")
      expect(effect("edit", "plans/cache.md")).toBe("allow")
      expect(effect("edit", ".kilo2/plans/notes.txt")).toBe("deny")
      expect(effect("edit", path.join(global.data, "scratchpads", "ses_parent", "plan.md"))).toBe("deny")
      expect(effect("edit", path.join(directory, "cache.md"))).toBe("allow")
      expect(effect("external_directory", path.join(directory, "*"))).toBe("allow")
      expect(effect("edit", path.join(global.home, ".opencode", "plan", "cache.md"))).toBe("deny")
      expect(effect("kilo.plan_exit", "*")).toBe("allow")
      expect(effect("kilo.open_plan", "*")).toBe("allow")
      const code = yield* permissions("code")
      expect(Permission.evaluate("kilo.plan_exit", "*", code).effect).toBe("deny")
      expect(Permission.evaluate("kilo.open_plan", "*", code).effect).toBe("allow")
      expect(effect("shell", "git diff")).toBe("allow")
      expect(effect("shell", "npm install")).toBe("deny")
      expect(effect("subagent", "explore")).toBe("allow")
      expect(effect("subagent", "general")).toBe("deny")
      expect(effect("skill", "review")).toBe("allow")
      expect(effect("unknown_plugin_tool", "*")).toBe("deny")
    }),
  )

  it.effect("lets user agents with a built-in ID override the built-in", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({
        // v1 resolved `build` to `code`. The hidden build copy is never the default, so Code is.
        default_agent: "build",
        agents: {
          // v1 kept `agent.<id>.permission` as the opt-in for one read-only agent.
          ask: { system: "Custom ask.", permissions: [{ action: "edit", resource: "*", effect: "allow" }] },
          debug: { disabled: true },
        },
      })
      const ask = yield* agents.get(Agent.ID.make("ask"))
      expect(ask?.system).toBe("Custom ask.")
      expect(ask?.description).toBe("Get answers and explanations without making changes to the codebase.")
      expect(Permission.evaluate("edit", "src/index.ts", ask?.permissions ?? []).effect).toBe("allow")
      expect(yield* agents.get(Agent.ID.make("debug"))).toBeUndefined()
      expect((yield* agents.select()).id).toBe(Agent.ID.make("code"))
    }),
  )

  it.effect("keeps read-only limits when global config rules allow more", () =>
    Effect.gen(function* () {
      const global = yield* Global.Service
      const { agents } = yield* configure({
        permissions: [
          { action: "*", resource: "*", effect: "allow" },
          { action: "shell", resource: "*", effect: "allow" },
          { action: "skill", resource: "*", effect: "ask" },
          { action: "read", resource: "secrets/*", effect: "deny" },
        ],
        agents: { plan: { permissions: [{ action: "shell", resource: "cargo search *", effect: "allow" }] } },
      })
      const effect = (id: string, action: string, resource: string) =>
        Effect.map(
          agents.get(Agent.ID.make(id)),
          (agent) => Permission.evaluate(action, resource, agent?.permissions ?? []).effect,
        )
      for (const id of ["ask", "plan"]) {
        expect(yield* effect(id, "edit", "src/index.ts")).toBe("deny")
        expect(yield* effect(id, "shell", "rm -rf src")).toBe("deny")
        expect(yield* effect(id, "subagent", "general")).toBe("deny")
        expect(yield* effect(id, "unknown_plugin_tool", "*")).toBe("deny")
        // Global rules still tune the guard's own tools and keep their denies.
        expect(yield* effect(id, "skill", "review")).toBe("ask")
        expect(yield* effect(id, "read", "secrets/key")).toBe("deny")
        expect(yield* effect(id, "read", "src/index.ts")).toBe("allow")
      }
      expect(yield* effect("ask", "shell", "cargo search serde")).toBe("deny")
      expect(yield* effect("plan", "shell", "cargo search serde")).toBe("allow")
      expect(yield* effect("plan", "edit", path.join(global.data, "plans", "cache.md"))).toBe("allow")
      expect(yield* effect("orchestrator", "shell", "ls")).toBe("deny")
      expect(yield* effect("code", "shell", "rm -rf src")).toBe("allow")
      // A rule a later post plugin appends to every agent stays in place after the ceiling.
      for (const id of ["ask", "plan", "orchestrator", "code"]) expect(yield* effect(id, "browser", "*")).toBe("deny")
      expect((yield* agents.list()).map((agent) => agent.id)).not.toContain(Agent.ID.make("kilo-config-permissions"))
    }),
  )

  it.effect("applies default shell and plan permissions to custom agents without weakening edit deny", () =>
    Effect.gen(function* () {
      const { agents } = yield* configure({
        agents: {
          reviewer: {
            mode: "primary",
            permissions: [{ action: "edit", resource: "*", effect: "deny" }],
          },
        },
      })
      const reviewer = yield* permissions("reviewer")
      const effect = (action: string, resource: string) => Permission.evaluate(action, resource, reviewer).effect
      expect(effect("edit", "x.txt")).toBe("deny")
      expect(effect("shell", "printf hi > x.txt")).toBe("ask")
      expect(effect("shell", "rm -rf build")).toBe("ask")
      expect(effect("shell", "ls -la")).toBe("allow")
      expect(effect("read", "src/index.ts")).toBe("allow")
      expect(effect("read", ".env")).toBe("ask")
      expect(effect("kilo.plan_exit", "*")).toBe("deny")
      // Post-plugin rules still sit at the end.
      expect(effect("browser", "*")).toBe("deny")

      // Built-ins keep the same single set of shell defaults with no duplication across reloads.
      const codeBefore = (yield* permissions("code")).length
      const reviewerBefore = reviewer.length
      yield* agents.reload()
      expect((yield* permissions("code")).length).toBe(codeBefore)
      expect((yield* permissions("reviewer")).length).toBe(reviewerBefore)
    }),
  )

  it.effect("preserves explicit custom agent shell rules and global precedence over defaults", () =>
    Effect.gen(function* () {
      yield* configure({
        permissions: [{ action: "shell", resource: "git push *", effect: "deny" }],
        agents: {
          allowed: {
            mode: "primary",
            permissions: [{ action: "shell", resource: "*", effect: "allow" }],
          },
          denied: {
            mode: "primary",
            permissions: [{ action: "shell", resource: "*", effect: "deny" }],
          },
          scoped: {
            mode: "primary",
            permissions: [
              { action: "shell", resource: "bun test *", effect: "allow" },
              { action: "shell", resource: "rm *", effect: "deny" },
              { action: "shell", resource: "touch *", effect: "ask" },
            ],
          },
          locked: {
            mode: "primary",
            permissions: [
              { action: "*", resource: "*", effect: "deny" },
              { action: "read", resource: "*", effect: "allow" },
            ],
          },
        },
      })
      const effect = (id: string, action: string, resource: string) =>
        Effect.map(permissions(id), (rules) => Permission.evaluate(action, resource, rules).effect)

      // Explicit shell allow overrides both the default ask and global denies.
      expect(yield* effect("allowed", "shell", "printf hi > x.txt")).toBe("allow")
      expect(yield* effect("allowed", "shell", "git push origin main")).toBe("allow")

      // Explicit shell deny overrides the default readable allowlist as well as default ask.
      expect(yield* effect("denied", "shell", "printf hi > x.txt")).toBe("deny")
      expect(yield* effect("denied", "shell", "ls -la")).toBe("deny")

      // Specific shell patterns override defaults while unmatched commands still ask and global rules apply.
      expect(yield* effect("scoped", "shell", "bun test agent.test.ts")).toBe("allow")
      expect(yield* effect("scoped", "shell", "rm -rf tmp")).toBe("deny")
      expect(yield* effect("scoped", "shell", "touch x.txt")).toBe("ask")
      expect(yield* effect("scoped", "shell", "git push origin main")).toBe("deny")
      expect(yield* effect("scoped", "shell", "printf hi > x.txt")).toBe("ask")
      expect(yield* effect("scoped", "shell", "ls -la")).toBe("allow")

      // Catch-all deny on a custom agent is not weakened by the inserted defaults.
      expect(yield* effect("locked", "read", "src/index.ts")).toBe("allow")
      expect(yield* effect("locked", "shell", "ls -la")).toBe("deny")
      expect(yield* effect("locked", "shell", "printf hi > x.txt")).toBe("deny")
      expect(yield* effect("locked", "edit", "x.txt")).toBe("deny")
    }),
  )

  it.effect("lets global shell allow override custom agent defaults just like built-in Code", () =>
    Effect.gen(function* () {
      yield* configure({
        permissions: [{ action: "shell", resource: "*", effect: "allow" }],
        agents: {
          reviewer: {
            mode: "primary",
            permissions: [{ action: "edit", resource: "*", effect: "deny" }],
          },
        },
      })
      expect(Permission.evaluate("shell", "printf hi > x.txt", yield* permissions("code")).effect).toBe("allow")
      expect(Permission.evaluate("shell", "printf hi > x.txt", yield* permissions("reviewer")).effect).toBe("allow")
      expect(Permission.evaluate("edit", "x.txt", yield* permissions("reviewer")).effect).toBe("deny")
    }),
  )

  it.effect("adds one agent-switch reminder per switch with the v1 capability line", () =>
    Effect.gen(function* () {
      const { agents, events, persisted } = yield* setup()
      // A user agent added after the built-ins, as the config plugins do.
      yield* agents.transform((editor) => editor.update(Agent.ID.make("reviewer"), () => {}))
      for (const event of [
        selected("ask"),
        selected("code", "code"),
        selected("ask", "code"),
        selected("code", "ask"),
        selected("plan", "code"),
        selected("reviewer", "plan"),
      ])
        yield* PubSub.publish(events, event)
      const found = yield* switches(persisted, 4)
      expect(found).toEqual([
        "<system-reminder>\nThe active agent has changed from Code to Ask.\nThis supersedes earlier agent-switch reminders. Your instructions and permissions are those of the Ask agent as given in the current system prompt; earlier turns reflect the previous agent, not your current capabilities.\nThis agent cannot modify files or run mutating commands. If a request needs implementation, suggest switching to an agent that can.\n</system-reminder>",
        expect.stringContaining(
          "changed from Ask to Code.\nThis supersedes earlier agent-switch reminders. Your instructions and permissions are those of the Code agent as given in the current system prompt; earlier turns reflect the previous agent, not your current capabilities.\nThis agent may modify files and run commands within its configured permissions.",
        ),
        expect.stringContaining("changed from Code to Plan.\nThis supersedes earlier"),
        expect.stringContaining(
          "changed from Plan to reviewer.\nThis supersedes earlier agent-switch reminders. Your instructions and permissions are those of the reviewer agent as given in the current system prompt; earlier turns reflect the previous agent, not your current capabilities.\nUse the tools according to this agent's configured permissions; the permission system reports what is allowed.",
        ),
      ])
      expect(found[2]).toContain("This agent cannot modify files")
      // The native Plan plugin is off, so it adds no reminder of its own.
      expect(persisted.filter((text) => text.includes("changed from Code to Plan"))).toHaveLength(1)
      expect(persisted.filter((text) => text.includes("You are in Plan mode"))).toHaveLength(0)
    }),
  )
})

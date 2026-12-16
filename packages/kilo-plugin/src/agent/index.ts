export * as KiloAgentPlugin from "./index"

// Core internals with no public surface: upstream rule matching (`Permission.evaluate`,
// `Wildcard.match`) and the directories where long tool and shell output is stored.
import { Permission } from "@opencode/core/permission"
import { Shell } from "@opencode/core/shell"
import { ToolOutput } from "@opencode/core/tool-output"
import { Wildcard } from "@opencode/core/util/wildcard"
import { define } from "@opencode/plugin/effect/plugin"
import { Agent } from "@opencode/schema/agent"
import type { Location } from "@opencode/schema/location"
import type { SessionEvent } from "@opencode/schema/session-event"
import { Global } from "@opencode/util/global"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import { KiloOrganizationModes } from "../gateway/modes"
import { Scratchpad } from "../agent-manager/scratchpad"
import { PlanFile } from "../plan/plan-file"
import { Effect, Option, Stream } from "effect"
import path from "path"

import AGENT_SWITCH from "./agent-switch.txt"
import PROMPT_ASK from "./ask.txt"
import PROMPT_DEBUG from "./debug.txt"
import PROMPT_ORCHESTRATOR from "./orchestrator.txt"

// Kilo's v1 agent set on the v2 agent registry. The Kilo host registers `Plugin` after the native
// agent plugins and before the config plugins, so a user agent with the same ID merges over these
// built-ins and its fields and rules win, as in v1. It registers `Ceiling` in the post phase, after
// the config plugins.

const build = Agent.ID.make("build")
const code = Agent.ID.make("code")
const explore = Agent.ID.make("explore")
const general = Agent.ID.make("general")
const orchestrator = Agent.ID.make("orchestrator")
const plan = Agent.ID.make("plan")
const planTools = [rule("kilo.plan_exit", "*", "deny")]
// Kilo Swarm coordination stays open to the read-only agents; the board plugin registers the tools only when enabled.
const board = ["board_read", "board_post"]

type Table = Record<string, Permission.Rule["effect"]>

const readable: Table = {
  "cat *": "allow",
  "head *": "allow",
  "tail *": "allow",
  "less *": "allow",
  "ls *": "allow",
  "tree *": "allow",
  "pwd *": "allow",
  "echo *": "allow",
  "wc *": "allow",
  "which *": "allow",
  "type *": "allow",
  "file *": "allow",
  "diff *": "allow",
  "du *": "allow",
  "df *": "allow",
  "date *": "allow",
  "uname *": "allow",
  "whoami *": "allow",
  "printenv *": "allow",
  "man *": "allow",
  "grep *": "allow",
  "rg *": "allow",
  "ag *": "allow",
  "sort *": "allow",
  "uniq *": "allow",
  "cut *": "allow",
  "tr *": "allow",
  "jq *": "allow",
}

// Default shell rules for agents that may change the workspace: ask before a command unless it
// only reads or does simple file housekeeping. v1 merged them into the shared agent defaults.
// kilo_port(unattributed:agent:655072363498)
// kilo_port(unattributed:agent:161afe543464)
const shell: Table = {
  "*": "ask",
  ...readable,
  "touch *": "allow",
  "mkdir *": "allow",
  "cp *": "allow",
  "mv *": "allow",
  "tsc *": "allow",
  "tsgo *": "allow",
  "tar *": "allow",
  "unzip *": "allow",
  "gzip *": "allow",
  "gunzip *": "allow",
}

const readOnlyShell: Table = {
  "*": "deny",
  ...readable,
  "git *": "deny",
  "git log *": "allow",
  "git show *": "allow",
  "git diff *": "allow",
  "git merge-base *": "allow",
  "git status *": "allow",
  "git blame *": "allow",
  "git rev-parse *": "allow",
  "git rev-list *": "allow",
  "git ls-files *": "allow",
  "git ls-tree *": "allow",
  "git ls-remote *": "allow",
  "git shortlog *": "allow",
  "git describe *": "allow",
  "git cat-file *": "allow",
  "git name-rev *": "allow",
  "git stash list *": "allow",
  "git tag -l *": "allow",
  "git branch --list *": "allow",
  "git branch -a *": "allow",
  "git branch -r *": "allow",
  "git remote -v *": "allow",
  "gh *": "ask",
  "gh pr view *": "allow",
  "gh pr list *": "allow",
  "gh pr status *": "allow",
  "gh pr diff *": "allow",
  "gh pr checks *": "allow",
  "gh issue view *": "allow",
  "gh issue list *": "allow",
  "gh issue status *": "allow",
  "gh repo view *": "allow",
  "gh run list *": "allow",
  "gh run view *": "allow",
  "gh release list *": "allow",
  "gh release view *": "allow",
  "gh search *": "allow",
  // Defense in depth on top of the allowlist: these catch an allowed command that still writes a
  // file, chains another command, or runs an arbitrary program. `*` matches any run of characters.
  "*\n*": "deny",
  "*<(*": "deny",
  "*|*": "deny",
  "*;*": "deny",
  "*&*": "deny",
  "*$(*": "deny",
  "*`*": "deny",
  "*>*": "deny",
  "sort -o *": "deny",
  "sort * -o *": "deny",
  "sort *--output*": "deny",
  "sort *--compress-program*": "deny",
  "sort *--files0-from*": "deny",
  "rg *--pre *": "deny",
  "rg *--pre=*": "deny",
  "rg *--hostname-bin*": "deny",
  "ag *--pager*": "deny",
  "man *-P*": "deny",
  "man *--pager*": "deny",
  "man *-H*": "deny",
}

// Explore runs as a delegated subagent, so it cannot answer a permission prompt: an `ask` would stall
// it. `gh` drops from ask to deny for that reason, and `find` is denied because it can mutate through
// `-delete` and `-exec` (glob and list cover the read-only need). Evaluation takes the last matching
// rule, so the `gh` denies must come after the inherited `gh <subcommand>` allows; the inherited `gh`
// commands are dropped and a single trailing deny replaces them. Table keys are `<command> <args>`
// patterns, so match the `gh ` command token (not the `gh` prefix, which would also catch a `ghq`).
const exploreShell: Table = {
  ...Object.fromEntries(Object.entries(readOnlyShell).filter(([resource]) => !resource.startsWith("gh "))),
  "gh *": "deny",
  "find *": "deny",
}

// Collects the global config rules: config appends them to every agent, and no config names this
// agent. The ceiling plugin reads it after config and removes it.
const probe = Agent.ID.make("kilo-config-permissions")
// Permission arrays owned by built-in agents at the end of the pre-config transform; keyed on the
// per-rebuild draft array so separate locations and config reloads stay isolated.
const builtinPermissions = new WeakSet<readonly Permission.Rule[]>()

export const Plugin = define({
  id: "kilo.agent",
  effect: Effect.fn(function* (ctx) {
    const global = yield* Global.Service
    const guard = guards(global, ctx.location)
    // Agents that exist before user config. Only their catch-all edit rule describes them reliably.
    const builtins = new Set<string>()

    // v1 patched the agent map in agent.ts: build renamed to code, debug, orchestrator and ask added, plan limited.
    // kilo_port(unattributed:agent:b6727a425792)
    yield* ctx.agent.transform((editor) => {
      // v1 renamed the native build agent to code. The TUI shows the title-cased ID, so this shows "Code".
      const source = editor.get(build)
      editor.update(code, (item) => {
        if (source) Object.assign(item, structuredClone(source))
        item.name = Agent.Name.make("Code")
        // Only the Plan agent runs the Kilo plan handoff; other agents must not expose plan_exit. open_plan is a
        // read-only document action and stays available to them, inside Code Mode where it can execute.
        item.permissions.push(...defaultPermissions(global))
      })
      // kilo_port(unattributed:agent:6f9571fe6129)
      // kilo_port(unattributed:agent:a91ca8efa1b6)
      editor.default(code)
      const codeInfo = editor.get(code)
      // v1 resolved `build` to `code`. A hidden copy keeps sessions, commands and clients that still
      // name `build` working as Code without a second Code entry in the agent list. A hidden agent is
      // never the default, so `default_agent: "build"` falls back to Code, the first selectable agent.
      // kilo_port(unattributed:agent:55cce67688d4)
      // kilo_port(unattributed:agent:80e846e9fd1c)
      editor.update(build, (item) => {
        if (codeInfo) Object.assign(item, structuredClone(codeInfo))
        item.hidden = true
      })

      if (editor.get(general))
        editor.update(general, (item) => item.permissions.push(...defaultPermissions(global)))

      // Native Explore allows a broad shell. Append the read-only shell table so the later rules win
      // (evaluation takes the last match) and Explore keeps the read-only bash allowlist. The ceiling
      // reapplies it after config; this copy keeps Explore read-only even when the ceiling does not run.
      if (editor.get(explore))
        editor.update(explore, (item) =>
          item.permissions.push(...rules("shell", exploreShell), ...board.map((action) => rule(action, "*", "allow"))),
        )

      editor.update(Agent.ID.make("ask"), (item) => {
        item.name = Agent.Name.make("Ask")
        item.description = "Get answers and explanations without making changes to the codebase."
        item.system = PROMPT_ASK
        item.mode = "primary"
        item.permissions = structuredClone(guard.ask)
      })

      editor.update(Agent.ID.make("debug"), (item) => {
        item.name = Agent.Name.make("Debug")
        item.description = "Diagnose and fix software issues with systematic debugging methodology."
        item.system = PROMPT_DEBUG
        item.mode = "primary"
        item.permissions = structuredClone(codeInfo?.permissions ?? [])
      })

      // v1 removed Orchestrator from the v2 picker (PR #16380) but kept `build`->`code`. Stored
      // sessions/scheduled jobs/imported v1 sessions can still name `orchestrator`; a hidden read-only
      // copy keeps them resolving (Agent.Select) without surfacing in the picker or Settings, and
      // avoids silently widening them to Code's write permissions.
      editor.update(orchestrator, (item) => {
        item.name = Agent.Name.make("Orchestrator")
        item.description = "Coordinate complex tasks by delegating to specialized agents in parallel."
        item.system = PROMPT_ORCHESTRATOR
        item.mode = "primary"
        item.permissions = structuredClone(guard.orchestrator)
        item.hidden = true
      })

      builtins.clear()
      for (const agent of editor.list()) builtins.add(agent.id)
      // This plugin defines Plan itself below, so Plan is a built-in although it is not in the list yet.
      builtins.add(plan)

      editor.update(probe, (item) => {
        item.mode = "subagent"
        item.hidden = true
        item.permissions = []
      })

      // Kilo owns the Plan agent: the host turns off the native Plan plugin. Re-insert Plan last so the agent cycle
      // keeps the order code, ask, debug, plan.
      const native = editor.get(plan)
      editor.remove(plan)
      editor.update(plan, (item) => {
        if (native) Object.assign(item, native)
        item.name = Agent.Name.make("Plan")
        item.mode = "primary"
        item.description = "Plan mode. Can only edit plan files; all other filesystem mutations are denied."
        item.permissions = structuredClone(guard.plan)
      })

      for (const agent of editor.list()) builtinPermissions.add(agent.permissions)
    })

    yield* ctx.session.hook("context", (event) =>
      Effect.gen(function* () {
        const name = yield* ctx.agent.get({ agentID: event.agent }).pipe(
          Effect.map((current) => current.data.name),
          Effect.orElseSucceed(() => event.agent),
        )
        event.system.push({
          type: "text",
          text:
            `Your active agent is ${JSON.stringify(name)} (ID: ${JSON.stringify(event.agent)}). ` +
            "This is your selected agent/mode identity, not the Code Mode tool-calling mechanism. " +
            "Answer agent/mode identity questions from this context without using tools or inspecting session or credential storage.",
        })
      }),
    )

    // Earlier turns show what the previous agent could do. Tell the model once per switch which
    // agent is active now and whether it may change files. A new session has no previous agent.
    yield* ctx.event.subscribe().pipe(
      Stream.filter((event): event is SessionEvent.AgentSelected => event.type === "session.agent.selected"),
      Stream.runForEach((event) =>
        Effect.gen(function* () {
          const prior = event.data.previous
          if (!prior || prior === event.data.agent) return
          const current = (yield* ctx.agent.get({ agentID: event.data.agent })).data
          // A removed agent has no name anymore; fall back to its ID.
          const previous = Option.getOrUndefined(yield* Effect.option(ctx.agent.get({ agentID: prior })))
          const capability = !builtins.has(current.id)
            ? "Use the tools according to this agent's configured permissions; the permission system reports what is allowed."
            : Permission.evaluate("edit", "*", current.permissions).effect !== "deny"
              ? "This agent may modify files and run commands within its configured permissions."
              : "This agent cannot modify files or run mutating commands. If a request needs implementation, suggest switching to an agent that can."
          const text = AGENT_SWITCH.trim()
            .replaceAll("${prior}", () => previous?.data.name ?? prior)
            .replaceAll("${current}", () => current.name)
            .replaceAll("${capability}", () => capability)
          yield* ctx.session.synthetic({ sessionID: event.data.sessionID, text, resume: false })
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("failed to add agent switch reminder", { sessionID: event.data.sessionID, cause }),
          ),
        ),
      ),
      Effect.forkScoped({ startImmediately: true }),
    )
  }),
})

// Runs in the post phase, after the config plugins and the other upstream post plugins. v1 reapplied
// the read-only limits after global config rules (#12053), so a broad global allow cannot open shell,
// edit or delegation in Ask and Plan, or shell in Orchestrator. Rules configured for one agent by ID
// still come after the limits, which keeps them the opt-in.
export const Ceiling = define({
  id: "kilo.agent.ceiling",
  effect: Effect.fn(function* (ctx) {
    const global = yield* Global.Service
    const guard = guards(global, ctx.location)
    const baseDefaults = Agent.Info.default(probe).permissions
    yield* ctx.agent.transform((editor) => {
      // The global config rules, then the rules that later post plugins append to every agent (the
      // browser plugin's deny).
      const appended = editor.get(probe)?.permissions ?? []
      editor.remove(probe)
      for (const agent of editor.list()) {
        const span = KiloOrganizationModes.permissionSpans.get(agent.permissions)
        // Custom agents created after `Plugin` start from upstream `Agent.Info.default`, which allows
        // shell via catch-all `*`. Insert Kilo's shared defaults right after that prefix so global and
        // per-agent rules still override them.
        const insertDefaults =
          !builtinPermissions.has(agent.permissions) &&
          starts(agent.permissions, baseDefaults) &&
          (!span || span[0] >= baseDefaults.length)
        if (!span && !insertDefaults) continue
        editor.update(agent.id, (item) => {
          if (!span) {
            item.permissions = withDefaults(agent.permissions, baseDefaults, defaultPermissions(global))
            return
          }
          const prefix = insertDefaults
            ? withDefaults(agent.permissions.slice(0, span[0]), baseDefaults, defaultPermissions(global))
            : agent.permissions.slice(0, span[0])
          const after = agent.permissions.slice(span[1])
          // An unknown boundary keeps organization rules last instead of allowing a broad global bypass.
          const split = boundary(after, appended) ?? after.length
          // Global defaults precede organization rules, while explicit per-agent config stays last.
          item.permissions = [
            ...prefix,
            ...after.slice(0, split),
            ...agent.permissions.slice(span[0], span[1]),
            ...after.slice(split),
          ]
        })
      }
      for (const [id, base, ceiling] of [
        ["ask", guard.ask, (global: Permission.Rule[]) => seal(guard.ask, global)],
        ["plan", guard.plan, (global: Permission.Rule[]) => seal(guard.plan, global)],
        [
          "orchestrator",
          guard.orchestrator,
          (global: Permission.Rule[]) => [...guard.orchestrator, ...global, rule("shell", "*", "deny")],
        ],
      ] as const) {
        const agent = editor.get(id)
        // Leave an agent alone when config replaced the Kilo built-in with its own definition.
        if (!agent || !starts(agent.permissions, base)) continue
        const own = agent.permissions.slice(base.length)
        const split = boundary(own, appended)
        if (split === undefined) continue
        const tail = appended.slice(split)
        editor.update(id, (item) => {
          item.permissions = structuredClone([
            ...ceiling(appended.slice(0, split)),
            ...own.slice(split, own.length - tail.length),
            ...tail,
          ])
        })
      }

      // Explore is always delegated and cannot answer a prompt, so neither a broad global allow nor an
      // explicit per-agent shell allow may reopen its shell. Unlike the guarded primary agents above,
      // this reapplies unconditionally: there is no opt-in for a writable Explore shell. Config denies
      // that can reach shell are kept after the table (as `seal` does), so a user can still tighten
      // Explore further. The config rules are the tail after the table the plugin phase appended, found
      // by matching that sequence, so a user's own `shell "*"` or `"*"` deny is not confused with the
      // table's identical entries.
      const exploreInfo = editor.get(explore)
      const table = rules("shell", exploreShell)
      const tableEnd = exploreInfo && sequenceEnd(exploreInfo.permissions, table)
      if (exploreInfo && tableEnd !== undefined) {
        const denies = exploreInfo.permissions
          .slice(tableEnd)
          .filter((entry) => entry.effect === "deny" && Wildcard.match("shell", entry.action))
        editor.update(explore, (item) => item.permissions.push(...table, ...denies))
      }
    })
  }),
})

/** Kilo rules for the agents whose limits config must not widen. */
function guards(global: Global.Interface, location: Location.Info) {
  // Read-only agents still need the files where long tool and shell output and epic scratchpads are stored.
  const output = [
    ...[ToolOutput.DIRECTORY, Shell.DIRECTORY].map((dir) =>
      rule("external_directory", path.join(global.data, dir, "*"), "allow"),
    ),
    rule("external_directory", Scratchpad.pattern(global.data), "allow"),
  ]
  const read = rules("read", { "*": "allow", "*.env": "ask", "*.env.*": "ask", "*.env.example": "allow" })
  // The Kilo plan storage. Edits inside the session's workspace arrive as relative paths: the project-relative form
  // is the workspace form for root sessions, the parent form for a session started in a subdirectory.
  const planDirectory = PlanFile.directory(location, global.data)
  const data = path.join(global.data, "plans", "*")
  const stored = [
    path.join(path.relative(location.directory, planDirectory) || ".", "*.md"),
    path.join(KiloConfigFiles.directories[0], "plans", "*.md"),
    path.join("plans", "*.md"),
    path.join(".plans", "*.md"),
    path.join(planDirectory, "*.md"),
    data,
  ]
  const allow = (...actions: string[]) => actions.map((action) => rule(action, "*", "allow"))
  return {
    ask: [
      rule("*", "*", "deny"),
      ...rules("shell", readOnlyShell),
      ...read,
      ...allow("grep", "glob", "skill", "question", "webfetch", "websearch", ...board),
      ...output,
      rule("edit", "*", "deny"),
      rule("subagent", "*", "deny"),
    ],
    plan: [
      rule("*", "*", "deny"),
      ...allow("question", "skill", "subagent", "kilo.plan_exit", "kilo.open_plan"),
      rule("subagent", general, "deny"),
      ...rules("shell", readOnlyShell),
      ...read,
      ...allow("grep", "glob", "webfetch", "websearch", ...board),
      ...output,
      rule("external_directory", data, "allow"),
      rule("edit", "*", "deny"),
      ...rules("edit", Object.fromEntries(stored.map((entry) => [entry, "allow" as const]))),
    ],
    orchestrator: [
      rule("*", "*", "deny"),
      ...allow("read", "grep", "glob", "question", "skill", "subagent", "webfetch", "websearch", ...board),
      ...output,
      rule("shell", "*", "deny"),
    ],
  }
}

/**
 * The v1 read-only ceiling: the guard again after the global rules. Global rules still tune the
 * guard's own tools by exact name and keep their denies, but shell and edit return to the guard,
 * and delegation and tools outside the guard stay denied.
 */
function seal(guard: Permission.Rule[], global: readonly Permission.Rule[]) {
  const sealed = (entry: Permission.Rule) => entry.action === "shell" || entry.action === "edit"
  const tunable = [
    ...new Set(guard.filter((entry) => entry.action !== "*" && !sealed(entry)).map((entry) => entry.action)),
  ]
  return [
    ...guard.filter((entry) => !sealed(entry)),
    ...global.flatMap((entry) =>
      tunable.filter((action) => Wildcard.match(action, entry.action)).map((action) => ({ ...entry, action })),
    ),
    ...guard.filter((entry) => sealed(entry) || (entry.action === "subagent" && entry.effect === "deny")),
    ...global.filter((entry) => entry.effect === "deny"),
  ]
}

/**
 * Where the global config rules end in the probe's rules. After its guard, a guarded agent holds the
 * global rules, its own config rules, then the rules that later plugins appended to every agent, which
 * also end the probe's rules. The global part is the longest probe prefix that fits.
 */
function boundary(own: readonly Permission.Rule[], appended: readonly Permission.Rule[]) {
  if (own.length < appended.length) return undefined
  return Array.from({ length: appended.length + 1 }, (_, index) => appended.length - index).find(
    (split) =>
      starts(own, appended.slice(0, split)) &&
      starts(own.slice(own.length - appended.length + split), appended.slice(split)),
  )
}

function starts(rules: readonly Permission.Rule[], prefix: readonly Permission.Rule[]) {
  return prefix.every(
    (entry, index) =>
      rules[index]?.action === entry.action &&
      rules[index]?.resource === entry.resource &&
      rules[index]?.effect === entry.effect,
  )
}

/** The index just past the last occurrence of `block` in `rules`, or undefined when it is absent. */
function sequenceEnd(rules: readonly Permission.Rule[], block: readonly Permission.Rule[]) {
  for (let start = rules.length - block.length; start >= 0; start--)
    if (starts(rules.slice(start), block)) return start + block.length
  return undefined
}

function defaultPermissions(global: Global.Interface) {
  return [...rules("shell", shell), ...planTools, rule("external_directory", Scratchpad.pattern(global.data), "allow")]
}

function withDefaults(
  permissions: readonly Permission.Rule[],
  base: readonly Permission.Rule[],
  defaults: readonly Permission.Rule[],
) {
  return [...permissions.slice(0, base.length), ...defaults, ...permissions.slice(base.length)]
}

function rule(action: string, resource: string, effect: Permission.Rule["effect"]) {
  return { action, resource, effect }
}

function rules(action: string, table: Table) {
  return Object.entries(table).map(([resource, effect]) => rule(action, resource, effect))
}

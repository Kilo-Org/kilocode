import { Permission } from "@/permission"
import { NamedError } from "@opencode-ai/core/util/error"
import { Glob } from "@opencode-ai/core/util/glob"
import { Wildcard } from "@opencode-ai/core/util/wildcard"
import * as Truncate from "../../tool/truncate"
import { Config } from "../../config/config"
import type { Info as AgentInfo } from "../../agent/agent"
import { Schema } from "effect"
import path from "path"
import { Global } from "@opencode-ai/core/global"
import { Flag } from "@opencode-ai/core/flag/flag"
import { applyEdits, modify, parse as parseJsonc } from "jsonc-parser"
import type { RuntimeFlags } from "@/effect/runtime-flags"
import { BoardEnabled } from "@/kilocode/board/enabled"
import { pattern } from "@/kilocode/mcp/tool-id"
import { KilocodeConfigSources } from "../config/sources"
import { envGuards } from "@opencode-ai/core/kilocode/shell-env-files"

import PROMPT_DEBUG from "../../agent/prompt/debug.txt"
import PROMPT_ORCHESTRATOR from "../../agent/prompt/orchestrator.txt"
import PROMPT_ASK from "../../agent/prompt/ask.txt"
import PROMPT_EXPLORE from "../../agent/prompt/explore.txt"

const mermaidClients = new Set(["vscode", "jetbrains"])

const readable: Record<string, "allow"> = {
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

export const bash: Record<string, "allow" | "ask" | "deny"> = {
  "*": "ask",
  ...readable,
  ...envGuards(readable, "ask"),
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

const gh: Record<string, "allow"> = {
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
}

// The git subcommands that only read. They are spread into `readOnlyBash` and
// also handed to `envGuards`, which derives the git environment-file rules only
// for a prefix the map allows.
const gitReads: Record<string, "allow"> = {
  "git log *": "allow",
  "git show *": "allow",
  "git diff *": "allow",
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
}

// The commands `envGuards` derives from: the plain readers plus the git readers.
const guardedReads: Record<string, "allow"> = { ...readable, ...gitReads }

const readOnlyBashBlocklist: Record<string, "deny"> = {
  // Everything below is a blocklist layered on the allowlist above: it catches ways
  // an "allowed" read-only command can still write files, chain commands, or exec an
  // arbitrary program. This is defense-in-depth, not a sandbox — the durable fix is
  // OS-level sandboxing, not command-line string matching.
  // `*` matches any run of characters (including spaces and empty), so each rule
  // catches its operator anywhere. Broad forms subsume narrow ones: `*&*` covers
  // `&&`, and `*>*` covers `>`, `>>`, `>|`, and `>(` in any spacing.
  "*\n*": "deny",
  "*<(*": "deny",
  "*|*": "deny",
  "*;*": "deny",
  "*&*": "deny",
  "*$(*": "deny",
  "*`*": "deny",
  "*>*": "deny",
  // Short -o is space-anchored (two forms) so it never matches filenames like
  // `foo-o bar`; long flags use `*--flag*`, which is specific enough to bridge both
  // "flag first" and "flag after args" positions in one rule.
  "sort -o *": "deny",
  "sort * -o *": "deny",
  "sort *--output*": "deny",
  // Flags that make otherwise "read-only" commands exec an arbitrary program.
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

const readOnlyBashEnvGuards = envGuards(guardedReads, "ask")

export const readOnlyBash: Record<string, "allow" | "ask" | "deny"> = {
  "*": "deny",
  ...readable,
  "git *": "deny",
  ...gitReads,
  // The git allows above would otherwise win by last match, so the environment
  // file rules land after them. The same level the read rule applies.
  ...readOnlyBashEnvGuards,
  "gh *": "ask",
  ...gh,
  ...readOnlyBashBlocklist,
}

const exploreBash: Record<string, "allow" | "ask" | "deny"> = {
  ...readOnlyBash,
  // Explore runs as a delegated agent, so it cannot answer permission prompts.
  "gh *": "deny",
  // `find` can mutate through `-delete` and `-exec`; use glob/list instead.
  "find *": "deny",
  // A delegated agent cannot answer a prompt, so it refuses instead. The spread of
  // `readOnlyBash` above carries the same rules at `ask`, so these land last.
  ...envGuards(guardedReads, "deny"),
}

function board(enabled: boolean): Record<string, "allow"> {
  return enabled ? { board_read: "allow", board_post: "allow" } : {}
}

function askGuard(mcp: Record<string, "allow" | "ask" | "deny"> = {}, enabled = false) {
  return Permission.fromConfig({
    "*": "deny",
    bash: readOnlyBash,
    read: {
      "*": "allow",
      "*.env": "ask",
      "*.env.*": "ask",
      "*.env.example": "allow",
    },
    grep: "allow",
    glob: "allow",
    list: "allow",
    skill: "allow",
    question: "allow",
    webfetch: "allow",
    websearch: "allow",
    semantic_search: "allow",
    external_directory: {
      [Truncate.GLOB]: "allow",
    },
    ...mcp,
    ...board(enabled),
    // After the MCP rules: a server named `agent`/`notebook` emits `agent_*`/`notebook_*`,
    // which wildcard-match these tools and would otherwise reopen them.
    ...guardedDenies,
    task: "deny",
  })
}

function denies(user: Permission.Ruleset) {
  return user.filter((rule) => rule.action === "deny")
}

function editRestrictions(rules: Permission.Ruleset) {
  const edit = rules.filter((rule) => rule.permission === "edit")
  return edit.filter((rule, index) => {
    if (rule.action !== "deny") return false
    if (rule.pattern !== "*") return true
    // A wildcard before a later edit exception is an allowlist baseline. The
    // plan guard supplies the source catch-all, so do not append it alone.
    return !edit.slice(index + 1).some((next) => next.action !== "deny")
  })
}

function restrictions(user: Permission.Ruleset) {
  return [...user.filter((rule) => rule.action === "deny" && rule.permission !== "edit"), ...editRestrictions(user)]
}

function askEditGuard() {
  return Permission.fromConfig({ edit: "deny" })
}

// Tools that mutate the workspace or execute code. Config rules never widen these for a
// read-only mode, whatever pattern they use: the config is partly machine-written, so an
// "always allow" in code mode or the allow-everything toggle would otherwise hand ask and
// plan the arbitrary execution reported in #12053. Opt a single mode in with
// `agent.<name>.permission`, which merges after patchAgents in agent.ts.
// Exported so KiloTask.inherited carries the same set into delegated sessions; a tool
// guarded here but not there would be reachable again through a subagent.
export const guarded = ["bash", "task", "notebook_edit", "notebook_execute", "write", "agent_manager", "repo_clone"]

// Derived from `guarded` so the two cannot drift. `bash` and `task` carry their own rules
// in the guards, so they are denied there instead.
const guardedDenies = Object.fromEntries(
  guarded
    .filter((permission) => permission !== "bash" && permission !== "task")
    .map((permission) => [permission, "deny" as const]),
)

// Permissions no config rule may re-tune. `task` is excluded on purpose: Plan legitimately
// delegates, so `task: "ask"` is honored while guardedDenies still blocks its one target.
const sealed = guarded.filter((permission) => permission !== "task")

// Reapplies the guard after `user`, in three layers:
//   1. the catch-all deny (which keeps `*` rules from enabling unknown project/plugin
//      tools) plus the read-only allowlist, or the deny would strand read/grep/plan_exit
//   2. the user's rules re-expanded onto safe permissions by exact name, so global tuning
//      still works without matching a custom tool
//   3. the bash, MCP and guarded-deny ceilings
// User denies still land last via denies()/restrictions().
function baseline(
  rules: Permission.Ruleset,
  user: Permission.Ruleset,
  mcp: Record<string, "allow" | "ask" | "deny"> = {},
) {
  const known = new Set(
    rules
      .map((rule) => rule.permission)
      .filter((permission) => permission !== "*" && !Object.hasOwn(mcp, permission) && !sealed.includes(permission)),
  )
  return [
    ...rules.filter((rule) => rule.permission === "*" || known.has(rule.permission)),
    ...user.flatMap((rule) =>
      [...known]
        .filter((permission) => Wildcard.match(permission, rule.permission))
        .map((permission) => ({ ...rule, permission })),
    ),
    ...rules.filter(
      (rule) =>
        rule.permission === "bash" ||
        Object.hasOwn(mcp, rule.permission) ||
        (rule.action === "deny" &&
          guarded.includes(rule.permission) &&
          // A blanket deny is an absolute ceiling. A deny aimed at one target — Plan's
          // `task: { general: "deny" }` — is only a default, which the user may lift by
          // naming that exact target, as upstream's per-subagent opt-in does. A wildcard
          // never qualifies, so no catch-all reaches it.
          (rule.pattern === "*" ||
            !user.some((item) => item.permission === rule.permission && item.pattern === rule.pattern))),
    ),
  ]
}

// Upstream v1.14.33 builds Agent state outside the Instance ALS, so reading
// Instance.worktree here would crash. Thread worktree through from patchAgents
// instead.
function planEditRules(worktree: string) {
  return {
    "*": "deny" as const,
    [path.join(".kilo", "plans", "*.md")]: "allow" as const,
    [path.join("plans", "*.md")]: "allow" as const,
    [path.join(".plans", "*.md")]: "allow" as const,
    [path.join(".opencode", "plans", "*.md")]: "allow" as const,
    [path.relative(worktree, path.join(Global.Path.data, path.join("plans", "*.md")))]: "allow" as const,
  }
}

function planEditGuard(worktree: string) {
  return Permission.fromConfig({ edit: planEditRules(worktree) })
}

export function hardenPlan(
  key: string,
  item: { native?: boolean; permission: Permission.Ruleset },
  worktree: string,
  ...explicit: Permission.Ruleset[]
) {
  // Plan-mode edit restrictions are a ceiling for the built-in plan agent only.
  // Custom agents named `architect` are governed by their own permission config;
  // the previous name check appended the guard after their rules, so last-match-
  // wins made their edit allows unreachable with no opt-out (#13581). A custom
  // `agent.plan` config reuses the built-in object, so `native` stays true and
  // the ceiling still applies there.
  if (key !== "plan") return
  if (item.native !== true) return
  const edit = explicit.map(editRestrictions)
  item.permission = Permission.merge(item.permission, planEditGuard(worktree), ...edit)
}

const safeReadOnlyBashAllowPatterns = [...Object.keys(readable), ...Object.keys(gitReads), ...Object.keys(gh)]
const safeReadOnlyBashAskPatterns = ["gh *"]
const readOnlyBashRules = Permission.fromConfig({ bash: readOnlyBash })
const readOnlyBashEnvRules = Permission.fromConfig({ bash: readOnlyBashEnvGuards })
const readOnlyBashBlocklistRules = Permission.fromConfig({ bash: readOnlyBashBlocklist })

// Clamp a bash rule to the readOnlyBash ceiling: denies pass through unchanged,
// while ask/allow rules only apply to patterns covered by readOnlyBash's safe
// allow/ask prefixes (never widening denied commands such as `rm` or `python`).
function clampAskBashRule(rule: Permission.Rule): Permission.Ruleset {
  if (rule.action === "deny") {
    return [{ ...rule, permission: "bash" }]
  }
  const out: Permission.Rule[] = []
  if (rule.action === "ask") {
    const safe = [...safeReadOnlyBashAllowPatterns, ...safeReadOnlyBashAskPatterns]
    for (const pattern of safe) {
      if (Wildcard.match(pattern, rule.pattern)) {
        out.push({ permission: "bash", pattern, action: "ask" })
      }
    }
    if (safe.some((pattern) => Wildcard.match(rule.pattern, pattern))) {
      out.push({ permission: "bash", pattern: rule.pattern, action: "ask" })
    }
    return out
  }
  // rule.action === "allow": only re-allows safe read-only commands (e.g. after a
  // user's own `"*": "deny"` allowlist baseline), clamping `gh *` to `ask`.
  for (const pattern of safeReadOnlyBashAskPatterns) {
    if (Wildcard.match(pattern, rule.pattern)) {
      out.push({ permission: "bash", pattern, action: "ask" })
    }
  }
  if (safeReadOnlyBashAskPatterns.some((pattern) => Wildcard.match(rule.pattern, pattern))) {
    out.push({ permission: "bash", pattern: rule.pattern, action: "ask" })
  }
  for (const pattern of safeReadOnlyBashAllowPatterns) {
    if (Wildcard.match(pattern, rule.pattern)) {
      out.push({ permission: "bash", pattern, action: "allow" })
    }
  }
  if (safeReadOnlyBashAllowPatterns.some((pattern) => Wildcard.match(rule.pattern, pattern))) {
    out.push({ permission: "bash", pattern: rule.pattern, action: "allow" })
  }
  return out
}

function clampAskBashList(rules: Permission.Ruleset): Permission.Ruleset {
  return rules.filter((rule) => Wildcard.match("bash", rule.permission)).flatMap(clampAskBashRule)
}

function reapplyAskBashEnvGuards(current: Permission.Ruleset, clamped: Permission.Ruleset): Permission.Ruleset {
  const out: Permission.Rule[] = []
  for (const guardRule of readOnlyBashEnvRules) {
    if (Permission.evaluate("bash", guardRule.pattern, current).action === "allow") {
      out.push(guardRule)
    }
  }
  for (const rule of clamped) {
    if (rule.action !== "allow") continue
    if (readOnlyBashEnvRules.some((guardRule) => Wildcard.match(rule.pattern, guardRule.pattern))) {
      out.push({ permission: "bash", pattern: rule.pattern, action: "ask" })
    }
  }
  return out
}

function hardenAskBash(user: Permission.Ruleset, perAgent: Permission.Ruleset): Permission.Ruleset {
  const agentClamped = clampAskBashList(perAgent)
  const withAgent = [...readOnlyBashRules, ...agentClamped]
  const agentEnv = reapplyAskBashEnvGuards(withAgent, agentClamped)

  // Global user config only tightens ask bash via denies (and any allowlist
  // baseline that starts with a bash deny); standalone global ask/allow rules
  // do not override ask's read-only baseline.
  const userBash = user.filter((rule) => Wildcard.match("bash", rule.permission))
  const firstDeny = userBash.findIndex((rule) => rule.action === "deny")
  const userClamped = firstDeny === -1 ? [] : userBash.slice(firstDeny).flatMap(clampAskBashRule)
  const withUser = [...withAgent, ...agentEnv, ...userClamped]
  const userEnv = userClamped.length > 0 ? reapplyAskBashEnvGuards(withUser, userClamped) : []

  return [...withUser, ...userEnv, ...readOnlyBashBlocklistRules]
}

export function hardenExplore(
  key: string,
  item: { permission: Permission.Ruleset },
  ...explicit: Permission.Ruleset[]
) {
  if (key !== "explore") return
  item.permission = Permission.merge(
    item.permission,
    Permission.fromConfig({ bash: exploreBash }),
    // Hardening is a ceiling, so retain any stricter user-authored denies.
    ...explicit.map(denies),
  )
}

export function hardenAsk(
  key: string,
  item: { native?: boolean; permission: Permission.Ruleset },
  kilo: Pick<KiloData, "mcpRules" | "board"> = { mcpRules: {}, board: false },
  user: Permission.Ruleset = [],
  perAgent: Permission.Ruleset = [],
) {
  if (key !== "ask") return
  if (item.native !== true) return

  const guard = askGuard(kilo.mcpRules, kilo.board)
  const mcpKeys = Object.keys(kilo.mcpRules)
  // Keep pattern-scoped guard permissions (`external_directory`) out of blanket
  // `known` expansion so per-agent `"*": "allow"` or `external_directory: "allow"`
  // cannot override askGuard's workspace boundary (`[Truncate.GLOB]: "allow"`).
  const known = new Set(
    guard
      .map((rule) => rule.permission)
      .filter(
        (permission) =>
          permission !== "*" &&
          permission !== "external_directory" &&
          !Object.hasOwn(kilo.mcpRules, permission) &&
          !guarded.includes(permission) &&
          permission !== "edit",
      ),
  )

  const safeLayer = [
    ...guard.filter((rule) => rule.permission === "*" || known.has(rule.permission)),
    ...[user, perAgent].flatMap((rules) =>
      rules.flatMap((rule) =>
        [...known]
          .filter((permission) => Wildcard.match(permission, rule.permission))
          .map((permission) => ({ ...rule, permission })),
      ),
    ),
  ]

  // Global user denies (including catch-all `"*": "deny"` and wildcard permission
  // patterns like `"g*": "deny"`) remain a hard ceiling over per-agent allows on
  // safe tools, while preserving allowlist baselines inside `user` (e.g.
  // `{ "*": "deny", read: "allow" }` or `{ read: { "*": "deny", "src/*": "allow" } }`).
  const userKnownDenies: Permission.Rule[] = []
  for (const permission of known) {
    const userForPerm = user
      .filter((rule) => Wildcard.match(permission, rule.permission))
      .map((rule) => ({ ...rule, permission }))
    const firstDeny = userForPerm.findIndex((rule) => rule.action === "deny")
    if (firstDeny === -1) continue

    const tail = userForPerm.slice(firstDeny)
    const lastDeny = tail.findLastIndex((rule) => rule.action === "deny")
    const liftedByWildcard = tail
      .slice(lastDeny + 1)
      .some((rule) => rule.pattern === "*" && rule.action !== "deny")
    if (liftedByWildcard) continue

    userKnownDenies.push(...tail)
    // Preserve stricter per-agent denies/asks on patterns that `user` still allows.
    const perAgentTighten = perAgent
      .filter((rule) => Wildcard.match(permission, rule.permission) && rule.action !== "allow")
      .map((rule) => ({ ...rule, permission }))
    for (const rule of perAgentTighten) {
      if (rule.action === "deny") {
        userKnownDenies.push(rule)
        continue
      }
      if (rule.pattern === "*") {
        for (const allowed of tail) {
          if (allowed.action === "allow") {
            userKnownDenies.push({ permission, pattern: allowed.pattern, action: "ask" })
          }
        }
        continue
      }
      if (Permission.evaluate(permission, rule.pattern, [...safeLayer, ...userKnownDenies]).action === "allow") {
        userKnownDenies.push(rule)
      }
    }
  }

  // Keep read `.env` prompts from being auto-approved by broad catch-all allows,
  // while preserving stricter user/per-agent `ask` or `deny` rules.
  const effectiveSafe = [...safeLayer, ...userKnownDenies]
  const readEnvCeiling: Permission.Rule[] = []
  if (Permission.evaluate("read", ".env", effectiveSafe).action === "allow") {
    readEnvCeiling.push({ permission: "read", pattern: "*.env", action: "ask" })
  }
  if (Permission.evaluate("read", ".env.local", effectiveSafe).action === "allow") {
    readEnvCeiling.push({ permission: "read", pattern: "*.env.*", action: "ask" })
    if (Permission.evaluate("read", ".env.example", effectiveSafe).action === "allow") {
      readEnvCeiling.push({ permission: "read", pattern: "*.env.example", action: "allow" })
    }
  }

  // Re-apply askGuard's pattern-scoped `external_directory` ceiling (`Truncate.GLOB`
  // only) while honoring stricter user/per-agent denies and `Truncate.GLOB` asks.
  const externalDirLayer: Permission.Rule[] = [...guard.filter((rule) => rule.permission === "external_directory")]
  for (const rules of [user, perAgent]) {
    const extRules = rules
      .filter((rule) => Wildcard.match("external_directory", rule.permission))
      .map((rule) => ({ ...rule, permission: "external_directory" }))
    const lastDeny = extRules.findLastIndex((rule) => rule.action === "deny")
    const liftedByWildcard =
      lastDeny !== -1 && extRules.slice(lastDeny + 1).some((rule) => rule.pattern === "*" && rule.action !== "deny")
    for (const [index, rule] of extRules.entries()) {
      if (rule.action === "deny") {
        if (liftedByWildcard && index <= lastDeny) continue
        externalDirLayer.push(rule)
      } else if (rule.action === "ask" && Wildcard.match(Truncate.GLOB, rule.pattern)) {
        externalDirLayer.push({ permission: "external_directory", pattern: Truncate.GLOB, action: "ask" })
      }
    }
  }

  // Re-apply MCP `ask` ceilings so per-agent `"*": "allow"` cannot auto-approve
  // MCP servers, while still honoring explicit non-wildcard per-agent MCP tool
  // rules (e.g. `context7_query-docs`) and user/per-agent MCP denies.
  const mcpLayer: Permission.Rule[] = [...guard.filter((rule) => Object.hasOwn(kilo.mcpRules, rule.permission))]
  for (const rule of perAgent) {
    if (rule.action === "deny") {
      for (const mcpKey of mcpKeys) {
        if (Wildcard.match(mcpKey, rule.permission)) {
          mcpLayer.push({ ...rule, permission: mcpKey })
        }
      }
      if (
        !rule.permission.includes("*") &&
        !rule.permission.includes("?") &&
        mcpKeys.some((mcpKey) => Wildcard.match(rule.permission, mcpKey))
      ) {
        mcpLayer.push(rule)
      }
      continue
    }
    if (
      !rule.permission.includes("*") &&
      !rule.permission.includes("?") &&
      !guarded.includes(rule.permission) &&
      rule.permission !== "edit" &&
      mcpKeys.some((mcpKey) => Wildcard.match(rule.permission, mcpKey))
    ) {
      mcpLayer.push(rule)
    }
  }

  // Global user denies on MCP tools remain a hard ceiling even if per-agent
  // config tries to widen them (preserving allowlist baselines inside `user`).
  const userMcpDenies: Permission.Rule[] = []
  for (const mcpKey of mcpKeys) {
    const userForMcp = user
      .filter((rule) => Wildcard.match(mcpKey, rule.permission))
      .map((rule) => ({ ...rule, permission: mcpKey }))
    const firstDeny = userForMcp.findIndex((rule) => rule.action === "deny")
    if (firstDeny === -1) continue
    const lastDeny = userForMcp.findLastIndex((rule) => rule.action === "deny")
    const liftedByWildcard = userForMcp
      .slice(lastDeny + 1)
      .some((rule) => rule.pattern === "*" && rule.action !== "deny")
    if (liftedByWildcard) continue
    for (const rule of userForMcp.slice(firstDeny)) {
      if (rule.action === "deny") {
        userMcpDenies.push(rule)
      }
    }
  }
  for (const [index, rule] of user.entries()) {
    if (rule.action !== "deny") continue
    if (rule.permission === "*" || Wildcard.match("bash", rule.permission)) continue
    if (
      !rule.permission.includes("*") &&
      !rule.permission.includes("?") &&
      mcpKeys.some((mcpKey) => Wildcard.match(rule.permission, mcpKey))
    ) {
      const lifted = user
        .slice(index + 1)
        .some((next) => next.permission === rule.permission && next.pattern === "*" && next.action !== "deny")
      if (!lifted) {
        userMcpDenies.push(rule)
      }
    }
  }

  item.permission = Permission.merge(
    item.permission,
    safeLayer,
    userKnownDenies,
    readEnvCeiling,
    externalDirLayer,
    mcpLayer,
    userMcpDenies,
    hardenAskBash(user, perAgent),
    askEditGuard(),
    Permission.fromConfig({
      ...guardedDenies,
      task: "deny",
    }),
  )
}

function planGuard(worktree: string, mcp: Record<string, "allow" | "ask" | "deny"> = {}, enabled = false) {
  return Permission.fromConfig({
    "*": "deny",
    question: "allow",
    suggest: "allow",
    skill: "allow",
    plan_exit: "allow",
    open_plan: "allow",
    task: {
      "*": "allow",
      general: "deny",
    },
    bash: readOnlyBash,
    read: {
      "*": "allow",
      "*.env": "ask",
      "*.env.*": "ask",
      "*.env.example": "allow",
    },
    grep: "allow",
    glob: "allow",
    list: "allow",
    webfetch: "allow",
    websearch: "allow",
    semantic_search: "allow",
    external_directory: {
      [Truncate.GLOB]: "allow",
      [path.join(Global.Path.data, "plans", "*")]: "allow",
    },
    edit: planEditRules(worktree),
    ...mcp,
    ...board(enabled),
    ...guardedDenies,
  })
}

// Generate per-server MCP wildcard rules that allow MCP tools with user approval.
export function getMcpRules(cfg: Config.Info): Record<string, "allow" | "ask" | "deny"> {
  const rules: Record<string, "allow" | "ask" | "deny"> = {}
  for (const key of Object.keys(cfg.mcp ?? {})) {
    rules[pattern(key)] = "ask"
  }
  return rules
}

export interface KiloData {
  mcpRules: Record<string, "allow" | "ask" | "deny">
  defaultsPatch: Permission.Ruleset
  board: boolean
}

// Prepare kilo-specific data derived from config. Call once per state initialization.
export function prepare(cfg: Config.Info, flags: Pick<RuntimeFlags.Info, "experimentalSharedAgentBoard">): KiloData {
  const mcpRules = getMcpRules(cfg)
  const enabled = BoardEnabled.on(cfg, flags)
  const defaultsPatch = Permission.fromConfig({
    bash,
    ...board(enabled),
    recall: "ask",
    ...(Flag.KILO_CLIENT === "vscode" && cfg.experimental?.native_notebook_tools === true
      ? { notebook_read: "ask" as const, notebook_edit: "ask" as const, notebook_execute: "ask" as const }
      : {}),
    ...(Flag.KILO_CLIENT === "vscode" ? { browser_open: "ask" as const } : {}),
    // JetBrains surfaces a dedicated edit-approval card, so edits ask by default there.
    // This lives in the defaults layer (below user config) so global, project, per-agent,
    // and the plugin's Auto-Approve page all override it.
    ...(Flag.KILO_CLIENT === "jetbrains" ? { edit: "ask" as const } : {}),
    kilo_memory_recall: "ask",
    kilo_memory_save: "ask",
  })
  return { mcpRules, defaultsPatch, board: enabled }
}

export function cacheKey(cfg: Config.Info) {
  return JSON.stringify({
    agent: cfg.agent,
    default_agent: cfg.default_agent,
    mcp: cfg.mcp,
    mode: cfg.mode,
    permission: cfg.permission,
    native_notebook_tools: cfg.experimental?.native_notebook_tools,
    shared_agent_board: cfg.shared_agent_board,
    references: cfg.references,
    reference: cfg.reference,
  })
}

// Map "build" config key to "code" for backward compatibility.
export function resolveKey(name: string): string {
  return name === "build" ? "code" : name
}

// Remap "build" → "code" in agent config entries for backward compat in the config loop.
export function preprocessConfig<T>(agentConfig: Record<string, T>): Record<string, T> {
  const result: Record<string, T> = {}
  for (const [key, value] of Object.entries(agentConfig)) {
    result[key === "build" ? "code" : key] = value
  }
  return result
}

// Lift Kilo-internal metadata onto typed agent fields and remove it from `options`.
// Older org modes and marketplace agents stored `displayName`/`source` inside the
// `options` record, which is otherwise forwarded verbatim to the provider as request
// parameters. Promoting then deleting them keeps `options` provider-clean at the source
// (the request boundary still strips as a safety net).
export function processConfigItem(item: {
  options: Record<string, unknown>
  displayName?: string
  source?: string
  deprecated?: boolean
}) {
  if (!item.displayName && typeof item.options?.displayName === "string") {
    item.displayName = item.options.displayName
  }
  if (!item.source && typeof item.options?.source === "string") {
    item.source = item.options.source
  }
  if (item.options) {
    delete item.options.displayName
    delete item.options.source
  }
}

const locked = new Set(["compaction", "title", "summary"])

function hardRules() {
  return Permission.fromConfig({
    "*": "deny",
  })
}

export function harden(item?: { name: string; permission: Permission.Ruleset }) {
  if (!item) return
  if (!locked.has(item.name)) return
  item.permission = hardRules()
}

export function hardenSystemAgents<T extends { name: string; permission: Permission.Ruleset }>(
  agents: Record<string, T>,
) {
  for (const [key, item] of Object.entries(agents)) {
    if (locked.has(key)) {
      item.permission = hardRules()
      continue
    }
    harden(item)
  }
}

// Returns experimental_telemetry config for generate calls.
// AI SDK span recording (ai.* / gen_ai.*) is disabled.
export function telemetryOptions(_cfg: Config.Info) {
  return { isEnabled: false as const }
}

// Patch the base agents map in-place with all kilo-specific changes:
// - Rename build → code
// - Patch plan with readOnlyBash, mcpRules, .kilo paths
// - Patch explore permissions and prompt
// - Patch appropriate agents with semantic_search
// - Add debug, orchestrator, ask agents
export function patchAgents(
  agents: Record<
    string,
    {
      name: string
      displayName?: string
      source?: string
      description?: string
      deprecated?: boolean
      mode: "subagent" | "primary" | "all"
      native?: boolean
      hidden?: boolean
      topP?: number
      temperature?: number
      color?: string
      permission: Permission.Ruleset
      model?: { modelID: string; providerID: string }
      variant?: string
      prompt?: string
      options: Record<string, unknown>
      steps?: number
    }
  >,
  defaults: Permission.Ruleset,
  user: Permission.Ruleset,
  kilo: KiloData,
  worktree: string,
  whitelistedDirs: string[],
) {
  const enabled = kilo.board
  // Rename "build" → "code" for backward compatibility
  if (agents.build) {
    agents.code = {
      ...agents.build,
      name: "code",
      permission: Permission.merge(
        defaults,
        agents.build.permission,
        user,
        Permission.fromConfig({ semantic_search: "allow" }),
      ),
    }
    delete agents.build
  }

  // Patch plan mode
  if (agents.plan) {
    const guard = planGuard(worktree, kilo.mcpRules, enabled)
    agents.plan = {
      ...agents.plan,
      description: "Plan mode. Can only edit plan files; all other filesystem mutations are denied.",
      permission: Permission.merge(
        defaults,
        guard,
        user,
        baseline(guard, user, kilo.mcpRules),
        planEditGuard(worktree),
        restrictions(user),
      ),
    }
  }

  // Patch explore permissions and prompt
  if (agents.explore) {
    agents.explore = {
      ...agents.explore,
      description: `${agents.explore.description} Bash is limited to an allowlist of read-only commands. For required scripts, tests, or binary-analysis commands outside that allowlist, select an available agent whose permissions allow them while preserving the requested no-change scope.`,
      permission: Permission.merge(
        defaults,
        Permission.fromConfig({
          "*": "deny",
          grep: "allow",
          glob: "allow",
          list: "allow",
          skill: "allow",
          webfetch: "allow",
          websearch: "allow",
          semantic_search: "allow",
          read: "allow",
          ...board(enabled),
          external_directory: {
            // Mirror upstream explore's shape: the outer "*": "deny" above wins
            // over defaults' external_directory rules via findLast, so re-apply
            // the full whitelist (Truncate.GLOB, tmp, skill, config, globalDirs)
            // here. Upstream adds these inline in agent.ts; we do the same from
            // within the patch.
            "*": "ask",
            ...Object.fromEntries(whitelistedDirs.map((dir) => [dir, "allow"])),
          },
        }),
        user,
        // Explore is always delegated, so user allows cannot make its shell writable.
        Permission.fromConfig({ bash: exploreBash }),
        denies(user),
      ),
      prompt: PROMPT_EXPLORE,
    }
  }

  // Add debug agent
  agents.debug = {
    name: "debug",
    description: "Diagnose and fix software issues with systematic debugging methodology.",
    prompt: PROMPT_DEBUG,
    options: {},
    permission: Permission.merge(
      defaults,
      Permission.fromConfig({
        question: "allow",
        suggest: "allow",
        plan_enter: "allow",
        semantic_search: "allow",
      }),
      user,
    ),
    mode: "primary",
    native: true,
  }

  // Add orchestrator agent
  agents.orchestrator = {
    name: "orchestrator",
    description: "Coordinate complex tasks by delegating to specialized agents in parallel.",
    prompt: PROMPT_ORCHESTRATOR,
    options: {},
    permission: Permission.merge(
      defaults,
      Permission.fromConfig({
        "*": "deny",
        read: "allow",
        grep: "allow",
        glob: "allow",
        list: "allow",
        question: "allow",
        skill: "allow",
        suggest: "allow",
        task: "allow",
        todoread: "allow",
        todowrite: "allow",
        webfetch: "allow",
        websearch: "allow",
        ...board(enabled),
        external_directory: {
          [Truncate.GLOB]: "allow",
        },
      }),
      user,
      // Enforce bash deny after user so user config cannot re-enable shell
      Permission.fromConfig({
        bash: "deny",
      }),
    ),
    mode: "primary",
    native: true,
    deprecated: true,
  }

  // Add ask agent
  const guard = askGuard(kilo.mcpRules, enabled)
  agents.ask = {
    name: "ask",
    description: "Get answers and explanations without making changes to the codebase.",
    prompt: mermaidClients.has(Flag.KILO_CLIENT)
      ? PROMPT_ASK
      : PROMPT_ASK.replace(
          "- Use Mermaid diagrams when they help clarify your response",
          "- Use plain-text or ASCII diagrams when they help clarify your response. The CLI cannot render Mermaid diagrams. Only provide Mermaid source when the user explicitly requests it",
        ),
    options: {},
    permission: Permission.merge(
      defaults,
      guard,
      user,
      baseline(guard, user, kilo.mcpRules),
      askEditGuard(),
      denies(user),
    ),
    mode: "primary",
    native: true,
  }

  hardenSystemAgents(agents)
}

export const RemoveError = NamedError.create("AgentRemoveError", {
  name: Schema.String,
  message: Schema.String,
})

/**
 * Remove a custom agent by deleting its markdown source file, removing it from
 * config-backed agent entries, and/or removing it from legacy .kilocodemodes YAML files.
 * Scans the selected writable config scope, or every scope when none is selected.
 */
export async function remove(input: {
  name: string
  agent?: AgentInfo
  dirs: string[]
  directory: string
  worktree?: string
  scope?: "global" | "project"
}) {
  if (!input.agent) throw new RemoveError({ name: input.name, message: "agent not found" })
  if (input.agent.native) throw new RemoveError({ name: input.name, message: "cannot remove native agent" })
  // Prevent removal of organization-managed agents
  if (input.agent.source === "organization" || input.agent.options?.source === "organization")
    throw new RemoveError({
      name: input.name,
      message: "cannot remove organization agent — manage it from the cloud dashboard",
    })

  const { unlink, writeFile } = await import("fs/promises")
  let found = false
  const result = await KilocodeConfigSources.list({ directory: input.directory, worktree: input.worktree })
  const sources = result.sources.filter((source) => !input.scope || source.scope === input.scope)
  const roots = new Set(
    sources.flatMap((source) => {
      if (!source.path) return []
      if (source.kind === "config-dir") return [source.path]
      if (source.kind === "global-file") return [path.dirname(source.path)]
      return []
    }),
  )
  const dirs = input.scope ? input.dirs.filter((dir) => roots.has(dir)) : input.dirs

  // 1. Delete .md files from config directories
  const patterns = ["{agent,agents}/**/" + input.name + ".md", "{mode,modes}/" + input.name + ".md"]
  for (const dir of dirs) {
    for (const pattern of patterns) {
      const matches = await Glob.scan(pattern, { cwd: dir, absolute: true, dot: true })
      for (const file of matches) {
        if (await Bun.file(file).exists()) {
          await unlink(file)
          found = true
        }
      }
    }
  }

  if (await removeConfigAgent(input.name, sources)) found = true

  // 2. Remove from legacy .kilocodemodes YAML files (read by ModesMigrator)
  const { ModesMigrator } = await import("@/kilocode/modes-migrator")
  const { KilocodePaths } = await import("@/kilocode/paths")
  const os = await import("os")
  const matter = (await import("gray-matter")).default
  const home = os.default.homedir()
  const legacy = [
    {
      scope: "global" as const,
      file: path.join(KilocodePaths.vscodeGlobalStorage(), "settings", "custom_modes.yaml"),
    },
    {
      scope: "global" as const,
      file: path.join(home, ".kilocode", "cli", "global", "settings", "custom_modes.yaml"),
    },
    { scope: "global" as const, file: path.join(home, ".kilocodemodes") },
    { scope: "project" as const, file: path.join(input.directory, ".kilocodemodes") },
  ]

  for (const item of legacy) {
    if (input.scope && item.scope !== input.scope) continue
    const modes = await ModesMigrator.readModesFile(item.file)
    if (!modes.length) continue

    const filtered = modes.filter((m: { slug: string }) => m.slug !== input.name)
    if (filtered.length === modes.length) continue

    // Rewrite the file without the removed mode
    const yaml = matter
      .stringify("", { customModes: filtered })
      .replace(/^---\n/, "")
      .replace(/\n---\n?$/, "")
    await writeFile(item.file, yaml)
    found = true
  }

  if (!found) throw new RemoveError({ name: input.name, message: "no agent file found on disk" })
}

async function removeConfigAgent(name: string, sources: KilocodeConfigSources.Source[]) {
  const files = sources
    .filter((source) => source.exists && source.editable && source.path && source.kind.endsWith("-file"))
    .map((source) => source.path!)
  let found = false

  for (const file of new Set(files)) {
    const cfg = Bun.file(file)
    if (!(await cfg.exists())) continue

    const text = await cfg.text()
    const root = parseJsonc(text)
    if (!root?.agent || !Object.hasOwn(root.agent, name)) continue

    const opts = { formattingOptions: { insertSpaces: true, tabSize: 2 } }
    const next = applyEdits(text, modify(text, ["agent", name], undefined, opts))
    const parsed = parseJsonc(next)
    const final =
      parsed.default_agent === name ? applyEdits(next, modify(next, ["default_agent"], undefined, opts)) : next
    await Bun.write(file, final)
    found = true
  }

  return found
}

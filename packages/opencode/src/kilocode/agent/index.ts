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

export const readOnlyBash: Record<string, "allow" | "ask" | "deny"> = {
  "*": "deny",
  ...readable,
  "git *": "deny",
  ...gitReads,
  // The git allows above would otherwise win by last match, so the environment
  // file rules land after them. The same level the read rule applies.
  ...envGuards(guardedReads, "ask"),
  "gh *": "ask",
  ...gh,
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
  // The git readers admit flags that write a file or exec a program. `--output`
  // writes the log/show/diff result, and `ls-remote` accepts a program to run on
  // the other side of the connection.
  "git *--output*": "deny",
  "git *--upload-p*": "deny",
  // Git accepts unambiguous long-flag abbreviations, so `--upload`,
  // `--upl`, and `--u` all reach --upload-pack on ls-remote (its only
  // `--u*` option); the prefix forms need their own rule.
  "git ls-remote *--u*": "deny",
  "git *--exec*": "deny",
  // `--exe` is ls-remote's shortest unambiguous abbreviation of --exec
  // (--ex is ambiguous with --exit-code and git rejects it), and it
  // matches neither rule above, so it needs its own.
  "git ls-remote *--exe*": "deny",
  // The `-v` allow on `git remote` is meant for listing, so a write subcommand
  // after it has to be denied explicitly.
  "git remote * add *": "deny",
  "git remote * rename *": "deny",
  "git remote * remove *": "deny",
  "git remote * rm *": "deny",
  "git remote * set-*": "deny",
  "git remote * prune *": "deny",
  "git remote * update*": "deny",
  // Likewise the `-a`/`-r`/`--list` allows on `git branch` are for listing, but
  // a delete/move/copy/upstream flag after them still mutates refs or config.
  // Each flag is space-anchored so `--merged` and similar list filters survive.
  // Long flags use their shortest unambiguous prefix (git accepts any
  // unambiguous abbreviation): --d/--e/--t/--u/--cop/--cr/--forc/--mo/--se
  // for branch, where --forc (not --f/--fo) avoids colliding with --format.
  "git branch * -d*": "deny",
  "git branch * -D*": "deny",
  "git branch * --d*": "deny",
  "git branch * -m*": "deny",
  "git branch * -M*": "deny",
  "git branch * --mo*": "deny",
  "git branch * -c*": "deny",
  "git branch * -C*": "deny",
  "git branch * --cop*": "deny",
  "git branch * -u*": "deny",
  "git branch * --se*": "deny",
  "git branch * --u*": "deny",
  "git branch * --e*": "deny",
  "git branch * -t*": "deny",
  "git branch * --t*": "deny",
  // `-f`/`--force` reset refs even after a list flag, and --create-reflog
  // mutates config; both are in BRANCH_WRITE (sandbox/git.ts).
  "git branch * -f*": "deny",
  "git branch * --forc*": "deny",
  "git branch * --cr*": "deny",
  // Likewise `git tag -l` is only listing; any TAG_WRITE flag after it
  // (sandbox/git.ts) annotates, signs, or deletes tags. Long flags use
  // their shortest unambiguous prefixes (--a/--cl/--cr/--d/--e/--fi/
  // --forc/--lo/--mes/--si), which no TAG_READ long flag collides with.
  "git tag * -a*": "deny",
  "git tag * -d*": "deny",
  "git tag * -e*": "deny",
  "git tag * -f*": "deny",
  "git tag * -m*": "deny",
  "git tag * -s*": "deny",
  "git tag * -u*": "deny",
  "git tag * -F*": "deny",
  "git tag * --a*": "deny",
  "git tag * --cl*": "deny",
  "git tag * --cr*": "deny",
  "git tag * --d*": "deny",
  "git tag * --e*": "deny",
  "git tag * --fi*": "deny",
  "git tag * --forc*": "deny",
  "git tag * --lo*": "deny",
  "git tag * --mes*": "deny",
  "git tag * --si*": "deny",
  // Clustered short options (`-lm`, `-af`, `-lnm`): the write letter is not
  // first in its token, so the space-anchored ` -w*` rules above miss it
  // (sandbox/git.ts `expand()` splits clusters; these patterns approximate
  // that here). `?` matches one character; the trailing-space and EOS
  // forms cover the cluster token ending mid-command or at end of input,
  // and requiring the space/EOS right after the write letter keeps read
  // longs such as --merged/--format/--points-at from matching.
  "git tag * -?a *": "deny",
  "git tag * -?a": "deny",
  "git tag * -??a *": "deny",
  "git tag * -??a": "deny",
  "git tag * -?d *": "deny",
  "git tag * -?d": "deny",
  "git tag * -??d *": "deny",
  "git tag * -??d": "deny",
  "git tag * -?e *": "deny",
  "git tag * -?e": "deny",
  "git tag * -??e *": "deny",
  "git tag * -??e": "deny",
  "git tag * -?f *": "deny",
  "git tag * -?f": "deny",
  "git tag * -??f *": "deny",
  "git tag * -??f": "deny",
  "git tag * -?m *": "deny",
  "git tag * -?m": "deny",
  "git tag * -??m *": "deny",
  "git tag * -??m": "deny",
  "git tag * -?s *": "deny",
  "git tag * -?s": "deny",
  "git tag * -??s *": "deny",
  "git tag * -??s": "deny",
  "git tag * -?u *": "deny",
  "git tag * -?u": "deny",
  "git tag * -??u *": "deny",
  "git tag * -??u": "deny",
  "git tag * -?F *": "deny",
  "git tag * -?F": "deny",
  "git tag * -??F *": "deny",
  "git tag * -??F": "deny",
  "git branch * -?c *": "deny",
  "git branch * -?c": "deny",
  "git branch * -??c *": "deny",
  "git branch * -??c": "deny",
  "git branch * -?C *": "deny",
  "git branch * -?C": "deny",
  "git branch * -??C *": "deny",
  "git branch * -??C": "deny",
  "git branch * -?d *": "deny",
  "git branch * -?d": "deny",
  "git branch * -??d *": "deny",
  "git branch * -??d": "deny",
  "git branch * -?D *": "deny",
  "git branch * -?D": "deny",
  "git branch * -??D *": "deny",
  "git branch * -??D": "deny",
  "git branch * -?f *": "deny",
  "git branch * -?f": "deny",
  "git branch * -??f *": "deny",
  "git branch * -??f": "deny",
  "git branch * -?m *": "deny",
  "git branch * -?m": "deny",
  "git branch * -??m *": "deny",
  "git branch * -??m": "deny",
  "git branch * -?M *": "deny",
  "git branch * -?M": "deny",
  "git branch * -??M *": "deny",
  "git branch * -??M": "deny",
  "git branch * -?t *": "deny",
  "git branch * -?t": "deny",
  "git branch * -??t *": "deny",
  "git branch * -??t": "deny",
  "git branch * -?u *": "deny",
  "git branch * -?u": "deny",
  "git branch * -??u *": "deny",
  "git branch * -??u": "deny",
  // Deeper clusters and `=`-attached values (`-aaad`, `-lm=release`):
  // same shapes with one more leading short flag, or the write letter
  // carrying an attached `=value`. Patterns still approximate `expand()`
  // (depth continues below; durable fix: route through sandbox `mutates()`).
  "git tag * -?a=*": "deny",
  "git tag * -??a=*": "deny",
  "git tag * -???a *": "deny",
  "git tag * -???a": "deny",
  "git tag * -?d=*": "deny",
  "git tag * -??d=*": "deny",
  "git tag * -???d *": "deny",
  "git tag * -???d": "deny",
  "git tag * -?e=*": "deny",
  "git tag * -??e=*": "deny",
  "git tag * -???e *": "deny",
  "git tag * -???e": "deny",
  "git tag * -?f=*": "deny",
  "git tag * -??f=*": "deny",
  "git tag * -???f *": "deny",
  "git tag * -???f": "deny",
  "git tag * -?m=*": "deny",
  "git tag * -??m=*": "deny",
  "git tag * -???m *": "deny",
  "git tag * -???m": "deny",
  "git tag * -?s=*": "deny",
  "git tag * -??s=*": "deny",
  "git tag * -???s *": "deny",
  "git tag * -???s": "deny",
  "git tag * -?u=*": "deny",
  "git tag * -??u=*": "deny",
  "git tag * -???u *": "deny",
  "git tag * -???u": "deny",
  "git tag * -?F=*": "deny",
  "git tag * -??F=*": "deny",
  "git tag * -???F *": "deny",
  "git tag * -???F": "deny",
  "git branch * -?c=*": "deny",
  "git branch * -??c=*": "deny",
  "git branch * -???c *": "deny",
  "git branch * -???c": "deny",
  "git branch * -?C=*": "deny",
  "git branch * -??C=*": "deny",
  "git branch * -???C *": "deny",
  "git branch * -???C": "deny",
  "git branch * -?d=*": "deny",
  "git branch * -??d=*": "deny",
  "git branch * -???d *": "deny",
  "git branch * -???d": "deny",
  "git branch * -?D=*": "deny",
  "git branch * -??D=*": "deny",
  "git branch * -???D *": "deny",
  "git branch * -???D": "deny",
  "git branch * -?f=*": "deny",
  "git branch * -??f=*": "deny",
  "git branch * -???f *": "deny",
  "git branch * -???f": "deny",
  "git branch * -?m=*": "deny",
  "git branch * -??m=*": "deny",
  "git branch * -???m *": "deny",
  "git branch * -???m": "deny",
  "git branch * -?M=*": "deny",
  "git branch * -??M=*": "deny",
  "git branch * -???M *": "deny",
  "git branch * -???M": "deny",
  "git branch * -?t=*": "deny",
  "git branch * -??t=*": "deny",
  "git branch * -???t *": "deny",
  "git branch * -???t": "deny",
  "git branch * -?u=*": "deny",
  "git branch * -??u=*": "deny",
  "git branch * -???u *": "deny",
  "git branch * -???u": "deny",
  // Depth-4 clusters (`-rrrrD`, `-lllld`) and deeper `=`-attached
  // forms: the glob limitation is now clusters with 5+ leading read
  // letters, which remain for the sandbox `mutates()` routing above.
  "git tag * -????a *": "deny",
  "git tag * -????a": "deny",
  "git tag * -????d *": "deny",
  "git tag * -????d": "deny",
  "git tag * -????e *": "deny",
  "git tag * -????e": "deny",
  "git tag * -????f *": "deny",
  "git tag * -????f": "deny",
  "git tag * -????m *": "deny",
  "git tag * -????m": "deny",
  "git tag * -????s *": "deny",
  "git tag * -????s": "deny",
  "git tag * -????u *": "deny",
  "git tag * -????u": "deny",
  "git tag * -????F *": "deny",
  "git tag * -????F": "deny",
  "git tag * -???a=*": "deny",
  "git tag * -????a=*": "deny",
  "git tag * -???d=*": "deny",
  "git tag * -????d=*": "deny",
  "git tag * -???e=*": "deny",
  "git tag * -????e=*": "deny",
  "git tag * -???f=*": "deny",
  "git tag * -????f=*": "deny",
  "git tag * -???m=*": "deny",
  "git tag * -????m=*": "deny",
  "git tag * -???s=*": "deny",
  "git tag * -????s=*": "deny",
  "git tag * -???u=*": "deny",
  "git tag * -????u=*": "deny",
  "git tag * -???F=*": "deny",
  "git tag * -????F=*": "deny",
  "git branch * -????c *": "deny",
  "git branch * -????c": "deny",
  "git branch * -????C *": "deny",
  "git branch * -????C": "deny",
  "git branch * -????d *": "deny",
  "git branch * -????d": "deny",
  "git branch * -????D *": "deny",
  "git branch * -????D": "deny",
  "git branch * -????f *": "deny",
  "git branch * -????f": "deny",
  "git branch * -????m *": "deny",
  "git branch * -????m": "deny",
  "git branch * -????M *": "deny",
  "git branch * -????M": "deny",
  "git branch * -????t *": "deny",
  "git branch * -????t": "deny",
  "git branch * -????u *": "deny",
  "git branch * -????u": "deny",
  "git branch * -???c=*": "deny",
  "git branch * -????c=*": "deny",
  "git branch * -???C=*": "deny",
  "git branch * -????C=*": "deny",
  "git branch * -???d=*": "deny",
  "git branch * -????d=*": "deny",
  "git branch * -???D=*": "deny",
  "git branch * -????D=*": "deny",
  "git branch * -???f=*": "deny",
  "git branch * -????f=*": "deny",
  "git branch * -???m=*": "deny",
  "git branch * -????m=*": "deny",
  "git branch * -???M=*": "deny",
  "git branch * -????M=*": "deny",
  "git branch * -???t=*": "deny",
  "git branch * -????t=*": "deny",
  "git branch * -???u=*": "deny",
  "git branch * -????u=*": "deny",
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

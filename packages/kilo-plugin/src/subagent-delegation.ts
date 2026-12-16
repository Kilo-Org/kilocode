import { SystemPart } from "@opencode/ai/effect"
import { CodeModeAgents } from "@opencode/core/codemode/agents"
import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { ClaudeSystemPrompt } from "@opencode/core/plugin/provider/claude-agent/language-model/system-prompt"
import { define } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Effect, Option, Schema } from "effect"
import { explicitStart, swarmDescription, swarmSession } from "./agent-manager/enabled"
import SWARM_START from "./agent-manager/swarm-start.txt"

const upstreamOptIn = /(?:^|\n{2,})# Delegation\n\nDo not spawn subagents unless[^\n]+\.(?=\n|$)/

const sources = Schema.decodeUnknownOption(Schema.Struct({
  experimental: Schema.Struct({ instructions: Schema.Array(Schema.Struct({ key: Schema.String, text: Schema.String })) }),
}))
const discovery = "Inside execute, llm() makes a tool-free model call without history; agent() runs a child session and waits for it. Use agent() or reusable agent.start() workers only for requested parallel or multi-agent work or workflows. Load the available codemode-agents skill for signatures, model variants and examples before using these helpers."
const skillEntry = /^  <skill>\n    <id>codemode-agents<\/id>\n    <name>Code Mode agents<\/name>\n    <description>.*<\/description>\n  <\/skill>\n?/m

function prepareDelegation(event: SessionHooks["context"], managed: boolean, guides: Guides, builtin: boolean) {
  const tool = event.tools.agent_manager
  if (tool && managed)
    event.tools.agent_manager = { ...tool, description: tool.description.replace(explicitStart, SWARM_START.trim()) }
  const guide = currentGuide(event, guides, builtin)
  let initial = false
  let worktrees = !!tool
  for (const [index, part] of event.system.entries()) {
    const meta = sources(part.metadata)
    if (Option.isNone(meta)) continue
    // Code Mode lists every tool namespace, even when the full signature doesn't fit.
    const catalog = meta.value.experimental.instructions.find((item) => item.key === "core/codemode")
    if (managed && "execute" in event.tools && catalog?.text.includes("\n- agent_manager (")) {
      worktrees = true
      replace(event, index, catalog.text, catalog.text.replace(explicitStart, SWARM_START.trim()))
    }
    // This is the session's initial guide, even after an agent or permission change.
    const baseline = meta.value.experimental.instructions.find((item) => item.key === "core/codemode-agents")
    if (baseline?.text) {
      initial = true
      replace(event, index, baseline.text, guide.text)
    }
    const skills = meta.value.experimental.instructions.find((item) => item.key === "core/skill-guidance")
    if (builtin && skills?.text) replace(event, index, skills.text, skills.text.replace(skillEntry, ""))
  }
  if (!initial && guide.updated && guide.text) append(event, guide.text)
  return managed && worktrees
}

type Guides = { full: string; llmOnly: string; removed: string }

// Unlike the keyed baseline, updates persist the rendered text. Match just the four
// paragraphs emitted by v2.4.3 when Code Mode was first enabled mid-session.
const legacyGuide = /^## agent\(\) and llm\(\) in Code Mode\n\nScripts you run with `execute` also have these globals:\n- `await agent\(.*\n- `await llm\(.*\n\nFor speed, .*\n\nEach `agent\(\)` is a full subagent run\..*$/m
const legacyRemoval = "agent() and llm() are no longer available in Code Mode scripts."

// Project one current guide into the request. Core replays previous guides as chronological
// system messages, sometimes alongside other instructions. Never edit stored history.
function currentGuide(event: SessionHooks["context"], guides: Guides, builtin: boolean) {
  const updates = [guides.full, guides.llmOnly, guides.removed, legacyRemoval]
  let active: boolean | undefined
  event.messages = event.messages.flatMap((message) => {
    if (message.role !== "system" || message.tools || message.content.length !== 1) return [message]
    const part = message.content[0]
    if (part?.type !== "text") return [message]
    const match = updates.find((guide) => part.text.includes(guide)) ?? legacyGuide.exec(part.text)?.[0]
    if (match) active = match !== guides.removed && match !== legacyRemoval
    const rest = match ? part.text.replace(match, "") : part.text
    const text = builtin ? rest.replace(skillEntry, "") : rest
    if (text === part.text) return [message]
    return text.trim() ? [{ ...message, content: [{ ...part, text: text.trim() }] }] : []
  })
  const enabled = "execute" in event.tools && active !== false
  const text = "subagent" in event.tools ? discovery : guides.llmOnly
  return { updated: active !== undefined, text: enabled ? text : "" }
}

function append(event: SessionHooks["context"], text: string) {
  // The Claude Agent driver uses the instructions its provider hook already collected.
  const instructions = event.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION]
  if (typeof instructions === "string") {
    event.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION] = [instructions, text].filter(Boolean).join("\n\n")
    return
  }
  event.system.push(SystemPart.make(text))
}

function replace(event: SessionHooks["context"], index: number, before: string, after: string) {
  const part = event.system[index]
  if (!part || before === after || !part.text.includes(before)) return
  event.system[index] = { ...part, text: part.text.replace(before, () => after) }
  const instructions = event.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION]
  if (typeof instructions === "string")
    event.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION] = instructions.replace(before, () => after)
}

const policy = {
  only_when_asked: "Work solo unless the user explicitly requests agents for this task.",
  auto: "Handle routine work yourself. Delegate without waiting for an explicit request only when substantial independent work would materially save time or independent verification would materially improve the answer.",
  prefer_parallel: "Prefer background agents for independent investigations, changes, or verification. Start useful independent work early without waiting for an explicit request.",
}

function guidanceFor(mode: keyof typeof policy, worktrees: boolean) {
  const guidance = `# Kilo delegation
- ${policy[mode]} Respect the user's, project's, and agent's specific instructions. If the user asks to work solo, do not delegate.
- Every subagent runs in the background and reports each time it goes idle. When delegating, give each a clear scope, the context it needs, and an expected result. Continue with non-overlapping work while it runs.
- Handle quick lookups and tightly coupled work directly. Do not duplicate work, assign overlapping edits, or expand the user's scope. Integrate needed results before reporting the task complete.`
  if (!worktrees) return guidance
  return `${guidance}

# Agent Manager worktrees
If one task and its related edits fit the current checkout, implement, verify and open the requested PR here. Assigned workers finish here without delegating their assignment.
For conflicting work, multiple independent changes or explicitly requested isolation, load \`swarm-worktrees\` before editing or switching branches. Preserve existing work and respect solo or local instructions.
In worker assignments, give the absolute path and relevant section of existing plans and documents instead of pasting their contents. You can use the supplied shared scratchpad before or after delegation for notes, instructions, skills, decisions or scripts.
Carry the user's established PR goal into worker prompts for clearly related follow-ups. Honor local-only or draft limits. Merging requires explicit authorization.
<available_skills>
  <skill>
    <id>swarm-worktrees</id>
    <name>swarm-worktrees</name>
    <description>${swarmDescription}</description>
  </skill>
</available_skills>`
}

export const KiloSubagentDelegationPlugin = define({
  id: "kilocode.subagent-delegation",
  effect: Effect.fn("KiloSubagentDelegationPlugin")(function* (ctx) {
    const source = CodeModeAgents.instructions(true)[0]!
    const readGuide = Schema.decodeUnknownSync(Schema.NonEmptyString)
    const full = readGuide(yield* source.read)
    const llmOnly = readGuide(yield* CodeModeAgents.instructions(true, false)[0]!.read)
    const guides = { full, llmOnly, removed: source.removed(full)! }
    const config = yield* Effect.serviceOption(Config.Service)
    const hook = (event: SessionHooks["context"]) =>
      Effect.gen(function* () {
        const mode = Option.isSome(config) ? KiloConfigPolicy.subagentDelegation(yield* config.value.entries()) : "auto"
        const managed =
          mode !== "only_when_asked" &&
          ("agent_manager" in event.tools || "execute" in event.tools) &&
          (yield* swarmSession(ctx, event.sessionID))
        // Hiding the skill in the registry tells resumed sessions it was removed and must not be used.
        // Keep it loadable and hide only the duplicate listing in the rendered request.
        const skills = yield* ctx.skill.list().pipe(Effect.orDie)
        const builtin = skills.data.some((skill) =>
          skill.id === "codemode-agents" && skill.path === "skill://codemode-agents/SKILL.md"
        )
        const worktrees = prepareDelegation(event, managed, guides, builtin)
        const template = event.system[0]
        // All three request kinds render the same model template, so remove the known conflict everywhere to keep
        // their prompts consistent. A custom agent prompt keeps its own wording either way.
        if (template && upstreamOptIn.test(template.text)) {
          const agent = yield* ctx.agent.get({ agentID: event.agent }).pipe(Effect.option)
          if (Option.isSome(agent) && !agent.value.data.system)
            event.system[0] = { ...template, text: template.text.replace(upstreamOptIn, "") }
        }
        // Only offer the policy when this request offers the tool.
        if (!("subagent" in event.tools) && !worktrees) return
        append(event, guidanceFor(mode, worktrees))
      })
    yield* ctx.session.hook("context", hook)
    yield* ctx.session.hook("compaction", hook)
    yield* ctx.session.hook("generate", hook)
  }),
})

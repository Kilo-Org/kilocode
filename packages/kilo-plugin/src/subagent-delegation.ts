import { SystemPart } from "@opencode/ai/effect"
import { Config } from "@opencode/core/config"
import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { ClaudeSystemPrompt } from "@opencode/core/plugin/provider/claude-agent/language-model/system-prompt"
import { define } from "@opencode/plugin/effect/plugin"
import type { SessionHooks } from "@opencode/plugin/effect/session"
import { Effect, Option, Schema } from "effect"

const upstreamOptIn = /(?:^|\n{2,})# Delegation\n\nDo not spawn subagents unless[^\n]+\.(?=\n|$)/

const sources = Schema.decodeUnknownOption(Schema.Struct({
  experimental: Schema.Struct({ instructions: Schema.Array(Schema.Struct({ key: Schema.String, text: Schema.String })) }),
}))
const discovery = "Inside execute, llm() makes a tool-free model call without history; agent() runs a child session and waits for it. Use agent() only for requested parallel or multi-agent work or workflows. Load the codemode-agents skill before using either for signatures, limits and examples."

// The full guide is already a discoverable skill. Only replace its keyed, unmodified instruction;
// project instructions and other plugins' edits to the assembled system part must survive.
function compactCodeModeGuide(event: SessionHooks["context"]) {
  for (const [index, part] of event.system.entries()) {
    const meta = sources(part.metadata)
    if (Option.isNone(meta)) continue
    const guide = meta.value.experimental.instructions.find((item) => item.key === "core/codemode-agents")
    if (!guide?.text || !part.text.includes(guide.text)) continue
    event.system[index] = { ...part, text: part.text.replace(guide.text, discovery) }
    const instructions = event.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION]
    if (typeof instructions === "string")
      event.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION] = instructions.replace(guide.text, discovery)
  }
}

const policy = {
  only_when_asked: "Work solo unless the user explicitly requests agents for this task.",
  auto: "Handle routine work yourself. Delegate without waiting for an explicit request only when substantial independent work would materially save time or independent verification would materially improve the answer.",
  prefer_parallel: "Prefer background agents for independent investigations, changes, or verification. Start useful independent work early without waiting for an explicit request.",
}

function guidanceFor(mode: keyof typeof policy) {
  return `# Kilo delegation
- ${policy[mode]} Respect the user's, project's, and agent's specific instructions. If the user asks to work solo, do not delegate.
- Every subagent runs in the background and reports each time it goes idle. When delegating, give each a clear scope, the context it needs, and an expected result. Continue with non-overlapping work while it runs.
- Handle quick lookups and tightly coupled work directly. Do not duplicate work, assign overlapping edits, or expand the user's scope. Integrate needed results before reporting the task complete.`
}

export const KiloSubagentDelegationPlugin = define({
  id: "kilocode.subagent-delegation",
  effect: Effect.fn("KiloSubagentDelegationPlugin")(function* (ctx) {
    const config = yield* Effect.serviceOption(Config.Service)
    const hook = (event: SessionHooks["context"]) =>
      Effect.gen(function* () {
        compactCodeModeGuide(event)
        const template = event.system[0]
        // All three request kinds render the same model template, so remove the known conflict everywhere to keep
        // their prompts consistent. A custom agent prompt keeps its own wording either way.
        if (template && upstreamOptIn.test(template.text)) {
          const agent = yield* ctx.agent.get({ agentID: event.agent }).pipe(Effect.option)
          if (Option.isSome(agent) && !agent.value.data.system)
            event.system[0] = { ...template, text: template.text.replace(upstreamOptIn, "") }
        }
        // Only offer the policy when this request offers the tool.
        if (!("subagent" in event.tools)) return
        const guidance = guidanceFor(
          Option.isSome(config) ? KiloConfigPolicy.subagentDelegation(yield* config.value.entries()) : "auto",
        )
        // The Claude Agent driver reads the instructions its provider hook already collected, not the final system parts.
        const instructions = event.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION]
        if (typeof instructions === "string") {
          event.options[ClaudeSystemPrompt.INSTRUCTIONS_OPTION] = [instructions, guidance].filter(Boolean).join("\n\n")
          return
        }
        event.system.push(SystemPart.make(guidance))
      })
    yield* ctx.session.hook("context", hook)
    yield* ctx.session.hook("compaction", hook)
    yield* ctx.session.hook("generate", hook)
  }),
})

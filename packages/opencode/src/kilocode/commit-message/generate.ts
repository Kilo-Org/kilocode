import { ProviderV2 } from "@opencode-ai/core/provider"
import { ModelV2 } from "@opencode-ai/core/model"
import { Provider } from "@/provider/provider"
import { LLM } from "@/session/llm"
import { KiloLLM } from "@/kilocode/session/llm"
import { Agent } from "@/agent/agent"
import { AppRuntime } from "@/effect/app-runtime"
import { Effect } from "effect"
import * as Log from "@opencode-ai/core/util/log"
import { errorMessage } from "@/util/error"
import type { CommitMessageRequest, CommitMessageResponse, GitContext } from "./types"
import { getGitContext } from "./git-context"

const log = Log.create({ service: "commit-message" })

export class NoChangesError extends Error {
  constructor() {
    super("No changes found to generate a commit message for")
    this.name = "CommitMessageNoChanges"
  }
}

export const CommitMessageRuntime = {
  context(repoPath: string, selectedFiles?: string[]) {
    return getGitContext(repoPath, selectedFiles)
  },
  model(override?: { providerID: string; modelID: string }) {
    return AppRuntime.runPromise(
      Provider.Service.use((svc) =>
        Effect.gen(function* () {
          const resolve = (ref: { providerID: ProviderV2.ID; modelID: ModelV2.ID }) =>
            Effect.gen(function* () {
              return (yield* svc.getSmallModel(ref.providerID)) ?? (yield* svc.getModel(ref.providerID, ref.modelID))
            })
          if (override) {
            const ref = {
              providerID: ProviderV2.ID.make(override.providerID),
              modelID: ModelV2.ID.make(override.modelID),
            }
            const picked = yield* resolve(ref).pipe(Effect.catch(() => Effect.succeed(undefined)))
            if (picked) return picked
          }
          return yield* resolve(yield* svc.defaultModel())
        }),
      ),
    )
  },
  generate(input: LLM.StreamInput, signal: AbortSignal) {
    // runPromise is needed until generateCommitMessage() uses Effect
    return AppRuntime.runPromise(
      LLM.Service.use((svc) => KiloLLM.text(svc.stream(input)).pipe(Effect.orDie)),
      {
        signal,
      },
    )
  },
}

const SYSTEM_PROMPT = `You are an expert Git commit message generator that creates conventional commit messages based on staged changes. Analyze the provided git diff output and generate an appropriate conventional commit message following the specification.

## Conventional Commits Format
Generate commit messages following this exact structure:
\`\`\`
<type>[optional scope]: <description>

[optional body]

[optional footer(s)]
\`\`\`

### Core Types (Required)
- **feat**: New feature or functionality (MINOR version bump)
- **fix**: Bug fix or error correction (PATCH version bump)

### Additional Types (Extended)
- **docs**: Documentation changes only
- **style**: Code style changes (whitespace, formatting, semicolons, etc.)
- **refactor**: Code refactoring without feature changes or bug fixes
- **perf**: Performance improvements
- **test**: Adding or fixing tests
- **build**: Build system or external dependency changes
- **ci**: CI/CD configuration changes
- **chore**: Maintenance tasks, tooling changes
- **revert**: Reverting previous commits

### Scope Guidelines
- Use parentheses: \`feat(api):\`, \`fix(ui):\`
- Common scopes: \`api\`, \`ui\`, \`auth\`, \`db\`, \`config\`, \`deps\`, \`docs\`
- For monorepos: package or module names
- Keep scope concise and lowercase

### Description Rules
- Use imperative mood ("add" not "added" or "adds")
- Start with lowercase letter
- No period at the end
- Maximum 72 characters
- Be concise but descriptive

### Body Guidelines (Optional)
- Start one blank line after description
- Explain the "what" and "why", not the "how"
- Wrap at 72 characters per line
- Use for complex changes requiring explanation

### Footer Guidelines (Optional)
- Start one blank line after body
- **Breaking Changes**: \`BREAKING CHANGE: description\`

## Analysis Instructions
When analyzing staged changes:
1. Determine Primary Type based on the nature of changes
2. Identify Scope from modified directories or modules
3. Craft Description focusing on the most significant change
4. Determine if there are Breaking Changes
5. For complex changes, include a detailed body explaining what and why
6. Add appropriate footers for issue references or breaking changes

For significant changes, include a detailed body explaining the changes.

Return ONLY the commit message in the conventional format, nothing else.`

function languageInstruction(language?: string): string {
  if (!language || language.toLowerCase() === "en") return ""
  return `\n\n## Language Requirement\nCRITICAL: You MUST generate the commit message in the following language: ${language}. The entire commit message including type, scope, description, body, and footer MUST be in this language.`
}

function buildUserMessage(ctx: GitContext): string {
  const fileList = ctx.files.map((f) => `${f.status} ${f.path}`).join("\n")
  const diffs = ctx.files
    .filter((f) => f.diff)
    .map((f) => `--- ${f.path} ---\n${f.diff}`)
    .join("\n\n")

  return `Generate a commit message for the following changes:

Branch: ${ctx.branch}
Recent commits:
${ctx.recentCommits.join("\n")}

Changed files:
${fileList}

Diffs:
${diffs}`
}

function clean(text: string): string {
  let result = text.trim()
  // Strip code block markers
  if (result.startsWith("```")) {
    const first = result.indexOf("\n")
    if (first !== -1) {
      result = result.slice(first + 1)
    }
  }
  if (result.endsWith("```")) {
    result = result.slice(0, -3)
  }
  result = result.trim()
  // Strip surrounding quotes
  if ((result.startsWith('"') && result.endsWith('"')) || (result.startsWith("'") && result.endsWith("'"))) {
    result = result.slice(1, -1)
  }
  return result.trim()
}

// Maximum time (ms) to wait for the LLM to produce a commit message before
// aborting. Prevents the HTTP request from hanging indefinitely when the
// provider is slow or the stream stalls (e.g. due to config state races).
const TIMEOUT_MS = 30_000

export async function generateCommitMessage(request: CommitMessageRequest): Promise<CommitMessageResponse> {
  const ctx = await CommitMessageRuntime.context(request.path, request.selectedFiles)
  if (ctx.files.length === 0) {
    throw new NoChangesError()
  }

  log.info("generating", {
    branch: ctx.branch,
    files: ctx.files.length,
  })

  const override =
    request.providerID && request.modelID
      ? { providerID: request.providerID, modelID: request.modelID }
      : undefined
  const model = await CommitMessageRuntime.model(override)

  const agent: Agent.Info = {
    name: "commit-message",
    mode: "primary",
    hidden: true,
    options: {},
    permission: [],
    prompt: (request.prompt || SYSTEM_PROMPT) + languageInstruction(request.language),
    temperature: 0.3,
  }

  let userMessage = buildUserMessage(ctx)
  if (request.previousMessage) {
    userMessage = `IMPORTANT: Generate a COMPLETELY DIFFERENT commit message from the previous one. The previous message was: "${request.previousMessage}". Use a different type, scope, or description approach.\n\n${userMessage}`
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT_MS)

  try {
    const result = await CommitMessageRuntime.generate(
      {
        agent,
        user: {
          id: "commit-message",
          sessionID: "commit-message",
          role: "user",
          model: {
            providerID: model.providerID,
            modelID: model.id,
          },
          time: {
            created: Date.now(),
            completed: Date.now(),
          },
        } as any,
        tools: {},
        model,
        small: true,
        messages: [
          {
            role: "user" as const,
            content: userMessage,
          },
        ],
        sessionID: "commit-message",
        system: [],
        retries: 3,
      },
      controller.signal,
    )

    log.info("generated", { message: result })
    return { message: clean(result) }
  } catch (err) {
    if (controller.signal.aborted) {
      throw new Error("Commit message generation timed out after 30 seconds")
    }
    const msg = errorMessage(err)
    log.error("generation failed", { error: msg, providerID: model.providerID, modelID: model.id })
    throw new Error(`Failed to generate commit message (${model.providerID}/${model.id}): ${msg}`)
  } finally {
    clearTimeout(timer)
  }
}

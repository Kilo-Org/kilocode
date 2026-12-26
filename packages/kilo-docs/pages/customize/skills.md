---
title: "Skills"
description: "Extend Kilo Code capabilities with skills"
---

# Skills

Kilo Code implements [Agent Skills](https://agentskills.io/home), a lightweight, open format for extending AI agent capabilities with specialized knowledge and workflows.

## What Are Agent Skills?

Agent Skills package domain expertise, new capabilities, and repeatable workflows that agents can use. At its core, a skill is a folder containing a `SKILL.md` file with metadata and instructions that tell an agent how to perform a specific task.

This approach keeps agents fast while giving them access to more context on demand. When a task matches a skill's description, the agent reads the full instructions into context and follows them—optionally loading referenced files or executing bundled code as needed.

### Key Benefits

- **Self-documenting**: A skill author or user can read a `SKILL.md` file and understand what it does, making skills easy to audit and improve
- **Interoperable**: Skills work across any agent that implements the [Agent Skills specification](https://agentskills.io/specification)
- **Extensible**: Skills can range in complexity from simple text instructions to bundled scripts, templates, and reference materials
- **Shareable**: Skills are portable and can be easily shared between projects and developers

## How Skills Work in Kilo Code

Skills can be:

- **Generic** - Available in all modes
- **Mode-specific** - Only loaded when using a particular mode (e.g., `code`, `architect`)

The workflow is:

1. **Discovery**: Skills are scanned from designated directories when Kilo Code initializes. Only the metadata (name, description, and file path) is read at this stage—not the full instructions.
2. **Prompt inclusion**: When a mode is active, the metadata for relevant skills is included in the system prompt. The agent sees a list of available skills with their descriptions.
3. **On-demand loading**: When the agent determines that a task matches a skill's description, it reads the full `SKILL.md` file into context and follows the instructions.

### How the Agent Decides to Use a Skill

The agent (LLM) decides whether to use a skill based on the skill's `description` field. There's no keyword matching or semantic search—the agent evaluates your request against all available skill descriptions and determines if one "clearly and unambiguously applies."

This means:

- **Description wording matters**: Write descriptions that match how users phrase requests
- **Explicit invocation always works**: Saying "use the api-design skill" will trigger it since the agent sees the skill name
- **Vague descriptions lead to uncertain matching**: Be specific about when the skill should be used

## Skill Locations

Skills are loaded from multiple locations, allowing both personal skills and project-specific instructions.

To share personal skills across projects, install them at `~/.agents/skills/<name>/SKILL.md`. Kilo discovers this user-level directory by default, without a `skills.paths` entry or a plugin to register the skills. This does not register plugin hooks. Skills in this trusted user-level location can execute [embedded shell commands](/docs/customize/skills#shell-commands-in-skills) when invoked.

{% tabs %}
{% tab label="VSCode" %}

### Global Skills (User-Level)

Global skills are located in the `.kilo` directory within your Home directory:

- Mac and Linux: `~/.kilo/skills/`
- Windows: `\Users\<yourUser>\.kilo\skills\`

```
~/.kilo/
└── skills/                    # Generic skills (all modes)
    ├── my-skill/
    │   └── SKILL.md
    └── another-skill/
        └── SKILL.md
```

### Project Skills (Workspace-Level)

Located in `.kilo/skills/` within your project:

```
your-project/
└── .kilo/
    └── skills/               # Generic skills for this project
        └── project-conventions/
            └── SKILL.md
```

### Compatibility Directories

For interoperability with other tools, Kilo Code also loads skills from:

- `~/.agents/skills/` and `.agents/skills/` - Open agent standard, loaded by default
- `~/.claude/skills/` and `.claude/skills/` - Claude Code compatibility, loaded when Claude Code Compatibility is enabled

### Additional Skill Paths and Remote URLs

You can configure extra skill locations and remote skill URLs in your `kilo.jsonc` config (project or global):

```jsonc
{
  "skills": {
    "paths": ["/path/to/shared/skills", "~/my-skills", "relative/skills"],
    "urls": ["https://example.com/.well-known/skills/"],
  },
}
```

The `skills.paths` key accepts absolute paths, `~/` home-relative paths, or paths relative to the project root. The `skills.urls` key accepts URLs to remote skill directories that serve an `index.json` manifest.

A path that starts with `/` or `\` but has no drive letter, such as `/.github/skills`, is tried as an absolute path first. If that directory does not exist, Kilo resolves it relative to the project root instead, so `/.github/skills` and `.github/skills` load the same repository skills. Skills loaded through this fallback are treated as project skills.

The remote server must serve an `index.json` file at the URL path with the following structure:

```json
{
  "skills": [
    { "name": "skill-name", "version": "2", "files": ["SKILL.md", "references/file.md"] }
  ]
}
```

Each skill object contains:
- `name`: The skill name. Kilo Code uses it as the cache directory name and the URL path segment for file downloads
- `version`: Optional version string for refreshing cached skill files
- `files`: Array of files to fetch for this skill (must include `SKILL.md`)

Files are downloaded from `{url}/{skill-name}/{file}` paths.

When you change a remote skill's contents or file list, also change its `version`. On the next skill rediscovery (`/reload` or a new session), Kilo downloads the complete new version before atomically replacing the cached directory. If any download fails, Kilo keeps the previous cached version.

{% /tab %}
{% tab label="CLI" %}

### Global Skills (User-Level)

Global skills are located in the `.kilo` directory within your Home directory:

- Mac and Linux: `~/.kilo/skills/`
- Windows: `\Users\<yourUser>\.kilo\skills\`

```
~/.kilo/
└── skills/                    # Generic skills (all modes)
    ├── my-skill/
    │   └── SKILL.md
    └── another-skill/
        └── SKILL.md
```

### Project Skills (Workspace-Level)

Located in `.kilo/skills/` within your project:

```
your-project/
└── .kilo/
    └── skills/               # Generic skills for this project
        └── project-conventions/
            └── SKILL.md
```

### Compatibility Directories

For interoperability with other tools, the CLI also loads skills from:

- `~/.claude/skills/` and `.claude/skills/` - Claude Code compatibility
- `~/.agents/skills/` and `.agents/skills/` - Open agent standard

### Additional Skill Paths and Remote URLs

You can configure extra skill locations and remote skill URLs in your `kilo.jsonc` config (project or global):

```jsonc
{
  "skills": {
    "paths": ["/path/to/shared/skills", "~/my-skills", "relative/skills"],
    "urls": ["https://example.com/.well-known/skills/"],
  },
}
```

The `skills.paths` key accepts absolute paths, `~/` home-relative paths, or paths relative to the project root. The `skills.urls` key accepts URLs to remote skill directories that serve an `index.json` manifest.

A path that starts with `/` or `\` but has no drive letter, such as `/.github/skills`, is tried as an absolute path first. If that directory does not exist, Kilo resolves it relative to the project root instead, so `/.github/skills` and `.github/skills` load the same repository skills. Skills loaded through this fallback are treated as project skills.

The remote server must serve an `index.json` file at the URL path with the following structure:

```json
{
  "skills": [
    { "name": "skill-name", "version": "2", "files": ["SKILL.md", "references/file.md"] }
  ]
}
```

Each skill object contains:
- `name`: The skill name. Kilo Code uses it as the cache directory name and the URL path segment for file downloads
- `version`: Optional version string for refreshing cached skill files
- `files`: Array of files to fetch for this skill (must include `SKILL.md`)

Files are downloaded from `{url}/{skill-name}/{file}` paths.

When you change a remote skill's contents or file list, also change its `version`. On the next skill rediscovery (`/reload` or a new session), Kilo downloads the complete new version before atomically replacing the cached directory. If any download fails, Kilo keeps the previous cached version.

{% /tab %}
{% /tabs %}

{% callout type="warning" title="External skill paths" %}
To load skills from outside the project, declare their `skills.paths` entries in your user-level config, such as `~/.config/kilo/kilo.jsonc`.

Paths declared only in project config remain untrusted. Their `SKILL.md` files and `{file:...}` references must stay inside the project, even if the configured path is absolute or starts with `~/`. External files fail to load with `blocked file reference outside project config scope`. Granting `external_directory` permission does not make these skill paths trusted.
{% /callout %}

## Mode-Specific Skills

{% tabs %}
{% tab label="VSCode" %}

The new platform does not use mode-specific skill directories. All skills are loaded into a shared pool and the agent decides which skill to invoke based on the skill's `description` field and the current task context.

If you need a skill to only apply in certain situations, write a clear and specific `description` in the SKILL.md frontmatter so the agent knows when to use it.

{% /tab %}
{% tab label="CLI" %}

The new platform does not use mode-specific skill directories. All skills are loaded into a shared pool and the agent decides which skill to invoke based on the skill's `description` field and the current task context.

If you need a skill to only apply in certain situations, write a clear and specific `description` in the SKILL.md frontmatter so the agent knows when to use it.

{% /tab %}
{% /tabs %}

## Priority and Overrides

{% tabs %}
{% tab label="VSCode" %}

When multiple skills share the same name, project-level skills (`.kilo/skills/`) take precedence over global skills (`~/.kilo/skills/`). Skills from compatibility directories (`.claude/skills/`, `.agents/skills/`) and additional configured paths are loaded alongside project and global skills.

Every loaded skill is also available as a slash command. The `/` menu lists skills in a separate **Skills** group. When a skill shares its name with a custom command or MCP prompt, the command keeps `/name` and the skill is listed as `/name:skill`, so both stay reachable.

{% /tab %}
{% tab label="CLI" %}

When multiple skills share the same name, project-level skills (`.kilo/skills/`) take precedence over global skills (`~/.kilo/skills/`). Skills from compatibility directories (`.claude/skills/`, `.agents/skills/`) and additional configured paths are loaded alongside project and global skills.

Every loaded skill is also available as a slash command. When a skill shares its name with a custom command or MCP prompt, the command keeps `/name` and the skill is offered as `/name:skill` in autocomplete, so both stay reachable.

{% /tab %}
{% /tabs %}

## When Skills Are Loaded

{% tabs %}
{% tab label="VSCode" %}

Skills are discovered when a session starts. The CLI scans all configured skill directories and reads metadata (name, description, file path) for each skill.

- In the **CLI**: Skills are loaded when you start a new session or run `kilo run`
- In the **VS Code extension**: Skills are loaded when the extension connects to the CLI server

Skills are re-scanned at the start of each new session. To pick up newly added or modified skills without starting a new session, use `/reload`.

{% /tab %}
{% tab label="CLI" %}

Skills are discovered when a session starts. The CLI scans all configured skill directories and reads metadata (name, description, file path) for each skill.

- In the **CLI**: Skills are loaded when you start a new session or run `kilo run`
- In the **VS Code extension**: Skills are loaded when the extension connects to the CLI server

Skills are re-scanned at the start of each new session. To pick up newly added or modified skills without starting a new session, use `/reload`.

{% /tab %}
{% /tabs %}

### Large Skill Collections

The agent sees a listing of every available skill in its system prompt: each skill's name, description, and file path. With thousands of installed skills, that listing can fill a large share of the model's context window.

Kilo keeps the listing within 100,000 characters by default. When the full listing is larger, Kilo shrinks it in steps until it fits:

1. Omits skill file paths. Skills are loaded by name, so the agent does not need them.
2. Shortens each description to its first sentence.
3. Cuts descriptions further, at word boundaries.
4. Lists skill names only.

Every skill that has a description stays in the listing and stays loadable by name. Only the amount of detail per skill changes. Skills without a description are never listed, at any size.

Names are never dropped, so the names-only listing is the floor: with enough skills, it can still be larger than the limit.

To change the limit, set `skills.listing_budget` in `kilo.jsonc`:

```jsonc
{
  "skills": {
    "listing_budget": 200000,
  },
}
```

A larger budget gives the agent more detail for choosing a skill, at the cost of context space.

## SKILL.md Format

The `SKILL.md` file uses YAML frontmatter followed by Markdown content containing the instructions:

```markdown
---
name: my-skill-name
description: A brief description of what this skill does and when to use it
---

# Instructions

Your detailed instructions for the AI agent go here.

The agent will read this content when it decides to use the skill based on
your request matching the description above.

## Example Usage

You can include examples, guidelines, code snippets, etc.
```

### Frontmatter Fields

Per the [Agent Skills specification](https://agentskills.io/specification):

| Field | Required | Description |
|---|---|---|
| `name` | Yes | Max 64 characters. Lowercase letters, numbers, and hyphens only. Must not start or end with a hyphen. |
| `description` | Yes | Max 1024 characters. Describes what the skill does and when to use it. |
| `license` | No | License name or reference to a bundled license file |
| `compatibility` | No | Environment requirements (intended product, system packages, network access, etc.) |
| `metadata` | No | Arbitrary key-value mapping for additional metadata |

### Example with Optional Fields

```markdown
---
name: pdf-processing
description: Extract text and tables from PDF files, fill forms, merge documents.
license: Apache-2.0
metadata:
  author: example-org
  version: 1.0.0
---

## How to extract text

1. Use pdfplumber for text extraction...

## How to fill forms

...
```

### Naming Rules

Kilo Code identifies each skill by the `name` field in its frontmatter, not by its directory name; the `name` field does not need to match the folder.

- **Use unique names**: Skill names should be unique across all loaded skills. When two skills share a name, Kilo Code logs a duplicate-name warning and the duplicate overrides the earlier entry, so keep names distinct to avoid ambiguity.
- **Follow the specification**: Per the Agent Skills specification, use lowercase letters, numbers, and hyphens, keep the name at 64 characters or fewer, and do not start or end with a hyphen.
- **Directory name does not affect discovery or identity**: Kilo Code finds skills by scanning for `SKILL.md` files under configured skill directories and keys each skill by its frontmatter `name`. Renaming a skill folder changes only the skill's file path, not its name or how it is discovered.

## Optional Bundled Resources

While `SKILL.md` is the only required file, you can optionally include additional directories to support your skill:

```
my-skill/
├── SKILL.md           # Required: instructions + metadata
├── scripts/           # Optional: executable code
├── references/        # Optional: documentation
└── assets/            # Optional: templates, resources
```

These additional files can be referenced from your skill's instructions, allowing the agent to read documentation, execute scripts, or use templates as needed.

## Shell commands in skills

A `SKILL.md` body can embed shell commands with the `` !`command` `` syntax. When the agent loads the skill, each command runs and its standard output replaces the placeholder before the skill content reaches the model, grounding the skill in live data:

```markdown
---
name: repo-status
description: Summarize the current state of the repository
---

The working tree currently contains:

!`git status --short`
```

Because the agent decides when to load a skill, embedded commands never run silently:

- **Trusted skills only** — commands execute only in skills from trusted locations: global skills (such as `~/.kilo/skills/`, `~/.agents/skills/`, and `~/.claude/skills/`), skills built into Kilo Code, and absolute skill paths declared in global config. Project skills (`.kilo/skills/` in a repository) and skills fetched from remote URLs never execute commands; their placeholders are replaced with a marker noting the skill is untrusted.
- **Approval required** — when the agent loads a trusted skill containing commands, every command in the file is listed in a single permission prompt before anything runs. Approving runs all of them; rejecting aborts the skill load. This prompt appears even when bash commands are otherwise auto-approved, and a deny rule on any command still blocks it.
- **Kill switch** — set the `KILO_DISABLE_SKILL_SHELL` environment variable to disable embedded command execution entirely.

Commands run in the project directory with a per-command timeout, and output is truncated before inlining. Placeholders inside fenced code blocks are treated as documentation examples and never execute, and command output is never re-scanned for further placeholders.

## Example: Creating a Skill

{% tabs %}
{% tab label="VSCode" %}

1. Create the skill directory:

   ```bash
   mkdir -p ~/.kilo/skills/api-design
   ```

2. Create `SKILL.md` (see content below)

3. Start a new session to pick up the skill

{% /tab %}
{% tab label="CLI" %}

1. Create the skill directory:

   ```bash
   mkdir -p ~/.kilo/skills/api-design
   ```

2. Create `SKILL.md` (see content below)

3. Start a new session to pick up the skill

{% /tab %}
{% /tabs %}

Example `SKILL.md`:

```markdown
---
name: api-design
description: REST API design best practices and conventions
---

# API Design Guidelines

When designing REST APIs, follow these conventions:

## URL Structure

- Use plural nouns for resources: `/users`, `/orders`
- Use kebab-case for multi-word resources: `/order-items`
- Nest related resources: `/users/{id}/orders`

## HTTP Methods

- GET: Retrieve resources
- POST: Create new resources
- PUT: Replace entire resource
- PATCH: Partial update
- DELETE: Remove resource

## Response Codes

- 200: Success
- 201: Created
- 400: Bad Request
- 404: Not Found
- 500: Server Error
```

## Finding Skills

{% tabs %}
{% tab label="VSCode" %}

Open the **Marketplace** from the Kilo sidebar in VS Code to browse and install skills. For details, see [Marketplace](/docs/customize/marketplace).

You can also find and share skills through:

- **[Kilo Marketplace repository](https://github.com/Kilo-Org/kilo-marketplace)** — Browse community skills on GitHub and manually download them into your skills directory
- **[Agent Skills Specification](https://agentskills.io/home)** — The open specification that skills follow, enabling interoperability across different AI agents
- **Remote URLs** — Use the `skills.urls` config key to load skills directly from URLs without manually downloading them

{% /tab %}
{% tab label="CLI" %}

Install skills from the Marketplace in the VS Code extension, or find and share them manually through:

- **[Kilo Marketplace repository](https://github.com/Kilo-Org/kilo-marketplace)** — Browse community skills on GitHub and manually download them into your skills directory
- **[Agent Skills Specification](https://agentskills.io/home)** — The open specification that skills follow, enabling interoperability across different AI agents
- **Remote URLs** — Use the `skills.urls` config key to load skills directly from URLs without manually downloading them

{% /tab %}
{% /tabs %}

## Troubleshooting

### Skill Not Loading?

{% tabs %}
{% tab label="VSCode" %}

1. **Verify frontmatter**: Ensure `name` and `description` are present in the YAML frontmatter. The `name` does not need to match the directory name but should be unique across all loaded skills.

2. **Reload or start a new session**: Use `/reload` to pick up changes without losing your current session, or start a new session.

3. **Check file location**: Ensure `SKILL.md` is directly inside the skill directory (e.g., `.kilo/skills/my-skill/SKILL.md`), not nested further.

4. **Check config paths**: If using `skills.paths` or `skills.urls`, verify the paths and URLs are correct in your `kilo.jsonc`.

{% /tab %}
{% tab label="CLI" %}

1. **Verify frontmatter**: Ensure `name` and `description` are present in the YAML frontmatter. The `name` does not need to match the directory name but should be unique across all loaded skills.

2. **Reload or start a new session**: Use `/reload` to pick up changes without losing your current session, or start a new session.

3. **Check file location**: Ensure `SKILL.md` is directly inside the skill directory (e.g., `.kilo/skills/my-skill/SKILL.md`), not nested further.

4. **Check config paths**: If using `skills.paths` or `skills.urls`, verify the paths and URLs are correct in your `kilo.jsonc`.

{% /tab %}
{% /tabs %}

### Verifying a Skill is Available

To confirm a skill is properly loaded and available to the agent, you can ask the agent directly. Simply send a message like:

- "Do you have access to skill X?"
- "Is the skill called X loaded?"
- "What skills do you have available?"

The agent will respond with information about whether the skill is loaded and accessible. This is the most reliable way to verify that a skill is available after adding it or reloading VSCode.

If the agent confirms the skill is available, you're ready to use it. If not, check the troubleshooting steps above to identify and resolve the issue.

### Checking if a Skill Was Used

{% tabs %}
{% tab label="VSCode" %}

When the agent uses a skill, it invokes the `skill` tool with the skill's name. Look for a `skill` tool call in the conversation to confirm a skill was loaded. The tool output includes the full skill content injected into context.

{% /tab %}
{% tab label="CLI" %}

When the agent uses a skill, it invokes the `skill` tool with the skill's name. Look for a `skill` tool call in the conversation to confirm a skill was loaded. The tool output includes the full skill content injected into context.

{% /tab %}
{% /tabs %}

### Common Errors

| Error or symptom | Cause | Solution |
|---|---|---|
| Skill not appearing (silently skipped) | Missing `name` field, non-string `name`, or non-string `description` in frontmatter | Add a string `name` and `description` to the YAML frontmatter |
| Skill not appearing in the system prompt | Missing `description` field in frontmatter | Add a string `description` to the YAML frontmatter |
| "Failed to parse YAML frontmatter" | Invalid YAML frontmatter that cannot be repaired automatically, or a blocked `{file:...}` reference in the skill body (for example, outside the allowed project scope) | Fix the YAML syntax in the `SKILL.md` frontmatter, or move referenced files inside the project |
| "Failed to parse skill" | The `SKILL.md` file could not be read, or its path is outside the allowed project scope | Check file permissions and paths |
| Skill not appearing | Wrong directory structure | Verify the file is named `SKILL.md` and sits in a configured skills directory, following `skills/skill-name/SKILL.md` |

## Contributing to the Marketplace

Have you created a skill that others might find useful? Share it with the community by contributing to the [Kilo Marketplace](https://github.com/Kilo-Org/kilo-marketplace)!

{% tabs %}
{% tab label="VSCode" %}

Skills from the [Kilo Marketplace repository](https://github.com/Kilo-Org/kilo-marketplace) can be browsed and installed through the [Marketplace](/docs/customize/marketplace) in VS Code, or manually downloaded into your `.kilo/skills/` directory or loaded via `skills.urls` in config.

{% /tab %}
{% tab label="CLI" %}

Skills can be installed from the Marketplace in the VS Code extension, or manually from the [Kilo Marketplace repository](https://github.com/Kilo-Org/kilo-marketplace) by downloading them into your `.kilo/skills/` directory or loading them via `skills.urls` in config.

{% /tab %}
{% /tabs %}

### How to Submit Your Skill

1. **Prepare your skill**: Ensure your skill directory contains a valid `SKILL.md` file with proper frontmatter
2. **Test thoroughly**: Verify your skill works correctly across different scenarios and modes
3. **Fork the marketplace repository**: Visit [github.com/Kilo-Org/kilo-marketplace](https://github.com/Kilo-Org/kilo-marketplace) and create a fork
4. **Add your skill**: Place your skill directory in the appropriate location following the repository's structure
5. **Submit a pull request**: Create a PR with a clear description of what your skill does and when it's useful

### Submission Guidelines

- Follow the [Agent Skills specification](https://agentskills.io/specification) for your `SKILL.md` file
- Include a clear `name` and `description` in the frontmatter
- Document any dependencies or requirements (scripts, external tools, etc.)
- If your skill includes bundled resources (scripts, templates), ensure they are well-documented
- Follow the [contribution guidelines](https://github.com/Kilo-Org/kilo-marketplace/blob/main/CONTRIBUTING.md) in the marketplace repository

For more details on contributing to Kilo Code, see the [Contributing Guide](/docs/contributing).

## Related

- [Custom Modes](/docs/customize/custom-modes) - Create custom modes that can use specific skills
- [Custom Instructions](/docs/customize/custom-instructions) - Global instructions vs. skill-based instructions
- [Custom Rules](/docs/customize/custom-rules) - Project-level rules complementing skills

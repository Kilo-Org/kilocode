---
title: "Git Commit Generation"
description: "Automatically generate meaningful git commit messages"
---

# Generate Commit Messages

Generate descriptive commit messages automatically from your git changes. Kilo Code analyzes your changed files and creates conventional commit messages that follow best practices.

{% callout type="info" %}
Kilo Code analyzes **staged changes** when any files are staged. If nothing is staged, it automatically falls back to **unstaged and untracked working-tree changes**.
{% /callout %}

## How it works

The git commit message generator:

- Analyzes your **staged changes** when at least one file is staged
- Falls back to **unstaged and untracked changes** when nothing is staged
- Skips common lock files (such as `package-lock.json`, `pnpm-lock.yaml`, `Cargo.lock`, and `go.sum`) so dependency noise does not dominate the message
- Summarizes binary files instead of sending raw binary diffs
- Fails only when no eligible changes exist
- Uses AI to understand the context and purpose of your changes
- Creates descriptive commit messages that explain what was changed and why, following the [Conventional Commits](https://www.conventionalcommits.org/) format by default

## Using the feature

### Generating a commit message

1. Stage your changes using `git add` or the VS Code git interface, or leave them unstaged to let Kilo Code analyze your working-tree changes
2. In the VS Code Source Control panel, look for the `Kilo Code` logo next to the commit message field
3. Click the logo to generate a commit message

The generated message appears in the commit message field, ready for you to review and modify.

{% image src="/docs/img/git-commit-generation/git-commit-1.png" alt="Generated commit message example" width="600" /%}

### Conventional commit format

By default, generated messages follow the Conventional Commits specification:

```
<type>(<scope>): <description>

<body>
```

Common types include:

- `feat`: New features
- `fix`: Bug fixes
- `docs`: Documentation changes
- `style`: Code style changes (formatting, etc.)
- `refactor`: Code refactoring
- `test`: Adding or updating tests
- `chore`: Maintenance tasks

## Configuration

Clicking the **SCM button** in the VS Code Source Control panel generates a commit message using the CLI backend's commit message generation API. Configuration is handled through the extension's settings or the shared `kilo.jsonc` config file.

### Commit message language

Choose the language for generated commit messages under **Settings → Commit Message**. The selector stores the `kilo-code.new.languageCommitMessage` setting and defaults to **Sync with UI language**. You can also pick a specific language for commit messages without changing the rest of the UI.

### Custom commit prompt

Enable **Use Custom Prompt** under **Settings → Commit Message** to replace the built-in conventional commits prompt with your own instructions. Kilo saves this prompt to the current project's config so each repository can follow its own commit conventions without changing your global settings.

You can also set it directly in the project config:

```json
{
  "commit_message": {
    "prompt": "Write concise conventional commits with the package scope when possible."
  }
}
```

Clearing the custom prompt disables the override and restores the default prompt.

### Commit message model

Commit message generation uses your **Small Model**. Configure it in either place:

- In the VS Code extension, go to **Settings → Models → Small Model**.
- In `kilo.jsonc`, set the `small_model` key.

If you leave **Small Model** unset, Kilo Code picks a lightweight model on your current provider or falls back to your main model. See [Model Routing and Configuration](/docs/code-with-ai/agents/model-selection#model-routing-and-configuration) for the full fallback order and examples.

{% callout type="info" %}
Git commit message generation is a **VS Code extension feature**. It is not available in the CLI/TUI.
{% /callout %}

## Best practices

### Staging strategy

- Stage related changes together for more coherent commit messages
- Avoid staging unrelated changes in a single commit
- Use `git add -p` for partial file staging when needed
- Leave nothing staged when you want Kilo Code to analyze all unstaged and untracked changes together

### Message review

- Always review generated messages before committing
- Edit messages to add context the AI might have missed
- Ensure the message accurately describes the changes

### Custom templates

- Tailor the custom prompt to your project's needs
- Include project-specific terminology or conventions
- Add instructions for handling specific types of changes

## Example generated messages

Here are examples of messages the feature might generate:

```
feat(auth): add OAuth2 integration with Google

Implement Google OAuth2 authentication flow including:
- OAuth2 client configuration
- User profile retrieval
- Token refresh mechanism
```

```
fix(api): resolve race condition in user data fetching

Add proper error handling and retry logic to prevent
concurrent requests from causing data inconsistency
```

```
docs(readme): update installation instructions

Add missing dependency requirements and clarify
setup steps for new contributors
```

## Troubleshooting

### No changes detected

If generation fails with a no-changes error, make sure your repository has staged changes or eligible unstaged or untracked changes:

```bash
git add <files>
# or stage all changes
git add .
```

Only lock files or binary-only changes with no other eligible files can still produce a no-changes error.

### Poor message quality

If generated messages aren't helpful:

- Review your staging strategy - don't stage unrelated changes together
- Enable **Use Custom Prompt** and add more specific instructions
- Choose a different language or set **Small Model** to a more capable model

### Integration issues

The feature integrates with VS Code's built-in git functionality. If you encounter issues:

- Ensure your repository is properly initialized
- Check that VS Code can access your git repository
- Verify git is installed and accessible from VS Code

## Related features

- [Model Selection](/docs/code-with-ai/agents/model-selection#model-routing-and-configuration) - Configure the Small Model used for commit generation
- [Settings Management](/docs/getting-started/settings) - Manage all your Kilo Code preferences
- [Auto-Approving Actions](/docs/getting-started/settings/auto-approving-actions) - Manage per-tool permissions

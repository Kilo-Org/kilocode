# Kilo Code (v2 preview)

This is the preview build of Kilo Code on the Kilo v2 server.

## Install

Install the pre-release build from the command line:

```sh
code --install-extension kilocode.kilo-code-v2 --pre-release
```

You can also install it from the Extensions view: open the extension, select the gear menu, then select **Install Pre-Release Version**.

The preview requires VS Code 1.95 or later.

## Kilo Code v1 data

The preview uses the separate extension id `kilocode.kilo-code-v2`. Its server uses the same `kilo` data and config directories as Kilo Code v1. On a machine with v1 data it asks to move that data to v2 first; once the data has moved, v1 no longer starts.

## Choosing when Kilo delegates

Open **Kilo Settings → Agent Behaviour → Agents → Subagent delegation**. The extension and CLI use the same `subagent_delegation` preference:

| Setting | Config value | When Kilo uses background agents |
| --- | --- | --- |
| Only when asked | `only_when_asked` | Works solo unless you explicitly request agents for the task. |
| Auto (default) | `auto` | Delegates substantial independent work when it would save meaningful time or when an independent check would materially improve the answer. |
| Prefer parallel | `prefer_parallel` | Starts independent investigations, edits, or checks early. Quick lookups and tightly coupled work stay local. |

For the CLI, set the value in `~/.config/kilo2/kilo2.json` for your user, or in the project's `kilo2.json` to override the user default there:

```json
{ "subagent_delegation": "only_when_asked" }
```

For a single request, say “work solo” or “use agents for this task.” This preference guides the model; it does not set a worker limit, grant tool permissions, or prevent one agent from making parallel tool calls.

## Updates

When extension auto-update is enabled, VS Code updates gallery-installed extensions automatically. After an update, reload the window or restart the extension host when VS Code asks. Install the pre-release version with `--pre-release` or **Install Pre-Release Version**, and VS Code keeps updating it on the pre-release channel. To install or update it from a terminal:

```sh
code --install-extension kilocode.kilo-code-v2 --pre-release --force
```

The extension includes the matching `kilo` server binary for its platform. It starts that private binary and does not use a `kilo` from `PATH`, npm, or a separately downloaded installer, so updating the extension also updates its server. The npm CLI and the alpha installer are separate installations.

A VSIX installed with **Install from VSIX** or `code --install-extension <file>.vsix` is not updated automatically by default. Install a newer VSIX or the gallery version to update it.

## Webview accessibility checks

From `packages/kilo-vscode`, run `bun run playwright-core install --no-shell chromium` once, then `bun run test:accessibility`. The CI gate runs the Agent Manager sidebar search in Chromium with the production webview component and styles. It fails on axe WCAG violations or broken keyboard selection and dismissal. It does not require VS Code, a server, or an account.

## Feedback

Report problems at https://github.com/Kilo-Org/kilocode/issues.

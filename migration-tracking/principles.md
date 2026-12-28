# Kilo v2 migration principles

The technical rules of the Kilo v2 migration. This page overrides any other document; other files point here instead of restating these rules. The plan is in [`plan.md`](plan.md), live state in GitHub ([#15297](https://github.com/Kilo-Org/kilocode/issues/15297)).

## 1. Direction

Kilo is the host, OpenCode is a library. Code moves from upstream files into Kilo-owned files (`packages/kilo-*`, `src/kilocode/`, `test/kilocode/`), never back. A proposal that adds or widens a `kilocode_change` line in an upstream file in order to remove or shrink Kilo-owned code is rejected.

A Kilo-owned mirror of an upstream file (the host entry, a replaced tool) is allowed, and preferred over a seam in that file. Register it in `script/upstream/mirrors.json` with the upstream SHA last verified, why it is a copy and the invariants a re-merge must keep, start the copy with `// kilo_mirror: <upstream path>`, and name it in the PR.

A patch adds to upstream and never changes an upstream default. Upstream's own tests pass unchanged against the code without the host, and are never edited to fit a Kilo value. A Kilo value belongs in the host, behind a generic knob that keeps upstream's default.

## 2. Placement order

Use the first rung that works, and name it in the PR:

1. A Kilo plugin on the public plugin API (`@opencode/plugin`), including Kilo RPCs.
2. Kilo host composition (`packages/kilo-cli`): plugin registration, service overrides, environment translation, mirrors.
3. A small generic seam in a shared upstream file, with no Kilo value in it.
4. A one-line patch in a shared upstream file, with the behavior in a Kilo module. Last resort.

Rungs 3 and 4 carry `kilocode_change(<feature>)` markers and an entry in `script/upstream/shared-patches.json`. A PR that uses rung 3 or 4 says why the lower rungs do not work. The how-to is the `v2-feature-placement` skill (`.kilo/skills/v2-feature-placement/SKILL.md`).

## 3. Clients

Every client (VS Code, JetBrains, Kilo Desktop, other consumers) is a new package on `origin/v2`, wired natively to `@opencode/client` plus Kilo plugin RPCs: port the UI, rewrite the data layer.

- No v1 wire facade, no v1-shaped translation layer, and no v1 SDK in a v2 client.
- No in-place migration of v1 clients on `main`.
- Kilo behavior that clients need is exposed as a Kilo plugin RPC. The contracts are in `packages/schema/src/kilocode/`.

## 4. Identity and config names

- Kilo v2 uses Kilo v1's `kilo` config, data, cache and state directories and its session store `kilo.db` (Kilo Clients V2 Migration, Plan step 5). Until the user confirms the move to v2 and any requested backup passes, which `v2-install.json` in the data directory records, the host gives every server an in-memory store, so v1's `kilo.db`, `auth.json` and other files stay unchanged; a store that is locked or cannot be read counts as unconverted v1 data. The command and binary are `kilo` (Plan step 6). Project config (`kilo.json`, `kilo.jsonc`, `.kilo`) is shared with v1.
- Runtime config uses `kilo.json` and `kilo.jsonc` (project roots and ancestors up to the worktree root, or to the filesystem root outside version control; global directories) and the project directory `.kilo`, the names Kilo v1 uses (Kilo Clients V2 Migration, Plan step 4). Contents use the v2 schema; explicit config paths still accept any filename. The CLI creates `kilo.json`; the server's global writer creates `kilo.jsonc` if neither file exists.
- The platform-managed system directory (`/etc/kilo`, `/Library/Application Support/kilo`, `%ProgramData%\kilo`) reads the same stable product names `kilo.json` and `kilo.jsonc`, because an administrator deploys it once and the policy must keep applying across internal renames (#15326).
- There is no fallback to `kilo2.json`, `kilo2.jsonc`, `.kilo2` or `.kilocode`, nor to OpenCode config.
- `KILO_CONFIG`, `KILO_CONFIG_DIR` and `KILO_DB` keep their v1 meaning: an extra config file, an extra config directory read after the global and project ones (it never replaces the global directory), and the session store, which refuses a Kilo v1 store. The `KILO2_*` names have no effect. The Agent Manager state (`.kilo/agent-manager.json`) and the VS Code worktree pool (`<XDG data>/kilo/worktree-pool`) are shared with v1; the managed account store stays `kilo2-uts`, apart from v1's `kilo-uts` (Plan step 6).
- The repository's own `.kilo/` contributor tooling (skills, agents, commands) stays where it is.

## 5. Behavioral reference

v1 Kilo on `main` is the behavioral reference, pinned as `fb7e96eda5409517a05948b9efaf01c53997bf6e`. The archived port (tag `kilo-v2-checkpoints-2026-09`) is a mechanism reference only: how a feature can be expressed on v2. It is never merged or copied wholesale; behavior and policy come from v1.

## 6. Product decisions

Deliberate product and marketing decisions. A change that reverses one needs product approval, not only a code review.

- **Signed-out users see paid models.** The model list of a signed-out client is the full Kilo Gateway catalog, paid models included, in every client. The list is how a new user discovers what Kilo offers, and wanting a paid model is the reason to create an account. Do not filter it to free models or hide it until sign-in; both have happened by accident before (#9628). A new user starts on `kilo-auto/free`, wherever the picker lists it, unless they set up another provider. If their privacy settings exclude every free model, they start on a paid one and are asked to sign in; sending to one while signed out shows the sign-in prompt. The exception is a client configured for an organization, which must sign in first. As on v1, an organization's session is never sent anonymously, also not after a restart, while a personal session continues after a sign-out. The implementation is `packages/kilo-plugin/src/gateway/anonymous.ts`.

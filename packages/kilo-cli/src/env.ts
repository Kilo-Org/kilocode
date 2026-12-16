// KILO_* environment translation (host composition, rung 2). Kilo users set KILO_<NAME>; the upstream runtime
// reads OPENCODE_<NAME>. The entry imports this module first, so the translation runs before an upstream module
// reads the environment. Child processes (the background service, a standalone server) inherit the result. It also
// names Kilo's app directory (`directory` below).

/**
 * The v1 Kilo variables (`packages/core/src/flag/flag.ts` and `packages/opencode/src/effect/runtime-flags.ts` on
 * `main`) whose OPENCODE_ name the v2 runtime reads. A prefix rule for all KILO_* variables is not safe:
 * `KILO_API_KEY` is the Kilo Gateway token, and v2 reads `OPENCODE_API_KEY` as the OpenCode Zen key.
 */
export const names = [
  "CLIENT",
  "CONFIG_CONTENT",
  "DISABLE_AUTOUPDATE",
  "DISABLE_CLAUDE_CODE",
  "DISABLE_CLAUDE_CODE_PROMPT",
  "DISABLE_CLAUDE_CODE_SKILLS",
  "DISABLE_FFF",
  "DISABLE_MODELS_FETCH",
  "DISABLE_PROJECT_CONFIG",
  "GIT_BASH_PATH",
  "MODELS_PATH",
  "MODELS_URL",
  "SERVER_PASSWORD",
  "SHOW_TTFD",
  "TEST_HOME", // kilo_port(global:b9f635c56864) - KILO_TEST_HOME overrides the home directory in tests
] as const

/**
 * The variables that point at a config file or the database, copied like `names`. A KILO_DB that points at a Kilo v1
 * store is refused when the store is selected (./database). KILO_CONFIG_DIR is not copied: OPENCODE_CONFIG_DIR would
 * replace the global config directory, while Kilo reads KILO_CONFIG_DIR as one more config directory after the global
 * and project ones (`extra` in packages/core/src/kilocode/config/discovery.ts).
 */
export const storage = ["CONFIG", "DB"] as const

/** Copies each set KILO_<NAME> of `names` and `storage` to OPENCODE_<NAME>. The Kilo name wins when both are set. */
export function translate(env: Record<string, string | undefined>) {
  for (const name of [...names, ...storage]) {
    const value = env[`KILO_${name}`]
    if (value !== undefined) env[`OPENCODE_${name}`] = value
  }
  env.OPENCODE_TUI_USE_PINNED_MODE ??= "1"
  env.OPENCODE_TUI_OVERLAP_STARTUP ??= "1"
  env.OPENCODE_TUI_PRESERVE_ACTIONS ??= "1"
  env.OPENCODE_TUI_KEYLESS_PROVIDER = "kilo"
}

/**
 * Kilo's app directory name: config, data, cache, state and tmp are `<XDG base>/kilo`, the directories Kilo v1 uses,
 * apart from upstream's `opencode`. The upstream global paths read it when their module loads
 * (`packages/util/src/global.ts`), so every path follows it: the `Global` service, logs, locks, tmp and the database.
 * Every process the host starts runs this module first. The session store is `kilo.db` in the same data directory, the
 * file Kilo v1 uses, and ./database keeps every server off it until the user has confirmed the move to v2.
 */
export const directory = "kilo"

translate(process.env)
process.env.OPENCODE_APP_DIR_NAME = directory // kilo_port(global:0e189a57d108)

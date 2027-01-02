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
  "CONFIG_CONTENT_FILE",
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
 * The variables that point at a config file, a config directory or the database. v1 Kilo reads them as KILO_<NAME>,
 * and a v1 user can have them set to v1's own storage. If v2 used them, it would read v1's config and open v1's
 * database, and its migrations would rewrite v1's sessions and credentials. While v1 and v2 ship side by side (D-4),
 * v2 reads them only as KILO2_<NAME>, like its `kilo2.json` and `.kilo2` config names.
 */
export const storage = ["CONFIG", "CONFIG_DIR", "DB"] as const

/**
 * Copies each set KILO_<NAME> of `names`, and each set KILO2_<NAME> of `storage`, to OPENCODE_<NAME>. The Kilo name
 * wins except for conflicting overlay paths. A v1 KILO_CONFIG, KILO_CONFIG_DIR or KILO_DB has no effect.
 */
export function translate(env: Record<string, string | undefined>) {
  if (
    env.KILO_CONFIG_CONTENT_FILE !== undefined &&
    env.OPENCODE_CONFIG_CONTENT_FILE !== undefined &&
    env.KILO_CONFIG_CONTENT_FILE !== env.OPENCODE_CONFIG_CONTENT_FILE
  ) {
    throw new Error("KILO_CONFIG_CONTENT_FILE and OPENCODE_CONFIG_CONTENT_FILE must name the same file")
  }
  for (const name of names) {
    const value = env[`KILO_${name}`]
    if (value !== undefined) env[`OPENCODE_${name}`] = value
  }
  delete env.KILO_CONFIG_CONTENT_FILE
  for (const name of storage) {
    const value = env[`KILO2_${name}`]
    if (value !== undefined) env[`OPENCODE_${name}`] = value
  }
  env.OPENCODE_TUI_USE_PINNED_MODE ??= "1"
  env.OPENCODE_TUI_OVERLAP_STARTUP ??= "1"
  env.OPENCODE_TUI_PRESERVE_ACTIONS ??= "1"
  env.OPENCODE_TUI_KEYLESS_PROVIDER = "kilo"
}

/**
 * Kilo v2's app directory name (D-4): config, data, cache, state and tmp are `<XDG base>/kilo2`, apart from both
 * upstream's `opencode` and v1 Kilo's `kilo` directories during internal releases. Release migration to `kilo`
 * is explicit (U-E3-03, U-E8-02); v1 storage remains separate while v1 clients ship. The upstream
 * global paths read it when their module loads (`packages/util/src/global.ts`), so every path follows it: the
 * `Global` service, logs, locks, tmp and the database. Every process the host starts runs this module first. The
 * database file name is Kilo's too (./database).
 */
export const directory = "kilo2"

translate(process.env)
process.env.OPENCODE_APP_DIR_NAME = directory // kilo_port(global:0e189a57d108)

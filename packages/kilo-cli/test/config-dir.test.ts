import { expect, test } from "bun:test"
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const script = path.join(import.meta.dir, "fixtures", "config-discovery.ts")

// Below one temporary root: `repo` (the project), `global` (the global config directory) and `desktop` (an app's own
// config directory, as Kilo Desktop passes in KILO_CONFIG_DIR).
const files = {
  "global/kilo.jsonc": JSON.stringify({ username: "global" }),
  "global/command/global.md": "Global command",
  "repo/.git/HEAD": "ref: refs/heads/main\n",
  "repo/kilo.json": JSON.stringify({ username: "root-kilo" }),
  // An existing repository config with v1 keys, which the v2 reader accepts.
  "repo/.kilo/kilo.jsonc": JSON.stringify({
    $schema: "https://app.kilo.ai/config.json",
    permission: { edit: "ask", bash: { "git push": "ask" } },
    command: { inline: { template: "Inline $ARGUMENTS" } },
  }),
  "repo/.kilo/command/project.md": "Project command",
  "repo/.kilo/skills/project/SKILL.md": "---\nname: project\ndescription: Project skill\n---\nProject",
  "repo/kilo2.json": JSON.stringify({ username: "root-kilo2" }),
  "repo/.kilo2/command/internal.md": "Internal command",
  "desktop/kilo.jsonc": JSON.stringify({ username: "desktop" }),
  "desktop/command/desktop.md": "Desktop command",
  "desktop/skills/desktop/SKILL.md": "---\nname: desktop\ndescription: Desktop skill\n---\nDesktop",
}

// The server runs in a child process with HOME and the XDG bases in the temporary root, so it touches no real Kilo
// data, and with its own KILO_CONFIG_DIR.
async function discover(input: { configDir?: string; expected: string; disableProject?: boolean }) {
  const dir = await realpath(await mkdtemp(path.join(os.tmpdir(), "kilo-config-dir-")))
  await using tmp = { dir, [Symbol.asyncDispose]: () => rm(dir, { recursive: true, force: true }) }
  for (const [file, content] of Object.entries(files)) {
    await mkdir(path.dirname(path.join(tmp.dir, file)), { recursive: true })
    await writeFile(path.join(tmp.dir, file), content)
  }
  const child = Bun.spawn(
    [process.execPath, script, path.join(tmp.dir, "repo"), path.join(tmp.dir, "global"), input.expected],
    {
      cwd: path.join(import.meta.dir, ".."),
      env: {
        ...process.env,
        OPENCODE_TEST_HOME: tmp.dir,
        XDG_DATA_HOME: path.join(tmp.dir, "data"),
        XDG_CONFIG_HOME: path.join(tmp.dir, "config"),
        XDG_STATE_HOME: path.join(tmp.dir, "state"),
        XDG_CACHE_HOME: path.join(tmp.dir, "cache"),
        KILO_CONFIG_DIR: input.configDir && path.join(tmp.dir, input.configDir),
        OPENCODE_DISABLE_PROJECT_CONFIG: input.disableProject ? "1" : undefined,
      },
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  expect(code, stderr).toBe(0)
  return JSON.parse(stdout) as { config: string[]; commands: string[]; skills: string[] }
}

test("the server reads kilo.json and .kilo in the project and the global directory, not kilo2 names", async () => {
  const result = await discover({ expected: "project" })
  expect(result.config).toEqual(["global/kilo.jsonc", "global", "repo/kilo.json", "repo/.kilo/kilo.jsonc", "repo/.kilo"])
  expect(result.commands).toEqual(expect.arrayContaining(["global", "inline", "project"]))
  expect(result.commands).not.toContain("internal")
  expect(result.commands).not.toContain("desktop")
  expect(result.skills).toContain("project")
}, 30_000)

test("KILO_CONFIG_DIR adds a config directory after the global and project ones and keeps both", async () => {
  const result = await discover({ configDir: "desktop", expected: "desktop" })
  // Later entries win: the KILO_CONFIG_DIR directory overrides the project, which overrides the global directory.
  expect(result.config).toEqual([
    "global/kilo.jsonc",
    "global",
    "repo/kilo.json",
    "repo/.kilo/kilo.jsonc",
    "repo/.kilo",
    "desktop/kilo.jsonc",
    "desktop",
  ])
  expect(result.commands).toEqual(expect.arrayContaining(["desktop", "global", "inline", "project"]))
  expect(result.skills).toEqual(expect.arrayContaining(["desktop", "project"]))
}, 30_000)

test("KILO_CONFIG_DIR still applies with project config turned off", async () => {
  const result = await discover({ configDir: "desktop", expected: "desktop", disableProject: true })
  expect(result.config).toEqual(["global/kilo.jsonc", "global", "desktop/kilo.jsonc", "desktop"])
  expect(result.commands).toEqual(expect.arrayContaining(["desktop", "global"]))
  expect(result.commands).not.toContain("project")
}, 30_000)

test("a KILO_CONFIG_DIR that does not exist yet adds nothing and breaks nothing", async () => {
  const result = await discover({ configDir: "missing", expected: "project" })
  expect(result.config).toEqual(["global/kilo.jsonc", "global", "repo/kilo.json", "repo/.kilo/kilo.jsonc", "repo/.kilo"])
}, 30_000)

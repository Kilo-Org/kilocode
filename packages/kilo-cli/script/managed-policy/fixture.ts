import { mkdirSync, mkdtempSync, rmSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import {
  clearPolicyCache,
  organizationID,
  prepareWorkspace,
  startManagedPolicyFixture,
  type FixtureOptions,
  type ManagedPolicyFixture,
  type PolicyMode,
  type ProfileOptions,
} from "@kilocode/kilo-e2e/managed-policy/fixture"
import { binary, command, display, run, waitFor } from "./tmux"

export type FixtureContext = {
  root: string
  home: string
  workspace: string
  fixture: ManagedPolicyFixture
}

export async function enroll(fx: ManagedPolicyFixture) {
  await command(binary, ["account", "login", "--device"], { cwd: fx.workspace, env: fx.env })
  await command(binary, ["account", "select-organization", organizationID, "--device"], {
    cwd: fx.workspace,
    env: fx.env,
  })
}

export async function setupFixture(input: {
  options?: FixtureOptions
  profile?: ProfileOptions
  policy?: PolicyMode
  loginOnly?: boolean
}): Promise<FixtureContext> {
  const root = mkdtempSync(join(tmpdir(), "kmp-tui-"))
  const home = join(root, "home")
  const workspace = join(root, "workspace")
  for (const dir of [
    home,
    workspace,
    join(home, "config"),
    join(home, "cache"),
    join(home, "state"),
    join(home, "data"),
  ]) {
    mkdirSync(dir, { recursive: true })
  }
  prepareWorkspace(workspace, root)
  Bun.spawnSync(["git", "init", "-q", workspace], { stdout: "ignore", stderr: "ignore" })
  let fixture: ManagedPolicyFixture | undefined
  try {
    fixture = startManagedPolicyFixture({ home, workspace, options: input.options })
    fixture.setProfile(input.profile ?? { hasPersonalAccount: true })
    fixture.setPolicy({ kind: "document" })
    fixture.setScript([{ kind: "text", text: "Ready." }])
    if (input.loginOnly) {
      await command(binary, ["account", "login", "--device"], { cwd: workspace, env: fixture.env })
    } else {
      await enroll(fixture)
    }
    fixture.setPolicy(input.policy ?? { kind: "document" })
    clearPolicyCache(home)
    return { root, home, workspace, fixture }
  } catch (error) {
    try {
      fixture?.stop()
    } catch {
      // fixture cleanup is best effort
    }
    try {
      rmSync(root, { recursive: true, force: true })
    } catch {
      // temp cleanup is best effort
    }
    throw error
  }
}

export function cleanupFixture(ctx: FixtureContext | undefined) {
  if (!ctx) return
  try {
    ctx.fixture.stop()
  } catch {
    // fixture cleanup is best effort
  }
  try {
    rmSync(ctx.root, { recursive: true, force: true })
  } catch {
    // temp cleanup is best effort
  }
}

let xvfb: ReturnType<typeof Bun.spawn> | undefined
let openbox: ReturnType<typeof Bun.spawn> | undefined

export async function startDisplay() {
  const number = display.replace(/^:/, "")
  const xserver = Bun.spawn(["Xvfb", `:${number}`, "-screen", "0", "1440x900x24", "-nolisten", "tcp", "-ac"], {
    stdout: "ignore",
    stderr: "ignore",
  })
  xvfb = xserver
  try {
    await waitFor(
      () => run(["xdpyinfo", "-display", `:${number}`]).exit === 0,
      (ok) => ok,
      10000,
      "Xvfb display",
    )
    const wm = Bun.spawn(["openbox"], {
      env: { ...(process.env as Record<string, string>), DISPLAY: display },
      stdout: "ignore",
      stderr: "ignore",
    })
    openbox = wm
    await Bun.sleep(400)
  } catch (error) {
    await stopDisplay()
    throw error
  }
}

export async function stopDisplay() {
  try {
    openbox?.kill()
  } catch {
    // openbox cleanup is best effort
  }
  try {
    xvfb?.kill()
  } catch {
    // xvfb cleanup is best effort
  }
  await Promise.race([Promise.all([openbox?.exited, xvfb?.exited]), Bun.sleep(800)])
}

export function stopDisplaySync() {
  try {
    openbox?.kill()
  } catch {
    // openbox cleanup is best effort
  }
  try {
    xvfb?.kill()
  } catch {
    // xvfb cleanup is best effort
  }
}

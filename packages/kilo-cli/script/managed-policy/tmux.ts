import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs"
import { join } from "node:path"
import type { ManagedPolicyFixture } from "@kilocode/kilo-e2e/managed-policy/fixture"
import { decode, normalize } from "./assertions"
import type { ShellMode } from "./report"

export const binary = process.env.KILO_BIN ?? "/opt/kilo/bin/kilo2"
export const outputRoot = process.env.KILO_ARTIFACTS ?? "/artifacts"
export const shotsDir = join(outputRoot, "screenshots")
export const logsDir = join(outputRoot, "logs")
export const display = process.env.DISPLAY ?? ":0"

export const modeEnv = process.env.KILO_MODE
export const mode: ShellMode =
  modeEnv === "dash" || modeEnv === "ksh" || modeEnv === "sh" || modeEnv === "zsh" ? modeEnv : "bash"
export const shells: Record<ShellMode, string> = {
  bash: "/bin/bash",
  dash: "/bin/dash",
  ksh: "/bin/ksh",
  sh: "/bin/sh",
  zsh: "/bin/zsh",
}
export const shellPath = shells[mode]

export function prepareArtifactDirs() {
  mkdirSync(shotsDir, { recursive: true })
  mkdirSync(logsDir, { recursive: true })
}

export function run(command: string[], options: { cwd?: string; env?: Record<string, string | undefined> } = {}) {
  const proc = Bun.spawnSync(command, {
    cwd: options.cwd,
    env: options.env as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  })
  return { exit: proc.exitCode, stdout: decode(proc.stdout), stderr: decode(proc.stderr ?? undefined) }
}

export async function command(
  executable: string,
  args: string[],
  options: { cwd?: string; env?: Record<string, string | undefined>; timeout?: number } = {},
) {
  const timeout = options.timeout ?? 30000
  const proc = Bun.spawn([executable, ...args], {
    cwd: options.cwd,
    env: { ...process.env, ...options.env } as Record<string, string>,
    stdout: "pipe",
    stderr: "pipe",
  })
  let timer: ReturnType<typeof setTimeout> | undefined
  const expired = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      try {
        proc.kill("SIGKILL")
      } catch {
        // process may already have exited
      }
      void proc.stdout.cancel().catch(() => {})
      void proc.stderr.cancel().catch(() => {})
      reject(new Error(`${executable} ${args.join(" ")} timed out after ${timeout}ms`))
    }, timeout)
  })
  const work = Promise.all([proc.exited, new Response(proc.stdout).text(), new Response(proc.stderr).text()])
  work.catch(() => {})
  try {
    const [exit, stdout, stderr] = await Promise.race([work, expired])
    if (exit !== 0) {
      throw new Error(`${executable} ${args.join(" ")} exited ${exit}\n${stdout}\n${stderr}`)
    }
    return { stdout, stderr }
  } finally {
    if (timer) clearTimeout(timer)
  }
}

export async function waitFor<T>(
  read: () => T | Promise<T>,
  accept: (value: T) => boolean,
  timeout: number,
  label: string,
): Promise<T> {
  const deadline = Date.now() + timeout
  let value = await read()
  while (!accept(value) && Date.now() < deadline) {
    await Bun.sleep(80)
    value = await read()
  }
  if (!accept(value)) {
    const rendered = typeof value === "string" ? value.slice(-2000) : JSON.stringify(value).slice(0, 1200)
    throw new Error(`Timed out waiting for ${label}; latest=${rendered}`)
  }
  return value
}

export type Tui = {
  socket: string
  env: Record<string, string>
  raw: () => string
  screen: () => string
  dialog: () => string
  toast: () => string
  send: (text: string) => void
  key: (key: string) => void
  enter: () => void
  escape: () => void
  click: (name: string) => Promise<string>
  shot: (name: string) => string | undefined
  log: (name: string, screen: string) => void
  stop: () => Promise<void>
}

let socketSeq = 0

export async function launchTui(fx: ManagedPolicyFixture, extra: Record<string, string> = {}): Promise<Tui> {
  const socket = `lab${++socketSeq}`
  const env: Record<string, string> = {
    ...(process.env as Record<string, string>),
    ...fx.env,
    ...extra,
    DISPLAY: display,
    TERM: "xterm-256color",
    COLORTERM: "truecolor",
    SHELL: extra.SHELL ?? shellPath,
  }
  const conf = join(outputRoot, `tmux-${socket}.conf`)
  const capture = () => {
    const proc = run(["tmux", "-L", socket, "capture-pane", "-p", "-J", "-t", "kilo"], { env })
    return { ok: proc.exit === 0, text: proc.stdout }
  }
  const raw = () => capture().text
  const screen = () => normalize(raw())
  const dialog = () => screen()
  const toast = () => screen()
  const send = (text: string) => {
    const proc = run(["tmux", "-L", socket, "send-keys", "-t", "kilo", "-l", "--", text], { env })
    if (proc.exit !== 0) throw new Error(`tmux send-keys failed: ${proc.stderr}`)
  }
  const key = (name: string) => {
    const proc = run(["tmux", "-L", socket, "send-keys", "-t", "kilo", name], { env })
    if (proc.exit !== 0) throw new Error(`tmux send-keys ${name} failed: ${proc.stderr}`)
  }

  let xterm: ReturnType<typeof Bun.spawn> | undefined
  const stop = async (debug = false) => {
    if (debug) {
      try {
        const debugCapture = capture()
        writeFileSync(join(logsDir, `launch-${socket}.txt`), debugCapture.text)
        run(["scrot", "-o", join(shotsDir, `launch-${socket}.png`)], { env })
      } catch {
        // launch debug capture is best effort
      }
    }
    run(["tmux", "-L", socket, "kill-server"], { env })
    if (xterm) {
      xterm.kill()
      await Promise.race([xterm.exited, Bun.sleep(500)])
    }
    if (existsSync(conf)) rmSync(conf, { force: true })
  }

  try {
    writeFileSync(
      conf,
      [
        'set -g default-terminal "xterm-256color"',
        "set -g status off",
        "set -g mouse off",
        "set -g history-limit 5000",
        "set -s escape-time 10",
        "",
      ].join("\n"),
    )
    const create = run(
      ["tmux", "-L", socket, "-f", conf, "new-session", "-d", "-s", "kilo", "-x", "159", "-y", "46", binary],
      { cwd: fx.workspace, env },
    )
    if (create.exit !== 0) {
      throw new Error(`tmux new-session failed: ${create.stderr || create.stdout}`)
    }
    xterm = Bun.spawn(
      [
        "xterm",
        "-fa",
        "DejaVu Sans Mono",
        "-fs",
        "11",
        "-fullscreen",
        "-bg",
        "#0b0d12",
        "-fg",
        "#d7dae0",
        "-title",
        "Kilo TUI",
        "-e",
        "tmux",
        "-L",
        socket,
        "attach",
        "-t",
        "kilo",
      ],
      { cwd: fx.workspace, env, stdout: "ignore", stderr: "ignore" },
    )
    await waitFor(
      () => {
        const now = capture()
        if (!now.ok) throw new Error("TUI exited before becoming ready")
        return normalize(now.text)
      },
      (text) =>
        /Fix a TODO in the codebase|What is the tech stack of this project\?|Fix broken tests|Ask anything|Connect a provider/i.test(
          text,
        ),
      45000,
      "TUI home screen",
    )
    await Bun.sleep(250)

    const handle: Tui = {
      socket,
      env,
      raw,
      screen,
      dialog,
      toast,
      send,
      key,
      enter: () => key("Enter"),
      escape: () => key("Escape"),
      async click(name) {
        const file = join(shotsDir, `${name}.png`)
        rmSync(file, { force: true })
        await Bun.sleep(180)
        const proc = run(["scrot", "-o", file], { env })
        if (proc.exit !== 0) throw new Error(`scrot failed: ${proc.stderr}`)
        if (!existsSync(file)) throw new Error(`Screenshot missing: ${file}`)
        return `screenshots/${name}.png`
      },
      shot(name) {
        const file = join(shotsDir, `${name}.png`)
        rmSync(file, { force: true })
        const proc = run(["scrot", "-o", file], { env })
        return proc.exit === 0 && existsSync(file) ? `screenshots/${name}.png` : undefined
      },
      log(name, text) {
        writeFileSync(join(logsDir, `${name}.txt`), text)
      },
      stop: () => stop(),
    }
    return handle
  } catch (error) {
    await stop(true)
    throw error
  }
}

export async function waitScreen(
  tui: Tui,
  pattern: RegExp,
  timeout: number,
  label: string,
  transform?: (text: string) => string,
) {
  return waitFor(
    () => {
      const text = tui.screen()
      return transform ? transform(text) : text
    },
    (text) => pattern.test(text),
    timeout,
    label,
  )
}

export async function submit(tui: Tui, text: string) {
  tui.send(text)
  await Bun.sleep(120)
  tui.enter()
}

export async function enterCommand(tui: Tui, text: string) {
  tui.send(text)
  await Bun.sleep(300)
  tui.enter()
  await Bun.sleep(250)
}

export async function openSlash(tui: Tui, slash: string, pattern: RegExp, label: string) {
  await enterCommand(tui, slash)
  return await waitFor(
    () => tui.dialog(),
    (text) => pattern.test(text),
    15000,
    label,
  )
}

export async function openSlashFull(tui: Tui, slash: string, pattern: RegExp, label: string) {
  await enterCommand(tui, slash)
  return await waitScreen(tui, pattern, 15000, label)
}

export async function closeDialog(tui: Tui) {
  tui.escape()
  await Bun.sleep(180)
}

export async function reloadPolicy(tui: Tui, fx: ManagedPolicyFixture, revision: number, label = "policy reload") {
  const deadline = Date.now() + 20000
  while (Date.now() < deadline) {
    if (fx.policyFetches().includes(revision)) {
      await Bun.sleep(300)
      return
    }
    await command(binary, ["reload"], { cwd: fx.workspace, env: tui.env, timeout: 15000 })
    const settle = Date.now() + 1200
    while (Date.now() < settle) {
      if (fx.policyFetches().includes(revision)) {
        await Bun.sleep(350)
        return
      }
      await Bun.sleep(80)
    }
  }
  throw new Error(`Timed out waiting for ${label}; fetches=${JSON.stringify(fx.policyFetches())}`)
}

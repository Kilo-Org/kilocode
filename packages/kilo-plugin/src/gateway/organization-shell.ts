export * as OrganizationShell from "./organization-shell.js"

import type { KiloPermissionPolicy } from "@kilocode/gateway-core"
import { ShellSelect } from "@opencode/core/shell/select"
import { ShellScan } from "@opencode/core/shell/scan"

export type Interpreter = {
  readonly kind: KiloPermissionPolicy.PolicyShell["kind"]
  readonly name: string
  readonly edition?: "desktop" | "windows" | "unix"
}

const WINDOWS = /^[A-Za-z]:[\\/]|\\|\.exe$/i

/** The interpreter identity for a resolved shell path, following Core's `shell/select` naming rules. */
export function interpreter(shell: string, platform?: string): Interpreter {
  const name = ShellSelect.name(shell)
  if (ShellSelect.ps(shell) || name === "powershell" || name === "pwsh") {
    // The shell path and target platform name the machine the command runs on, not the server evaluating it.
    const windows =
      platform === undefined
        ? process.platform === "win32" || WINDOWS.test(shell)
        : /^win/i.test(platform) || WINDOWS.test(shell)
    return {
      kind: "powershell",
      name,
      edition: !windows ? "unix" : name === "powershell" ? "desktop" : "windows",
    }
  }
  if (name === "bash" || name === "zsh" || name === "sh" || name === "dash" || name === "ksh") return { kind: name, name }
  return { kind: "unsupported", name }
}

/**
 * The parsed command resources and parse uncertainty for one shell invocation. `resources` are Core's own parsed
 * command resources; `command` is the raw text, scanned again only to tell a clean parse from an uncertain one.
 * `opaque` records that the caller already knows the parse was uncertain (a shell request carrying a parse reason).
 */
export function classify(
  shell: string,
  command: string | undefined,
  resources: readonly string[],
  opaque = false,
  platform?: string,
) {
  const runtime = interpreter(shell, platform)
  if (runtime.kind === "unsupported") return { interpreter: runtime, commands: [] as readonly string[], uncertain: true }
  const text = typeof command === "string" ? command : undefined
  if (text === undefined) {
    return { interpreter: runtime, commands: resources, uncertain: resources.length === 0 || opaque }
  }
  const scanned =
    runtime.kind === "powershell"
      ? ShellScan.scanPowerShell(text)
      : ShellScan.scan(text, runtime.kind === "bash" || runtime.kind === "zsh" ? runtime.kind : "posix")
  if (scanned.kind === "opaque") return { interpreter: runtime, commands: [text], uncertain: true }
  const commands =
    resources.length > 0 ? resources : scanned.commands.filter((item) => !item.declaration).map((item) => item.resource)
  return { interpreter: runtime, commands, uncertain: commands.length === 0 || opaque }
}

function shellFor(interpreter: Interpreter, commands: readonly string[], uncertain: boolean): KiloPermissionPolicy.PolicyShell {
  if (interpreter.kind === "powershell") {
    return { kind: "powershell", edition: interpreter.edition ?? "windows", name: interpreter.name, commands, uncertain }
  }
  return { kind: interpreter.kind, name: interpreter.name, commands, uncertain }
}

// Core's compatible shell selection when no metadata names the interpreter (`$SHELL` when usable, else the OS
// default including the Windows pwsh -> powershell -> Git Bash -> cmd.exe order). A platform that differs from the
// host describes a remote target whose Core selection is unknown here, so use that platform's guaranteed shell.
function defaultShell(platform?: string) {
  const windows = platform === undefined ? process.platform === "win32" : /^win/i.test(platform)
  if (windows === (process.platform === "win32")) return ShellSelect.resolve({ priority: "compat" })
  return windows ? "powershell" : "sh"
}

/** Builds `KiloPermissionPolicy.decide`'s shell input from permission event metadata. */
export function shellInput(event: {
  readonly resources: readonly string[]
  readonly metadata?: Record<string, unknown>
}): KiloPermissionPolicy.PolicyShell {
  const named = [event.metadata?.shell, event.metadata?.shellKind, event.metadata?.shell_kind].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  )
  const command = typeof event.metadata?.command === "string" ? event.metadata.command : undefined
  const opaque = typeof event.metadata?.reason === "string"
  const platform =
    typeof event.metadata?.platform === "string" && event.metadata.platform.length > 0
      ? event.metadata.platform
      : undefined
  const shell = named ?? defaultShell(platform)
  if (shell === undefined) {
    return shellFor({ kind: "unsupported", name: "unsupported" }, event.resources, true)
  }
  const classified = classify(shell, command, event.resources, opaque, platform)
  return shellFor(classified.interpreter, classified.commands, classified.uncertain)
}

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
export function interpreter(shell: string): Interpreter {
  const name = ShellSelect.name(shell)
  if (ShellSelect.ps(shell) || name === "powershell" || name === "pwsh") {
    // The shell path names the machine the command runs on, not the server evaluating the policy.
    const windows = process.platform === "win32" || WINDOWS.test(shell)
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
export function classify(shell: string, command: string | undefined, resources: readonly string[], opaque = false) {
  const runtime = interpreter(shell)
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

// Core's shell selection when no metadata names the interpreter: the user's login shell when it is a supported
// shell, otherwise the OS default.
function defaultShell() {
  if (process.platform === "win32") return "pwsh"
  const shell = process.env.SHELL
  if (shell && interpreter(shell).kind !== "unsupported") return shell
  if (process.platform === "darwin") return "/bin/zsh"
  if (process.platform === "linux") return "bash"
  return undefined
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
  const shell = named ?? defaultShell()
  if (shell === undefined) {
    return shellFor({ kind: "unsupported", name: "unsupported" }, event.resources, true)
  }
  const classified = classify(shell, command, event.resources, opaque)
  return shellFor(classified.interpreter, classified.commands, classified.uncertain)
}

export * as OrganizationShell from "./organization-shell.js"

import type { KiloPermissionPolicy } from "@kilocode/gateway-core"
import { ShellSelect } from "@opencode/core/shell/select"
import { ShellScan } from "@opencode/core/shell/scan"

export type Interpreter = {
  readonly kind: KiloPermissionPolicy.PolicyShell["kind"]
  readonly name: string
  readonly edition?: "desktop" | "windows" | "unix"
}

/** The interpreter identity for a resolved shell path, following Core's `shell/select` naming rules. */
export function interpreter(shell: string): Interpreter {
  const name = ShellSelect.name(shell)
  if (ShellSelect.ps(shell) || name === "powershell" || name === "pwsh") {
    return {
      kind: "powershell",
      name,
      edition: process.platform !== "win32" ? "unix" : name === "powershell" ? "desktop" : "windows",
    }
  }
  if (name === "bash" || name === "zsh" || name === "sh" || name === "dash" || name === "ksh") return { kind: name, name }
  return { kind: "unsupported", name }
}

/**
 * The parsed command resources and parse uncertainty for one shell invocation. `resources` are Core's own parsed
 * command resources; `command` is the raw text, scanned again only to tell a clean parse from an uncertain one.
 */
export function classify(shell: string, command: string | undefined, resources: readonly string[]) {
  const runtime = interpreter(shell)
  if (runtime.kind === "unsupported") return { interpreter: runtime, commands: [] as readonly string[], uncertain: true }
  const text = typeof command === "string" ? command : undefined
  if (text === undefined) return { interpreter: runtime, commands: resources, uncertain: resources.length === 0 }
  const scanned =
    runtime.kind === "powershell"
      ? ShellScan.scanPowerShell(text)
      : ShellScan.scan(text, runtime.kind === "bash" || runtime.kind === "zsh" ? runtime.kind : "posix")
  if (scanned.kind === "opaque") return { interpreter: runtime, commands: [text], uncertain: true }
  const commands =
    resources.length > 0 ? resources : scanned.commands.filter((item) => !item.declaration).map((item) => item.resource)
  return { interpreter: runtime, commands, uncertain: commands.length === 0 }
}

function shellFor(interpreter: Interpreter, commands: readonly string[], uncertain: boolean): KiloPermissionPolicy.PolicyShell {
  if (interpreter.kind === "powershell") {
    return { kind: "powershell", edition: interpreter.edition ?? "windows", name: interpreter.name, commands, uncertain }
  }
  return { kind: interpreter.kind, name: interpreter.name, commands, uncertain }
}

/** Builds `KiloPermissionPolicy.decide`'s shell input from permission event metadata. */
export function shellInput(event: {
  readonly resources: readonly string[]
  readonly metadata?: Record<string, unknown>
}): KiloPermissionPolicy.PolicyShell {
  const named = [event.metadata?.shell, event.metadata?.shellKind, event.metadata?.shell_kind].find(
    (value): value is string => typeof value === "string" && value.length > 0,
  )
  if (named === undefined) {
    const platform = process.platform === "win32" ? "pwsh" : process.platform === "darwin" || process.platform === "linux" ? "bash" : ""
    const runtime: Interpreter = platform === "" ? { kind: "unsupported", name: "unsupported" } : interpreter(platform)
    return shellFor(runtime, event.resources, event.resources.length === 0)
  }
  const command = typeof event.metadata?.command === "string" ? event.metadata.command : undefined
  const classified = classify(named, command, event.resources)
  return shellFor(classified.interpreter, classified.commands, classified.uncertain)
}

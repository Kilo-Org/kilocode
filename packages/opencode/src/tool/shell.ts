import { Effect, Fiber, Stream } from "effect" // kilocode_change - Fiber
import os from "os"
import { createWriteStream } from "node:fs"
import * as Tool from "./tool"
import path from "path"
import { containsPath, type InstanceContext } from "../project/instance-context"
import { InstanceState } from "@/effect/instance-state"
import { lazy } from "@/util/lazy"
import { Language, type Node } from "web-tree-sitter"

import { FSUtil } from "@opencode-ai/core/fs-util"
import { fileURLToPath } from "url"
import { Config } from "@/config/config"
import { RuntimeFlags } from "@/effect/runtime-flags"
import { model as modelEnv } from "@/kilocode/process/env" // kilocode_change
import { Shell } from "@opencode-ai/core/shell"
import * as SpawnExit from "@opencode-ai/core/kilocode/spawn-exit" // kilocode_change
import { ShellID } from "./shell/id"

import * as Truncate from "./truncate"
import { Plugin } from "@/plugin"
import { normalizeUrls } from "@/kilocode/util/url" // kilocode_change
import { CommandTimeout } from "@/kilocode/command-timeout" // kilocode_change
import { heredocs } from "@/kilocode/tool/shell-heredoc" // kilocode_change
import { unparsed } from "@/kilocode/tool/shell-unparsed" // kilocode_change
import { pattern } from "@/kilocode/tool/shell-pattern" // kilocode_change
import { classify, interpreter } from "@/kilocode/tool/managed-shell" // kilocode_change
import { ChildProcess } from "effect/unstable/process"
import { ChildProcessSpawner } from "effect/unstable/process/ChildProcessSpawner"
import { ShellPrompt, type Parameters } from "./shell/prompt"
import { BashArity } from "@/permission/arity"
import { mutates as mutatesGit } from "@/kilocode/sandbox/git" // kilocode_change
import * as SandboxPolicy from "@/kilocode/sandbox/policy" // kilocode_change

export { Parameters } from "./shell/prompt"

const MAX_METADATA_LENGTH = 30_000
const KILL_AFTER = "3 seconds" // kilocode_change
const CWD = new Set(["cd", "chdir", "popd", "pushd", "push-location", "set-location"])
const FILES = new Set([
  ...CWD,
  "rm",
  "cp",
  "mv",
  "mkdir",
  "touch",
  "chmod",
  "chown",
  "cat",
  // Leave PowerShell aliases out for now. Common ones like cat/cp/mv/rm/mkdir
  // already hit the entries above, and alias normalization should happen in one
  // place later so we do not risk double-prompting.
  "get-content",
  "set-content",
  "add-content",
  "copy-item",
  "move-item",
  "remove-item",
  "new-item",
  "rename-item",
])
// kilocode_change start
const READ = new Set(["cat", "get-content"])
// kilocode_change end
const CMD_FILES = new Set([
  "copy",
  "del",
  "dir",
  "erase",
  "md",
  "mkdir",
  "move",
  "rd",
  "ren",
  "rename",
  "rmdir",
  "type",
])
const FLAGS = new Set(["-destination", "-literalpath", "-path"])
const SWITCHES = new Set(["-confirm", "-debug", "-force", "-nonewline", "-recurse", "-verbose", "-whatif"])

type Part = {
  type: string
  text: string
}

// kilocode_change start
type Access = "read" | "unknown"
// kilocode_change end

type Scan = {
  dirs: Set<string>
  patterns: Set<string>
  always: Set<string>
  access: Access // kilocode_change
}

type Chunk = {
  text: string
  size: number
}

const resolveWasm = (asset: string) => {
  if (asset.startsWith("file://")) return fileURLToPath(asset)
  if (asset.startsWith("/") || /^[a-z]:/i.test(asset)) return asset
  const url = new URL(asset, import.meta.url)
  return fileURLToPath(url)
}

function parts(node: Node) {
  const out: Part[] = []
  for (let i = 0; i < node.childCount; i++) {
    const child = node.child(i)
    if (!child) continue
    if (child.type === "command_elements") {
      for (let j = 0; j < child.childCount; j++) {
        const item = child.child(j)
        if (!item || item.type === "command_argument_sep" || item.type === "redirection") continue
        out.push({ type: item.type, text: item.text })
      }
      continue
    }
    if (
      child.type !== "command_name" &&
      child.type !== "command_name_expr" &&
      child.type !== "glob_pattern" && // kilocode_change - zsh glob arguments also carry path prefixes
      child.type !== "word" &&
      child.type !== "string" &&
      child.type !== "raw_string" &&
      child.type !== "concatenation"
    ) {
      continue
    }
    out.push({ type: child.type, text: child.text })
  }
  return out
}

function source(node: Node) {
  return (node.parent?.type === "redirected_statement" ? node.parent.text : node.text).trim()
}

// kilocode_change start
function access(cmd: string, node: Node): Access {
  if (!READ.has(cmd)) return "unknown"
  if (node.parent?.type === "redirected_statement") return "unknown"
  return "read"
}
// kilocode_change end

function commands(node: Node) {
  return node.descendantsOfType("command").filter((child): child is Node => Boolean(child))
}

function unquote(text: string) {
  if (text.length < 2) return text
  const first = text[0]
  const last = text[text.length - 1]
  if ((first === '"' || first === "'") && first === last) return text.slice(1, -1)
  return text
}

// kilocode_change start - keep `..` intact so symlink resolution runs before parent segments collapse
function glue(root: string, rest: string) {
  if (rest.length === 0) return root
  if (root.endsWith("/") || root.endsWith("\\")) return root + rest
  return root + (root.includes("\\") ? "\\" : "/") + rest
}

function tilde(text: string) {
  if (text.startsWith("~/") || text.startsWith("~\\")) return text.slice(2)
  if (!text.startsWith("~")) return
  const name = os.userInfo().username
  if (text === `~${name}`) return ""
  if (text.startsWith(`~${name}/`) || text.startsWith(`~${name}\\`)) return text.slice(name.length + 2)
}

function home(text: string) {
  const root = os.homedir()
  if (text === "~") return root
  const rest = tilde(text)
  if (rest == null) return text
  return glue(root, rest)
}

function literal(text: string, cwd: string) {
  const rules = [
    ["$PWD", cwd],
    ["${PWD}", cwd],
    ["$HOME", os.homedir()],
    ["${HOME}", os.homedir()],
  ] as const
  const hit = rules.find(
    (rule) => text === rule[0] || text.startsWith(`${rule[0]}/`) || text.startsWith(`${rule[0]}\\`),
  )
  if (!hit) return
  if (text === hit[0]) return hit[1]
  const rest = text.slice(hit[0].length + 1)
  if (rest.includes("$") || rest.includes("`")) return
  return glue(hit[1], rest)
}
// kilocode_change end

function envValue(key: string) {
  if (process.platform !== "win32") return process.env[key]
  const name = Object.keys(process.env).find((item) => item.toLowerCase() === key.toLowerCase())
  return name ? process.env[name] : undefined
}

function auto(key: string, cwd: string, shell: string) {
  const name = key.toUpperCase()
  if (name === "HOME") return os.homedir()
  if (name === "PWD") return cwd
  if (name === "PSHOME") return path.dirname(shell)
}

function expand(text: string, cwd: string, shell: string) {
  const out = unquote(text)
    .replace(/\$\{env:([^}]+)\}/gi, (_, key: string) => envValue(key) || "")
    .replace(/\$env:([A-Za-z_][A-Za-z0-9_]*)/gi, (_, key: string) => envValue(key) || "")
    .replace(/\$\{(HOME|PWD|PSHOME)\}/gi, (_, key: string) => auto(key, cwd, shell) || "")
    .replace(/\$(HOME|PWD|PSHOME)(?=$|[\\/])/gi, (_, key: string) => auto(key, cwd, shell) || "")
  return home(out)
}

function provider(text: string) {
  const match = text.match(/^([A-Za-z]+)::(.*)$/)
  if (match) {
    if (match[1].toLowerCase() !== "filesystem") return
    return match[2]
  }
  const prefix = text.match(/^([A-Za-z]+):(.*)$/)
  if (!prefix) return text
  if (prefix[1].length === 1) return text
  return
}

function dynamic(text: string, ps: boolean) {
  if (text.startsWith("(") || text.startsWith("@(")) return true
  if (text.includes("$(") || text.includes("${") || text.includes("`")) return true
  if (ps) return /\$(?!env:)/i.test(text)
  return text.includes("$")
}

function prefix(text: string) {
  const match = /[?*[]/.exec(text)
  if (!match) return text
  if (match.index === 0) return
  return text.slice(0, match.index)
}

function pathArgs(list: Part[], ps: boolean, cmd = false) {
  if (!ps) {
    return list
      .slice(1)
      .filter(
        (item) =>
          !item.text.startsWith("-") &&
          !(cmd && item.text.startsWith("/")) &&
          !(list[0]?.text === "chmod" && item.text.startsWith("+")),
      )
      .map((item) => item.text)
  }

  const out: string[] = []
  let want = false
  for (const item of list.slice(1)) {
    if (want) {
      out.push(item.text)
      want = false
      continue
    }
    if (item.type === "command_parameter") {
      const flag = item.text.toLowerCase()
      if (SWITCHES.has(flag)) continue
      want = FLAGS.has(flag)
      continue
    }
    out.push(item.text)
  }
  return out
}

function preview(text: string) {
  if (text.length <= MAX_METADATA_LENGTH) return text
  return "...\n\n" + text.slice(-MAX_METADATA_LENGTH)
}

function tail(text: string, maxLines: number, maxBytes: number) {
  const lines = text.split("\n")
  if (lines.length <= maxLines && Buffer.byteLength(text, "utf-8") <= maxBytes) {
    return {
      text,
      cut: false,
    }
  }

  const out: string[] = []
  let bytes = 0
  for (let i = lines.length - 1; i >= 0 && out.length < maxLines; i--) {
    const size = Buffer.byteLength(lines[i], "utf-8") + (out.length > 0 ? 1 : 0)
    if (bytes + size > maxBytes) {
      if (out.length === 0) {
        const buf = Buffer.from(lines[i], "utf-8")
        let start = buf.length - maxBytes
        if (start < 0) start = 0
        while (start < buf.length && (buf[start] & 0xc0) === 0x80) start++
        out.unshift(buf.subarray(start).toString("utf-8"))
      }
      break
    }
    out.unshift(lines[i])
    bytes += size
  }
  return {
    text: out.join("\n"),
    cut: true,
  }
}

// kilocode_change start - select the grammar for the actual interpreter on every launch path
const parse = Effect.fn("ShellTool.parse")(function* (command: string, shell: string) {
  const tree = yield* Effect.promise(async () => {
    const p = await parser()
    const kind = interpreter(shell).kind
    const grammar = kind === "zsh" ? await p.zsh() : kind === "powershell" ? p.ps : p.bash
    return grammar.parse(command)
  })
  // kilocode_change end
  if (!tree) throw new Error("Failed to parse command")
  return tree
})

// kilocode_change start - managed scan for launch paths that do not use the local shell analyzer
const scanTree = (command: string, shell: string) =>
  Effect.acquireRelease(parse(command, shell), (tree) => Effect.sync(() => tree.delete()))

export const classifyShell = Effect.fn("ShellTool.classify")(function* (command: string, shell: string) {
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const tree = yield* scanTree(command, shell)
      return classify(tree.rootNode, shell, command, FILES)
    }),
  )
})
// kilocode_change end

const ask = Effect.fn("ShellTool.ask")(function* (
  ctx: Tool.Context,
  scan: Scan,
  command: string,
  metadata: ReturnType<typeof heredocs>, // kilocode_change
  managed: { managedShell: ReturnType<typeof classify>["managedShell"]; managedDirs: string[] }, // kilocode_change
  description?: string, // kilocode_change
) {
  // kilocode_change
  if (scan.dirs.size > 0) {
    const directories = Array.from(scan.dirs)
    const globs = directories.map((dir) => {
      if (process.platform === "win32") return FSUtil.normalizePathPattern(path.join(dir, "*"))
      return path.join(dir, "*")
    })
    yield* ctx.ask({
      permission: "external_directory",
      patterns: globs,
      always: globs,
      // kilocode_change start - retain read classification alongside upstream permission context
      metadata: {
        command,
        ...(description ? { description } : {}),
        directories,
        patterns: globs,
        ...(scan.access === "read" ? { access: "read" as const } : {}),
        ...metadata,
      },
      // kilocode_change end
    })
  }

  // kilocode_change start
  if (managed.managedDirs.length > 0) {
    yield* ctx.ask({
      permission: "external_directory",
      patterns: managed.managedDirs,
      always: [],
      metadata: { command, ...(description ? { description } : {}), ...metadata },
      managedOnly: true,
    })
  }
  // kilocode_change end
  yield* ctx.ask({
    permission: ShellID.ToolID,
    patterns: scan.patterns.size ? Array.from(scan.patterns) : [command], // kilocode_change
    always: Array.from(scan.always),
    metadata: { command: normalizeUrls(command), ...(description ? { description } : {}), ...metadata }, // kilocode_change
    managedShell: managed.managedShell, // kilocode_change
    ...(scan.patterns.size ? {} : { managedOnly: true }), // kilocode_change
  })
})

// kilocode_change start
type PermissionInput = {
  command: string
  cwd: string
  shell: string
  description?: string
  escalate?: boolean // kilocode_change
}

export const ShellPermission = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner
  const fs = yield* FSUtil.Service

  const cygpath = Effect.fn("ShellTool.cygpath")(function* (shell: string, text: string) {
    const lines = yield* spawner
      .lines(ChildProcess.make(shell, ["-lc", 'cygpath -w -- "$1"', "_", text]))
      .pipe(Effect.catch(() => Effect.succeed([] as string[])))
    const file = lines[0]?.trim()
    if (!file) return
    return FSUtil.normalizePath(file)
  })

  const resolve = Effect.fn("ShellTool.resolvePath")(function* (text: string, root: string, shell: string) {
    if (process.platform === "win32") {
      if (Shell.posix(shell) && text.startsWith("/") && FSUtil.windowsPath(text) === text) {
        const file = yield* cygpath(shell, text)
        if (file) return file
      }
      return FSUtil.normalizePath(path.resolve(root, FSUtil.windowsPath(text)))
    }
    return path.resolve(root, text)
  })

  // A path inside the project can still point outside through a symlink that already exists.
  // Apply `..` to the symlink target so `linkdir/../outside/file` stays on the real path.
  // Commands that create the link and read it in the same invocation are not visible yet.
  const normalize = (file: string) => (process.platform === "win32" ? FSUtil.normalizePath(file) : file)
  const drive = (text: string) => process.platform === "win32" && /^[A-Za-z]:(?![\\/])/.test(text)
  const absolute = (root: string, text: string) => {
    if (path.isAbsolute(text)) return text
    if (process.platform === "win32" && /^[A-Za-z]:/.test(text)) return text
    if (root.endsWith("/") || root.endsWith("\\")) return root + text
    return root + (root.includes("\\") ? "\\" : "/") + text
  }
  const segments = (file: string) => {
    if (process.platform === "win32") {
      const text = file.replaceAll("/", "\\")
      if (text.startsWith("\\\\")) {
        const bits = text.split("\\").filter((part) => part.length > 0)
        const base = bits.length >= 2 ? `\\\\${bits[0]}\\${bits[1]}` : text
        return { base, parts: bits.slice(2) }
      }
      const matched = /^([A-Za-z]:)(.*)$/.exec(text)
      if (matched) {
        const rest = matched[2].replace(/^\\/, "")
        return { base: `${matched[1]}\\`, parts: rest.length === 0 ? [] : rest.split("\\") }
      }
    }
    return { base: "/", parts: file.split("/") }
  }
  // Node's realpath folds `..` before it reads symlinks, so walk one segment at a time.
  const physical = Effect.fn("ShellTool.physical")(function* (file: string) {
    const parsed = segments(file)
    let current = parsed.base
    const pending: string[] = []
    for (const part of parsed.parts) {
      if (part.length === 0 || part === ".") continue
      if (part === "..") {
        if (pending.length > 0) {
          pending.pop()
          continue
        }
        const parent = path.dirname(current)
        if (parent !== current) current = parent
        continue
      }
      if (pending.length > 0) {
        pending.push(part)
        continue
      }
      const next = path.join(current, part)
      const hit = yield* fs.realPath(next).pipe(Effect.option)
      if (hit._tag === "None") {
        pending.push(part)
        continue
      }
      current = normalize(hit.value)
    }
    if (pending.length === 0) return normalize(current)
    return normalize(path.join(current, ...pending))
  })
  const external = Effect.fn("ShellTool.external")(function* (file: string, instance: InstanceContext) {
    const up = file.split(/[\\/]/).includes("..")
    if (!up && !containsPath(file, instance)) return file
    const real = yield* physical(file)
    if (containsPath(real, instance)) return undefined
    return real
  })

  const argpath = Effect.fn("ShellTool.argPath")(function* (arg: string, cwd: string, ps: boolean, shell: string) {
    const bare = unquote(arg)
    // kilocode_change - single quotes are literal; `$PWD`/`$HOME` stay static and keep `..`
    const quoted = arg.length >= 2 && arg.startsWith("'") && arg.endsWith("'")
    const plain = quoted ? bare : (literal(bare, cwd) ?? home(bare))
    const text = ps ? expand(arg, cwd, shell) : plain
    const file = text && prefix(text)
    if (!file || dynamic(file, ps)) return
    const next = ps ? provider(file) : file
    if (!next) return
    const parts = next.split(/[\\/]/)
    if (!parts.includes("..") || drive(next)) return yield* resolve(next, cwd, shell)
    if (
      process.platform === "win32" &&
      Shell.posix(shell) &&
      next.startsWith("/") &&
      FSUtil.windowsPath(next) === next
    ) {
      const converted = yield* cygpath(shell, next)
      if (converted) return converted
    }
    const raw = process.platform === "win32" ? FSUtil.windowsPath(next) : next
    return absolute(cwd, raw)
  })

  const collect = Effect.fn("ShellTool.collect")(function* (
    root: Node,
    cwd: string,
    ps: boolean,
    shell: string,
    instance: InstanceContext,
  ) {
    const scan: Scan = {
      dirs: new Set<string>(),
      patterns: new Set<string>(),
      always: new Set<string>(),
      access: "read",
    }
    const kind = ShellID.toKind(Shell.name(shell))

    const nodes = commands(root)
    if (root.descendantsOfType("file_redirect").length > 0) scan.access = "unknown"
    if (nodes.some((node) => !READ.has((ps ? parts(node)[0]?.text.toLowerCase() : parts(node)[0]?.text) ?? ""))) {
      scan.access = "unknown"
    }

    for (const node of nodes) {
      const command = parts(node)
      const tokens = command.map((item) => item.text)
      const cmd = ps || kind === "cmd" ? tokens[0]?.toLowerCase() : tokens[0]

      if (cmd && (FILES.has(cmd) || (kind === "cmd" && CMD_FILES.has(cmd)))) {
        const accessKind = access(cmd, node)
        for (const arg of pathArgs(command, ps, kind === "cmd")) {
          const resolved = yield* argpath(arg, cwd, ps, shell)
          yield* Effect.logInfo("resolved path", { arg, resolved })
          if (!resolved) continue
          const target = yield* external(resolved, instance)
          if (!target) continue
          const dir = (yield* fs.isDir(target)) ? target : path.dirname(target)
          scan.dirs.add(dir)
          if (accessKind !== "read") scan.access = "unknown"
        }
      }

      if (tokens.length && (!cmd || !CWD.has(cmd))) {
        scan.patterns.add(pattern(node, kind, source(node))) // kilocode_change - mask inert operators (quoted, /dev/null) for read-only rules
        scan.always.add(BashArity.prefix(tokens).join(" ") + " *")
      }
    }

    // kilocode_change start - fail closed on commands the grammar failed to parse (#12326)
    const lost = unparsed(root, nodes.length)
    if (lost.length > 0) scan.access = "unknown"
    for (const pattern of lost) {
      scan.patterns.add(pattern)
    }
    // kilocode_change end

    return scan
  })

  const dirGlob = (dir: string) =>
    process.platform === "win32" ? FSUtil.normalizePathPattern(path.join(dir, "*")) : path.join(dir, "*")

  // kilocode_change start
  const joined = Effect.fn("ShellTool.joinedPath")(function* (
    entry: { dirs: string[]; file: string },
    cwd: string,
    shell: string,
  ) {
    let base = yield* fs.resolve(cwd)
    for (const step of entry.dirs) {
      if (process.platform === "win32") {
        base = yield* fs.resolve(yield* resolve(step, base, shell))
        continue
      }
      if (step.startsWith("/")) base = "/"
      for (const part of step.split("/")) {
        if (!part || part === ".") continue
        if (part === "..") {
          base = path.dirname(base)
          continue
        }
        base = yield* fs.resolve(path.join(base, part))
      }
    }
    if (process.platform === "win32") return yield* resolve(entry.file, base, shell)
    if (entry.file.startsWith("/")) base = "/"
    const parts = entry.file.split("/")
    let last = -1
    for (let i = parts.length - 1; i >= 0; i--) {
      const part = parts[i]
      if (part && part !== ".") {
        last = i
        break
      }
    }
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i]
      if (!part || part === ".") continue
      if (part === "..") {
        base = path.dirname(base)
        continue
      }
      base = i === last ? path.join(base, part) : yield* fs.resolve(path.join(base, part))
    }
    return base
  })
  // kilocode_change end

  const managed = Effect.fn("ShellTool.managed")(function* (
    root: Node,
    input: PermissionInput,
    instance: InstanceContext,
    scanned: Set<string>,
  ) {
    // kilocode_change start - check file aliases without changing local permission patterns
    const args = new Set<string>()
    const { managedShell, paths, joins } = classify(root, input.shell, input.command, FILES, (node, name, cmdlet) => {
      if (FILES.has(name) || !FILES.has(cmdlet)) return
      for (const arg of pathArgs(parts(node), true)) args.add(arg)
    })
    for (const arg of args) {
      const file = yield* argpath(arg, input.cwd, true, input.shell)
      if (file) paths.add(file)
    }
    // kilocode_change end
    // kilocode_change start - append env chdir joins and resolve their physical working directories
    const dirs = new Set<string>()
    const mark = Effect.fn("ShellTool.managedDir")(function* (resolved: string) {
      if (containsPath(resolved, instance)) return
      const dir = (yield* fs.isDir(resolved)) ? resolved : path.dirname(resolved)
      if (!scanned.has(dir)) dirs.add(dirGlob(dir))
    })
    for (const file of paths) {
      const resolved = yield* resolve(file, input.cwd, input.shell)
      yield* mark(resolved)
    }
    for (const entry of joins) {
      yield* mark(yield* joined(entry, input.cwd, input.shell))
    }
    return { managedShell, managedDirs: [...dirs] }
    // kilocode_change end
  })

  const check = Effect.fn("ShellTool.permission")(function* (ctx: Tool.Context, input: PermissionInput) {
    const instance = yield* InstanceState.context
    const ps = Shell.ps(input.shell)
    yield* Effect.scoped(
      Effect.gen(function* () {
        const tree = yield* scanTree(input.command, input.shell) // kilocode_change
        const scan = yield* collect(tree.rootNode, input.cwd, ps, input.shell, instance)
        const metadata = heredocs(tree.rootNode, ShellID.toKind(Shell.name(input.shell))) // kilocode_change
        // kilocode_change start - a symlinked working directory can escape the project
        const outside = yield* external(input.cwd, instance)
        if (outside) {
          scan.dirs.add(outside)
          scan.access = "unknown"
        }
        // kilocode_change end
        const descriptor = yield* managed(tree.rootNode, input, instance, scan.dirs)
        yield* ask(ctx, scan, input.command, metadata, descriptor, input.description)
        const gitMutation = commands(tree.rootNode).some((node) => mutatesGit(node.text))
        if (input.escalate && gitMutation) {
          yield* ctx.ask({
            permission: "sandbox_escalation", // kilocode_change
            patterns: [input.command],
            always: [],
            metadata: {
              command: normalizeUrls(input.command),
              ...(input.description ? { description: input.description } : {}),
              sandboxEscalation: true,
            },
          })
        }
      }),
    )
  })

  // kilocode_change start - expose the tree-sitter scan (sub-command patterns + external-dir globs) for skill-shell batching
  const decompose = Effect.fn("ShellTool.decompose")(function* (input: {
    command: string
    cwd: string
    shell: string
  }) {
    const instance = yield* InstanceState.context
    const ps = Shell.ps(input.shell)
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const tree = yield* scanTree(input.command, input.shell)
        const scan = yield* collect(tree.rootNode, input.cwd, ps, input.shell, instance)
        const outside = yield* external(input.cwd, instance)
        if (outside) scan.dirs.add(outside)
        const descriptor = yield* managed(tree.rootNode, input, instance, scan.dirs)
        return { patterns: Array.from(scan.patterns), dirs: Array.from(scan.dirs, dirGlob), ...descriptor }
      }),
    )
  })
  // kilocode_change end

  return { ask: check, resolve, decompose } // kilocode_change - decompose for skill-shell
})
// kilocode_change end

function cmd(shell: string, command: string, cwd: string, env: NodeJS.ProcessEnv) {
  if (process.platform === "win32" && Shell.ps(shell)) {
    // kilocode_change start - PowerShell args
    return ChildProcess.make(shell, Shell.args(shell, command, cwd), {
      // kilocode_change end
      cwd,
      env,
      stdin: "ignore",
      detached: false,
      forceKillAfter: KILL_AFTER, // kilocode_change
    })
  }

  return ChildProcess.make(command, [], {
    shell,
    cwd,
    env,
    stdin: "ignore",
    detached: process.platform !== "win32",
    forceKillAfter: KILL_AFTER, // kilocode_change - also bound cleanup on fiber interruption
  })
}
const parser = lazy(async () => {
  const { Parser } = await import("web-tree-sitter")
  const { default: treeWasm } = await import("web-tree-sitter/tree-sitter.wasm" as string, {
    with: { type: "wasm" },
  })
  const treePath = resolveWasm(treeWasm)
  await Parser.init({
    locateFile() {
      return treePath
    },
  })
  const { default: bashWasm } = await import("tree-sitter-bash/tree-sitter-bash.wasm" as string, {
    with: { type: "wasm" },
  })
  const { default: psWasm } = await import("tree-sitter-powershell/tree-sitter-powershell.wasm" as string, {
    with: { type: "wasm" },
  })
  const bashPath = resolveWasm(bashWasm)
  const psPath = resolveWasm(psWasm)
  const [bashLanguage, psLanguage] = await Promise.all([Language.load(bashPath), Language.load(psPath)])
  const bash = new Parser()
  bash.setLanguage(bashLanguage)
  const ps = new Parser()
  ps.setLanguage(psLanguage)
  // kilocode_change start - bundle the dedicated grammar, but load it only for zsh
  const zsh = lazy(async () => {
    const { default: wasm } = await import("tree-sitter-zsh/tree-sitter-zsh.wasm" as string, {
      with: { type: "wasm" },
    })
    return new Parser().setLanguage(await Language.load(resolveWasm(wasm)))
  })
  return { bash, ps, zsh }
  // kilocode_change end
})

export const ShellTool = Tool.define(
  ShellID.ToolID,
  Effect.gen(function* () {
    const config = yield* Config.Service
    const spawner = yield* ChildProcessSpawner
    const trunc = yield* Truncate.Service
    const plugin = yield* Plugin.Service
    const flags = yield* RuntimeFlags.Service
    const permission = yield* ShellPermission // kilocode_change
    const defaultTimeoutMs = flags.bashDefaultTimeoutMs ?? 2 * 60 * 1000

    const shellEnv = Effect.fn("ShellTool.shellEnv")(function* (ctx: Tool.Context, cwd: string) {
      const extra = yield* plugin.trigger(
        "shell.env",
        { cwd, sessionID: ctx.sessionID, callID: ctx.callID },
        { env: {} },
      )
      return modelEnv(extra.env) // kilocode_change - model shells must not inherit backend credentials
    })

    const run = Effect.fn("ShellTool.run")(function* (
      input: {
        shell: string
        command: string
        cwd: string
        env: NodeJS.ProcessEnv
        timeout: number
        description: string // kilocode_change
      },
      ctx: Tool.Context,
    ) {
      const limits = yield* trunc.limits()
      const keep = limits.maxBytes * 2
      let full = ""
      let last = ""
      const list: Chunk[] = []
      let used = 0
      let file = ""
      let sink: ReturnType<typeof createWriteStream> | undefined
      let cut = false
      let expired = false
      let aborted = false

      const closeSink = Effect.fnUntraced(function* () {
        const stream = sink
        if (!stream) return
        sink = undefined
        if (stream.destroyed || stream.closed) return
        yield* Effect.promise(
          () =>
            new Promise<void>((resolve) => {
              let settled = false
              const done = () => {
                if (settled) return
                settled = true
                stream.off("close", done)
                stream.off("error", done)
                stream.off("finish", done)
                resolve()
              }
              stream.once("close", done)
              stream.once("error", done)
              stream.once("finish", done)
              stream.end(done)
            }),
        ).pipe(Effect.catch(() => Effect.void))
      })

      yield* ctx.metadata({
        metadata: {
          output: "",
        },
      })

      const code: number | null = yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.addFinalizer(closeSink)
          // kilocode_change start - POSIX provides an owned process group after the shell exits
          if (ctx.recheck) yield* ctx.recheck()
          const child = cmd(input.shell, input.command, input.cwd, input.env)
          const handle = yield* spawner.spawn(process.platform === "win32" ? child : SpawnExit.attach(child))
          // kilocode_change end

          const reader = yield* Effect.forkScoped(
            // kilocode_change - keep the fiber so trailing output can be drained
            Stream.runForEach(Stream.decodeText(handle.all), (chunk) => {
              const size = Buffer.byteLength(chunk, "utf-8")
              list.push({ text: chunk, size })
              used += size
              while (used > keep && list.length > 1) {
                const item = list.shift()
                if (!item) break
                used -= item.size
                cut = true
              }

              last = preview(last + chunk)

              if (file) {
                sink?.write(chunk)
              } else {
                full += chunk
                if (Buffer.byteLength(full, "utf-8") > limits.maxBytes) {
                  return trunc.write(full).pipe(
                    Effect.andThen((next) =>
                      Effect.sync(() => {
                        file = next
                        cut = true
                        sink = createWriteStream(next, { flags: "a" })
                        full = ""
                      }),
                    ),
                    Effect.andThen(
                      ctx.metadata({
                        metadata: {
                          output: last,
                        },
                      }),
                    ),
                  )
                }
              }

              return ctx.metadata({
                metadata: {
                  output: last,
                },
              })
            }),
          )

          const abort = Effect.callback<void>((resume) => {
            if (ctx.abort.aborted) return resume(Effect.void)
            const handler = () => resume(Effect.void)
            ctx.abort.addEventListener("abort", handler, { once: true })
            return Effect.sync(() => ctx.abort.removeEventListener("abort", handler))
          })

          const timeout = Effect.sleep(`${CommandTimeout.duration(input.timeout)} millis`) // kilocode_change

          const exit = yield* Effect.raceAll([
            handle.exitCode.pipe(Effect.map((code) => ({ kind: "exit" as const, code }))),
            abort.pipe(Effect.map(() => ({ kind: "abort" as const, code: null }))),
            timeout.pipe(Effect.map(() => ({ kind: "timeout" as const, code: null }))),
          ])

          if (exit.kind === "abort") {
            aborted = true
            yield* handle.kill({ forceKillAfter: KILL_AFTER }).pipe(Effect.orDie) // kilocode_change
          }
          if (exit.kind === "timeout") {
            expired = true
            yield* handle.kill({ forceKillAfter: KILL_AFTER }).pipe(Effect.orDie) // kilocode_change
          }

          // kilocode_change start - drain buffered output after foreground exit, but do not
          // keep waiting if a descendant still holds a pipe open.
          yield* Fiber.await(reader).pipe(Effect.timeout("3 seconds"), Effect.ignore)
          // kilocode_change end

          return exit.kind === "exit" ? exit.code : null
        }),
      ).pipe(Effect.orDie)

      const meta: string[] = []
      if (expired) {
        // kilocode_change start
        meta.push(
          CommandTimeout.message(input.timeout, "shell tool terminated command") ??
            `shell tool terminated command after exceeding timeout ${input.timeout} ms. If this command is expected to take longer and is not waiting for interactive input, retry with a larger timeout value in milliseconds.`,
        )
        // kilocode_change end
      }
      if (aborted) meta.push("User aborted the command")
      const raw = list.map((item) => item.text).join("")
      const end = tail(raw, limits.maxLines, limits.maxBytes)
      if (end.cut) cut = true
      if (!file && end.cut) {
        file = yield* trunc.write(raw)
      }

      let output = end.text
      if (!output) output = "(no output)"

      if (cut && file) {
        output = `...output truncated...\n\nFull output saved to: ${file}\n\n` + output
      }

      if (meta.length > 0) {
        output += "\n\n<shell_metadata>\n" + meta.join("\n") + "\n</shell_metadata>"
      }
      return {
        title: input.description, // kilocode_change - UI shows the model's description, command goes in metadata
        metadata: {
          output: last || preview(output),
          exit: code,
          description: input.description, // kilocode_change
          truncated: cut,
          ...(cut && file ? { outputPath: file } : {}),
        },
        output,
      }
    })

    return () =>
      Effect.gen(function* () {
        const cfg = yield* config.get()
        const shell = Shell.acceptable(cfg.shell)
        const name = Shell.name(shell)
        const limits = yield* trunc.limits()
        const prompt = ShellPrompt.render(name, process.platform, limits, defaultTimeoutMs)
        yield* Effect.logInfo("shell tool using shell", { shell })

        return {
          description: prompt.description,
          parameters: prompt.parameters,
          execute: (params: Parameters, ctx: Tool.Context) =>
            Effect.gen(function* () {
              const instanceCtx = yield* InstanceState.context
              const cwd = params.workdir
                ? yield* permission.resolve(params.workdir, instanceCtx.directory, shell)
                : instanceCtx.directory
              if (params.timeout !== undefined && params.timeout < 0) {
                throw new Error(`Invalid timeout value: ${params.timeout}. Timeout must be a positive number.`)
              }
              const timeout = CommandTimeout.clamp(params.timeout ?? defaultTimeoutMs).timeout // kilocode_change
              const sandboxed = ctx.extra?.["sandboxed"] === true
              yield* permission.ask(ctx, {
                command: params.command,
                cwd,
                shell,
                description: params.description,
                escalate: sandboxed, // kilocode_change
              }) // kilocode_change
              const approved = ctx.extra?.["sandboxEscalation"] === true
              if (ctx.extra) ctx.extra["sandboxEscalation"] = false
              return yield* SandboxPolicy.executeEscalated(
                approved,
                run(
                  {
                    shell,
                    command: params.command,
                    cwd,
                    env: yield* shellEnv(ctx, cwd),
                    timeout,
                    description: params.description ?? params.command, // kilocode_change
                  },
                  ctx,
                ),
              )
            }),
        }
      })
  }),
)

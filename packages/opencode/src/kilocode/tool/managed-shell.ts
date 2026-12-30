import { type PolicyShell, spellings } from "@kilocode/kilo-gateway/permission-policy"
import { Shell } from "@opencode-ai/core/shell"
import { posix } from "node:path"
import type { Node } from "web-tree-sitter"

const UNIX = new Set(["program", "list", "pipeline", "redirected_statement"])
const PS = new Set(["program", "statement_list", "empty_statement", "pipeline", "pipeline_chain"])
const PRECOMMAND = new Set(["-", "builtin", "command", "coproc", "env", "exec", "nocorrect", "noglob", "time"])
const ENV_OPERAND = /^-(?:[i0v]*[aCuP]|-(?:argv0|chdir|unset))$/
const ENV_SPLIT = /^(?:-[i0v]*S(.+)?|--split-string(?:=(.*))?)$/s
const ESCAPES: Record<string, string> = { f: "\f", n: "\n", r: "\r", t: "\t", v: "\v", _: " " }
const DYNAMIC = new Set(["autoload", "emulate", "functions", "let", "set", "setopt", "unsetopt", "zmodload"])
const INTERPRETER = /(?:^|\/)(?:bash|dash|ksh|sh|zsh|fish|pwsh|powershell)(?:\.exe)?$/i
const OPERATORS = new Set([";", "\n", "&&", "||", "|"])
const REDIRECTS = new Set([">", ">>", ">|", "&>", "&>>", "<", "<>"])
const BARE = /^[\w./:+%,=@-]+$/
const NAME = /^[\w./:+\\-]+$/
const ABSOLUTE = /^(?:[A-Za-z]:[\\/]|[\\/])/
const NONSPACE = /[^ \t\r\n]/
const DISPATCH = new Set([
  ".",
  "alias",
  "builtin",
  "command",
  "enable",
  "eval",
  "exec",
  "source",
  "trap",
  "invoke-command",
  "invoke-expression",
  "start-process",
  "start-job",
  "start-threadjob",
  "icm",
  "iex",
  "saps",
])
const LOCATIONS = new Set([
  "cd",
  "chdir",
  "pushd",
  "popd",
  "set-location",
  "push-location",
  "pop-location",
  "sl",
  "sp",
  "pp",
])

type Word = { text: string; value: string | undefined; dynamic?: boolean }
type Join = { dirs: string[]; file: string }

// env -S joins quoted and unquoted fragments of one argument. Decode its escapes
// without expanding environment variables or interpreting the input as a shell.
function split(input: string) {
  const words: Word[] = []
  let quote = ""
  let word: string | undefined
  let dynamic = false
  const push = () => {
    if (word == null) return
    words.push({ text: word, value: word, dynamic })
    word = undefined
    dynamic = false
  }
  for (let i = 0; i < input.length; i++) {
    const ch = input.charAt(i)
    if (!quote && word == null && ch === "#") break
    // env -S treats \_ as a separator outside quotes and a space inside double quotes.
    if (!quote && (/\s/.test(ch) || input.startsWith("\\_", i))) {
      push()
      if (ch === "\\") i++
      continue
    }
    if (ch === "\\") {
      const next = input.charAt(i + 1)
      if (quote !== "'" || next === "'" || next === "\\") {
        if (!quote && next === "c") break
        if (!ESCAPES[next] && !/^[#$"'\\]$/.test(next)) return undefined
        word = (word ?? "") + (ESCAPES[next] ?? next)
        i++
        continue
      }
    }
    if ((ch === '"' || ch === "'") && (!quote || quote === ch)) {
      quote = quote ? "" : ch
      word ??= ""
      continue
    }
    if (ch === "$" && quote !== "'") dynamic = true
    word = (word ?? "") + ch
  }
  if (quote) return undefined
  push()
  return words
}

function long(flag: string, name: string) {
  if (!flag.startsWith("--")) return undefined
  const eq = flag.indexOf("=")
  const key = eq < 0 ? flag.slice(2) : flag.slice(2, eq)
  if (!key || !name.startsWith(key)) return undefined
  return { attached: eq >= 0, value: eq >= 0 ? flag.slice(eq + 1) : undefined }
}

export function interpreter(shell: string) {
  const name = Shell.name(shell)
  if (!Shell.ps(shell)) {
    const kind =
      name === "bash" || name === "dash" || name === "ksh" || name === "sh" || name === "zsh" ? name : "unsupported"
    return { kind, name } as const
  }
  return {
    kind: "powershell",
    name,
    edition: process.platform !== "win32" ? "unix" : name === "powershell" ? "desktop" : "windows",
  } as const
}

function covered(node: Node) {
  // Some grammar recovery drops tokens without emitting an ERROR node. Only
  // whitespace may occur between the direct children of the nodes we trust.
  const text = node.text
  let pos = 0
  for (const child of node.children) {
    if (!child) return false
    if (NONSPACE.test(text.slice(pos, child.startIndex - node.startIndex))) return false
    pos = child.endIndex - node.startIndex
  }
  return !NONSPACE.test(text.slice(pos))
}

function literal(node: Node, kind: PolicyShell["kind"]): string | undefined {
  const text = node.text
  if (kind === "powershell") {
    switch (node.type) {
      case "command_name":
      case "generic_token":
      case "command_parameter":
        return BARE.test(text) || /^[\w.:/\\-]+$/.test(text) ? text : undefined
      case "decimal_integer_literal":
        return /^\d+$/.test(text) ? text : undefined
      case "expandable_string_literal":
        return /^"[^"`$]*"$/.test(text) ? text.slice(1, -1) : undefined
      case "verbatim_string_characters":
        return /^'[^']*'$/.test(text) ? text.slice(1, -1) : undefined
      case "command_name_expr":
      case "array_literal_expression":
      case "unary_expression":
      case "string_literal":
      case "integer_literal": {
        const child = node.namedChildCount === 1 && node.namedChild(0)
        if (child && child.text === text) return literal(child, kind)
      }
    }
    return undefined
  }
  if (node.type === "word" || node.type === "number") {
    if (BARE.test(text)) return text
    if (/^(?:[\w./:+%,=@-]|\\[\w./:+%,=@-])+$/.test(text)) return text.replace(/\\(.)/g, "$1")
    return undefined
  }
  if (node.type === "concatenation" && covered(node)) {
    const words = node.namedChildren.map((child) => child && literal(child, kind))
    if (words.every((word) => typeof word === "string")) return words.join("")
  }
  if (node.type === "raw_string" && /^'[^']*'$/.test(text)) return text.slice(1, -1)
  if (kind === "zsh" && node.type === "ansi_c_string" && /^\$'[^'\\]*'$/.test(text)) return text.slice(2, -1)
  if (node.type === "string" && /^"[^"\\`$]*"$/.test(text)) return text.slice(1, -1)
  return undefined
}

export function classify(
  root: Node,
  shell: string,
  input: string,
  files: ReadonlySet<string>,
  alias?: (node: Node, name: string, cmdlet: string) => void,
): { managedShell: PolicyShell; paths: Set<string>; joins: Join[] } {
  const runtime = interpreter(shell)
  const commands = new Set<string>()
  const paths = new Set<string>()
  const joins: Join[] = []
  if (runtime.kind === "unsupported") return { managedShell: { ...runtime, commands: [], uncertain: true }, paths, joins }

  const ps = runtime.kind === "powershell"
  const zsh = runtime.kind === "zsh"
  const bash = runtime.kind === "bash"
  const strict = !ps && !bash
  const structural = ps ? PS : UNIX
  let uncertain = root.hasError || NONSPACE.test(input.slice(0, root.startIndex) + input.slice(root.endIndex))
  let location = false
  let count = 0

  function redirect(node: Node) {
    uncertain = true
    if (!ps && !zsh && !node.children.some((child) => child && REDIRECTS.has(child.type))) return
    const targets = ps
      ? (node.namedChildren
          .find((child) => child?.type === "redirected_file_name")
          ?.namedChildren.filter((child) => child?.type !== "command_argument_sep") ?? [])
      : node.childrenForFieldName("destination")
    for (const target of zsh ? targets.slice(0, 1) : targets) {
      if (zsh && target?.type === "number" && node.children.some((child) => child?.type === ">&")) continue
      const file = target && literal(target, runtime.kind)
      if (file && file !== "/dev/null") paths.add(file)
    }
  }

  function record(name: string, args: Word[]) {
    let base: string | undefined
    let dirs: string[] = []
    let known = true
    const add = (text: string | undefined) => {
      if (!text) return
      if (!known) {
        paths.add(text)
        return
      }
      if (base && !ABSOLUTE.test(text)) {
        paths.add(posix.join(base, text))
        joins.push({ dirs: [...dirs], file: text })
        return
      }
      paths.add(text)
    }
    const output = (text: string | undefined) => {
      if (text && text !== "/dev/null") add(text)
    }
    const change = (text: string | undefined, dynamic?: boolean) => {
      if (dynamic || !text) {
        known = false
        base = undefined
        dirs = []
        return
      }
      if (ABSOLUTE.test(text)) {
        known = true
        base = text
        dirs = [text]
        return
      }
      if (!known) return
      base = base ? posix.join(base, text) : text
      dirs.push(text)
    }
    commands.add([name, ...args.map((arg) => arg.text)].join(" "))
    if ((zsh && name.includes("/")) || /^(?:[./]+[\\/]|[A-Za-z]:[\\/]|[\\/])/.test(name)) add(name)
    if (ps) return
    if (DYNAMIC.has(name) || INTERPRETER.test(name)) uncertain = true

    // Precommands are ordinary words in this grammar. Keep the target's denial
    // even when the modifier or its options prevent a clean decision.
    let i = 0
    let target = posix.basename(name)
    while (PRECOMMAND.has(target)) {
      uncertain = true
      while (i < args.length) {
        const arg = args.at(i)
        if (!arg || !(arg.value?.startsWith("-") ?? /^["']?-/.test(arg.text))) break
        i++
        // A dynamic option can precede a known command, but its exact flags are unknown.
        const flag = arg.value
        if (flag == null) {
          if (target === "env") {
            known = false
            base = undefined
            dirs = []
          }
          continue
        }
        if (flag === "--") break
        if (target === "time") {
          const out = long(flag, "output")
          const fmt = long(flag, "format")
          const spec = out ?? fmt
          if (spec) {
            if (spec.attached) {
              if (out) output(spec.value)
            } else {
              const operand = args.at(i)
              i++
              if (out) output(operand?.value)
            }
            continue
          }
          if (flag.startsWith("--")) continue
          for (let j = 1; j < flag.length; j++) {
            const ch = flag.charAt(j)
            if (ch !== "o" && ch !== "f") continue
            const rest = flag.slice(j + 1)
            if (rest) {
              if (ch === "o") output(rest)
              break
            }
            const operand = args.at(i)
            i++
            if (ch === "o") output(operand?.value)
            break
          }
          continue
        }
        if (target === "command" && /^-p*[vV]/.test(flag)) return
        if (target === "exec" && /^-[cl]*a$/.test(flag)) i++
        if (target === "env") {
          const dir = long(flag, "chdir")
          if (dir) {
            if (dir.attached) {
              change(dir.value, arg.dynamic)
            } else {
              const operand = args.at(i)
              i++
              change(operand?.value, operand?.dynamic)
            }
            continue
          }
        }
        if (target === "env" && ENV_OPERAND.test(flag)) {
          const operand = args.at(i)
          i++
          if (/^-[i0v]*C$/.test(flag)) change(operand?.value, operand?.dynamic)
        } else if (target === "env" && /^-[i0v]*C./s.test(flag)) {
          change(flag.replace(/^-[i0v]*C/, ""), arg.dynamic)
        }
        const match = target === "env" && ENV_SPLIT.exec(flag)
        if (match) {
          // env inserts the split words before the remaining argv and resumes option parsing.
          // Recover literal targets for denials only; never evaluate expansions or clear uncertainty.
          const input = match.at(1) ?? match.at(2) ?? args.at(i++)?.value
          if (input == null) return
          const words = split(input)
          if (!words) return
          args = [...words, ...args.slice(i)]
          i = 0
        }
      }
      if (target === "env") {
        while (i < args.length) {
          const arg = args.at(i)
          if (!arg || !/^\w+=/.test(arg.value ?? arg.text)) break
          i++
        }
      }
      const next = args.at(i)?.value
      if (!next || !NAME.test(next)) return
      if (next.includes("/")) add(next)
      commands.add(
        args
          .slice(i)
          .map((arg) => arg.text)
          .join(" "),
      )
      i++
      target = posix.basename(next)
    }

    // Wrapped file arguments still contribute to external-directory checks.
    if (!files.has(target)) return
    for (const arg of args.slice(i)) {
      const file = arg.value
      if (file && !file.startsWith("-") && !arg.text.startsWith("=")) add(file)
    }
  }

  function command(node: Node) {
    count++
    const head = node.childForFieldName(ps ? "command_name" : "name")
    // In `coproc cat file`, the grammar puts cat on the parent and file in the command head.
    const first = zsh && node.parent?.type === "coprocess_statement" && node.parent.childForFieldName("name")
    const word = ps ? head : first || head?.namedChild(0)
    const symbolic = ps && word?.type === "command_name" && (word.text === "?" || word.text === "%")
    const name = symbolic ? word.text : word && literal(word, runtime.kind)
    const elements = ps ? node.childForFieldName("command_elements") : undefined
    const args = (ps ? (elements?.namedChildren ?? []) : node.childrenForFieldName("argument")).filter(
      (arg): arg is Node => !!arg,
    )
    const operand = first && head?.namedChild(0)
    if (operand) args.unshift(operand)
    // In `git >file diff` the zsh grammar groups trailing arguments with the destination.
    if (zsh && node.parent?.type === "redirected_statement") {
      for (const redirect of node.parent.childrenForFieldName("redirect")) {
        if (!redirect) continue
        const trailing =
          redirect.type === "file_redirect"
            ? redirect.childrenForFieldName("destination").slice(1)
            : redirect.childrenForFieldName("argument")
        for (const arg of trailing) {
          if (arg) args.push(arg)
        }
      }
    }
    const ids = new Set(args.map((arg) => arg.id))
    const words: Word[] = []
    if (!covered(node) || (elements && !covered(elements))) uncertain = true
    for (const child of node.namedChildren) {
      if (!child || child.id === head?.id || child.id === elements?.id || ids.has(child.id)) continue
      visit(child)
    }
    for (const arg of args) {
      if (arg.type === "command_argument_sep" && !NONSPACE.test(arg.text)) continue
      if (arg.type === "redirection") {
        visit(arg)
        continue
      }
      const value = literal(arg, runtime.kind)
      const bare = value !== undefined && BARE.test(value)
      const option = value !== undefined ? value.startsWith("-") : /^["']?-/.test(arg.text)
      // Raw quoting can hide an option/target; zsh also expands =command to a path.
      if ((strict && !bare) || (bash && !bare && option) || (zsh && arg.text.startsWith("="))) uncertain = true
      if (value === undefined) visit(arg)
      words.push({ text: bare ? value : arg.text, value })
    }
    if (zsh && name?.startsWith("=") && NAME.test(name.slice(1))) {
      uncertain = true
      commands.add([name, ...words.map((arg) => arg.text)].join(" "))
      return record(name.slice(1), words)
    }
    if (!name || (!symbolic && !NAME.test(name))) {
      uncertain = true
      if (word) visit(word)
      return
    }
    record(name, words)
    const key = ps ? name.toLowerCase() : name
    const canonical = ps ? (spellings(key, runtime.edition)?.at(0) ?? key) : key
    if (canonical !== key) alias?.(node, key, canonical)
    if (DISPATCH.has(key) || DISPATCH.has(canonical)) uncertain = true
    if (LOCATIONS.has(key) || LOCATIONS.has(canonical)) location = true
  }

  function visit(node: Node) {
    if (node.type === "comment") return
    if (node.type === "command") return command(node)
    if (!ps && (node.type === "declaration_command" || node.type === "unset_command")) {
      const words = node.children.map((child) => child && (literal(child, runtime.kind) ?? child.text))
      commands.add(words.join(" "))
    }
    if (node.type === "file_redirect" || node.type === "redirection") redirect(node)
    if (!structural.has(node.type) || !covered(node)) uncertain = true
    // Don't discard recognizable descendants of an unsupported construct.
    // Their denials still apply alongside the uncertainty fallback.
    for (const child of node.children) {
      if (!child) {
        uncertain = true
        continue
      }
      if (child.isNamed) visit(child)
      else if (!OPERATORS.has(child.type)) uncertain = true
    }
  }

  visit(root)
  return {
    managedShell: {
      ...runtime,
      commands: [...commands],
      uncertain: uncertain || !commands.size || (location && count > 1),
    },
    paths,
    joins,
  }
}

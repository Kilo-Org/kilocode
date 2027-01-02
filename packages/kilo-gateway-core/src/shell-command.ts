// Shell command text decoding for the permission evaluator: POSIX quoting, escapes, redirections and
// wrapper prefixes (`env`, `exec`, `command`, `time`, ...), plus PowerShell invocation normalization.

export type Effective = { readonly text?: string; readonly uncertain?: boolean }

type Word = { readonly start: number; readonly end: number; readonly raw: string; readonly value: string }

function continuation(input: string, index: number) {
  if (input[index] !== "\\") return undefined
  if (input[index + 1] === "\n") return index + 2
  if (input[index + 1] === "\r" && input[index + 2] === "\n") return index + 3
  return undefined
}

const ANSI_ESCAPES: Record<string, string> = {
  a: "\x07",
  b: "\b",
  e: "\x1b",
  E: "\x1b",
  f: "\f",
  n: "\n",
  r: "\r",
  t: "\t",
  v: "\v",
  "\\": "\\",
  "'": "'",
  '"': '"',
  "?": "?",
}

function ansiEscape(input: string, index: number) {
  const char = input[index]!
  if (char in ANSI_ESCAPES) return { value: ANSI_ESCAPES[char]!, end: index + 1 }
  const octal = /^[0-7]$/.test(char)
  const digits = octal
    ? /^[0-7]{1,3}/.exec(input.slice(index, index + 3))?.[0]
    : char === "x"
      ? /^[0-9a-fA-F]{1,2}/.exec(input.slice(index + 1, index + 3))?.[0]
      : char === "u"
        ? /^[0-9a-fA-F]{1,4}/.exec(input.slice(index + 1, index + 5))?.[0]
        : char === "U"
          ? /^[0-9a-fA-F]{1,8}/.exec(input.slice(index + 1, index + 9))?.[0]
          : undefined
  if (!digits) return { value: `\\${char}`, end: index + 1 }
  const point = Number.parseInt(digits, octal ? 8 : 16)
  const valid = point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
  return { value: valid ? String.fromCodePoint(point) : "", end: index + digits.length + (octal ? 0 : 1) }
}

function ansiQuote(input: string, from: number) {
  let index = from + 1
  let value = ""
  while (index < input.length) {
    const char = input[index]!
    if (char === "'") return { value, end: index + 1 }
    if (char !== "\\") {
      value += char
      index++
      continue
    }
    const next = input[index + 1]
    if (next === undefined) return { value: `${value}\\`, end: input.length }
    const parsed = ansiEscape(input, index + 1)
    value += parsed.value
    index = parsed.end
  }
  return { value, end: input.length }
}

function quoted(input: string, from: number, quote: "'" | '"') {
  let index = from + 1
  let value = ""
  while (index < input.length) {
    const char = input[index]!
    if (char === quote) return { value, end: index + 1 }
    if (quote === '"' && char === "\\") {
      const skip = continuation(input, index)
      if (skip !== undefined) {
        index = skip
        continue
      }
      const next = input[index + 1]
      if (next !== undefined && '"\\$`\n'.includes(next)) {
        value += next
        index += 2
        continue
      }
      if (next !== undefined) {
        value += char + next
        index += 2
        continue
      }
    }
    value += char
    index++
  }
  return { value, end: input.length }
}

// Reads the next shell word for command recognition only: quotes, ANSI-C/locale quoting and escapes decode into one
// word, and line continuations disappear.
function word(input: string, from: number): Word | undefined {
  let index = from
  while (index < input.length && /\s/.test(input[index]!)) index++
  if (index >= input.length) return undefined
  const start = index
  let value = ""
  while (index < input.length && !/\s/.test(input[index]!)) {
    const char = input[index]!
    const skip = continuation(input, index)
    if (skip !== undefined) {
      index = skip
      continue
    }
    if (char === "\\" && index + 1 < input.length) {
      value += input[index + 1]
      index += 2
      continue
    }
    if (char === "$" && (input[index + 1] === "'" || input[index + 1] === '"')) {
      const parsed = input[index + 1] === "'" ? ansiQuote(input, index + 1) : quoted(input, index + 1, '"')
      value += parsed.value
      index = parsed.end
      continue
    }
    if (char === "'" || char === '"') {
      const parsed = quoted(input, index, char)
      value += parsed.value
      index = parsed.end
      continue
    }
    value += char
    index++
  }
  return { start, end: index, raw: input.slice(start, index), value }
}

const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*(?:\[[^\]]*\])?\+?=/
const PREFACE = new Set(["!", "-", "command", "builtin", "exec", "time", "env", "coproc", "noglob", "nocorrect"])
const REDIRECT_OPERATOR = /(?:&>>|&>|>>|>\||<<<|<<-|<<|<>|>&|<&|>|<)/y
const REDIRECT = /(?:\d+|\{[A-Za-z_][A-Za-z0-9_]*\})?(?:&>>|&>|>>|>\||<<<|<<-|<<|<>|>&|<&|>|<)/y

function redirectAt(input: string, index: number, boundary: boolean) {
  const pattern = boundary ? REDIRECT : REDIRECT_OPERATOR
  pattern.lastIndex = index
  const match = pattern.exec(input)
  if (!match) return 0
  const operator = match[0]
  const raw = operator.replace(/^(?:\d+|\{[^}]*\})/, "")
  if ((raw === "<" || raw === ">") && input[index + operator.length] === "(") return 0
  return operator.length
}

function shellWordEnd(input: string, from: number) {
  let index = from
  while (index < input.length && !/\s/.test(input[index]!)) {
    const char = input[index]!
    if (char === "\\" && index + 1 < input.length) {
      index += 2
      continue
    }
    if (char === "'" || char === '"') {
      index = quoted(input, index, char).end
      continue
    }
    index++
  }
  return index
}

// Removes redirections and line continuations everywhere outside single quotes, so command words match the argv Bash
// or Zsh actually runs. Process substitutions stay words.
function normalizeSingle(input: string, from: number) {
  const close = input.indexOf("'", from + 1)
  return close < 0 ? input.length : close + 1
}

function normalizeAnsi(input: string, from: number) {
  let index = from + 1
  while (index < input.length) {
    if (input[index] === "\\" && index + 1 < input.length) {
      index += 2
      continue
    }
    if (input[index] === "'") return index + 1
    index++
  }
  return input.length
}

function normalizeDouble(input: string, from: number) {
  let output = '"'
  let index = from + 1
  while (index < input.length) {
    const char = input[index]!
    const skip = continuation(input, index)
    if (skip !== undefined) {
      index = skip
      continue
    }
    if (char === "\\" && index + 1 < input.length) {
      output += char + input[index + 1]
      index += 2
      continue
    }
    output += char
    index++
    if (char === '"') return { output, end: index }
  }
  return { output, end: input.length }
}

function normalize(input: string) {
  let output = ""
  let index = 0
  let boundary = true
  while (index < input.length) {
    const char = input[index]!
    if (char === "$" && (input[index + 1] === "'" || input[index + 1] === '"')) {
      if (input[index + 1] === "'") {
        const end = normalizeAnsi(input, index + 1)
        output += "$" + input.slice(index + 1, end)
        index = end
      } else {
        const parsed = normalizeDouble(input, index + 1)
        output += "$" + parsed.output
        index = parsed.end
      }
      boundary = false
      continue
    }
    if (char === "'") {
      const end = normalizeSingle(input, index)
      output += input.slice(index, end)
      index = end
      boundary = false
      continue
    }
    if (char === '"') {
      const parsed = normalizeDouble(input, index)
      output += parsed.output
      index = parsed.end
      boundary = false
      continue
    }
    if (char === "\\") {
      const skip = continuation(input, index)
      if (skip !== undefined) {
        index = skip
        continue
      }
      output += char + (input[index + 1] ?? "")
      index += index + 1 < input.length ? 2 : 1
      boundary = false
      continue
    }
    if (/\s/.test(char)) {
      output += char
      index++
      boundary = true
      continue
    }
    const operator = redirectAt(input, index, boundary)
    if (operator > 0) {
      output += " "
      index += operator
      while (index < input.length && /\s/.test(input[index]!)) index++
      index = shellWordEnd(input, index)
      boundary = true
      continue
    }
    output += char
    index++
    boundary = false
  }
  return output
}

type Step = "next" | "operand" | "lookup" | false
type Parsed = { readonly end: number; readonly lookup?: boolean }

// Reads option words after a precommand wrapper. `next` keeps reading options, `operand` also consumes the
// following word, `lookup` stops without evaluating the command, and `false` means the wrapper is not understood.
function options(input: string, from: number, handle: (option: Word) => Step): Parsed | undefined {
  let index = from
  while (true) {
    const option = word(input, index)
    if (!option || !option.value.startsWith("-") || option.value === "-") return { end: index }
    index = option.end
    if (option.value === "--") return { end: index }
    const step = handle(option)
    if (step === "lookup") return { end: index, lookup: true }
    if (step === false) return undefined
    if (step !== "operand") continue
    const operand = word(input, index)
    if (!operand) return undefined
    index = operand.end
  }
}

function execOption(option: string): Step {
  for (let cursor = 1; cursor < option.length; cursor++) {
    const flag = option[cursor]!
    if (flag === "c" || flag === "l") continue
    if (flag === "a") return cursor === option.length - 1 ? "operand" : "next"
    return false
  }
  return "next"
}

const OPTIONS: Readonly<Record<string, (input: string, from: number) => Parsed | undefined>> = {
  command: (input, from) =>
    options(input, from, (option) => {
      if (!/^-[pvV]+$/.test(option.value)) return false
      return /[vV]/.test(option.value) ? "lookup" : "next"
    }),
  exec: (input, from) => options(input, from, (option) => execOption(option.value)),
  time: (input, from) => options(input, from, (option) => (/^-p+$/.test(option.value) ? "next" : false)),
}

type EnvOptions = { readonly index: number; readonly split?: string }

function nextValue(input: string, index: number) {
  const next = word(input, index)
  return next ? { value: next.value, end: next.end } : undefined
}

function envLong(input: string, option: string, index: number): EnvOptions | undefined {
  if (
    option === "--ignore-environment" ||
    option === "--null" ||
    option === "--debug" ||
    option === "--list-signal-handling" ||
    /^--(?:default-signal|block-signal|ignore-signal)(?:=.*)?$/.test(option) ||
    /^--(?:chdir|unset)=/.test(option) ||
    /^--argv0=/.test(option)
  )
    return { index }
  if (option === "--chdir" || option === "--unset" || option === "--argv0") {
    const next = nextValue(input, index)
    return next ? { index: next.end } : undefined
  }
  if (option === "--split-string") {
    const next = nextValue(input, index)
    return next ? { index: next.end, split: next.value } : undefined
  }
  if (option.startsWith("--split-string=")) return { index, split: option.slice("--split-string=".length) }
  return undefined
}

function envShort(input: string, option: string, index: number): EnvOptions | undefined {
  let cursor = 1
  while (cursor < option.length) {
    const flag = option[cursor]!
    if (flag === "i" || flag === "0" || flag === "v") {
      cursor++
      continue
    }
    if (flag === "S") {
      if (cursor < option.length - 1) return { index, split: option.slice(cursor + 1) }
      const next = nextValue(input, index)
      return next ? { index: next.end, split: next.value } : undefined
    }
    if (flag === "C" || flag === "u" || flag === "P" || flag === "a") {
      if (cursor < option.length - 1) return { index }
      const next = nextValue(input, index)
      return next ? { index: next.end } : undefined
    }
    return undefined
  }
  return { index }
}

function envOption(input: string, option: Word, index: number): EnvOptions | undefined {
  if (option.value.startsWith("--")) return envLong(input, option.value, index)
  return envShort(input, option.value, index)
}

function envAssignments(input: string, from: number) {
  let index = from
  while (true) {
    const next = word(input, index)
    if (!next || !ASSIGNMENT.test(next.value)) return index
    index = next.end
  }
}

function envPrefix(input: string, from: number): EnvOptions | undefined {
  let index = from
  while (true) {
    const option = word(input, index)
    if (!option || !option.value.startsWith("-") || option.value === "-") return { index }
    index = option.end
    if (option.value === "--") return { index }
    const parsed = envOption(input, option, index)
    if (parsed === undefined) return undefined
    if (parsed.split !== undefined) return { index: parsed.index, split: parsed.split }
    index = parsed.index
  }
}

const ENV_ESCAPES: Record<string, string> = {
  _: " ",
  n: "\n",
  t: "\t",
  r: "\r",
  f: "\f",
  v: "\v",
  "\\": "\\",
  '"': '"',
  "'": "'",
  "$": "$",
}

function envEscape(input: string, index: number) {
  const char = input[index]!
  if (char === "c") return { value: "", end: input.length, stop: true }
  if (char in ENV_ESCAPES) return { value: ENV_ESCAPES[char]!, end: index + 1, stop: false }
  return { value: char, end: index + 1, stop: false }
}

// Splits an `env -S` string with env's own rules: single quotes are literal, double quotes decode escapes, `\_`
// separates words, and unquoted `#` starts a comment.
function envWord(input: string, from: number) {
  let index = from
  let value = ""
  let started = false
  let quote: "'" | '"' | undefined
  let stop = false
  while (index < input.length) {
    const char = input[index]!
    if (quote === undefined && /\s/.test(char)) break
    if (quote === undefined && char === "\\" && input[index + 1] === "_") {
      return { value, end: index + 2, started, stop: false }
    }
    if (quote === "'") {
      if (char === "'") quote = undefined
      else {
        value += char
        started = true
      }
      index++
      continue
    }
    if (char === "'" || char === '"') {
      if (quote === undefined) {
        quote = char
        started = true
      } else if (char === quote) quote = undefined
      else {
        value += char
        started = true
      }
      index++
      continue
    }
    if (char === "\\" && index + 1 < input.length) {
      const escaped = envEscape(input, index + 1)
      index = escaped.end
      if (escaped.stop) {
        stop = true
        break
      }
      value += escaped.value
      started = true
      continue
    }
    value += char
    started = true
    index++
  }
  return { value, end: index, started, stop }
}

function envWords(input: string) {
  const words: string[] = []
  let index = 0
  while (index < input.length) {
    const char = input[index]!
    if (/\s/.test(char)) {
      index++
      continue
    }
    if (char === "#") {
      const newline = input.indexOf("\n", index + 1)
      index = newline < 0 ? input.length : newline + 1
      continue
    }
    const parsed = envWord(input, index)
    if (parsed.started) words.push(parsed.value)
    index = Math.max(parsed.end, index + 1)
    if (parsed.stop) break
  }
  return words
}

function quoteToken(value: string) {
  if (value.length > 0 && !/[\s'"\\$`]/.test(value)) return value
  return `'${value.replaceAll("'", `'\\''`)}'`
}

function envSplit(input: string) {
  return envWords(input).map(quoteToken).join(" ")
}

function decodeWords(input: string, from: number): string | undefined {
  const values: string[] = []
  let index = from
  while (true) {
    const next = word(input, index)
    if (!next) break
    values.push(next.value)
    index = next.end
  }
  return values.length > 0 ? values.join(" ") : undefined
}

/**
 * The decoded command text after leading assignments and precommand wrappers, or undefined when the command cannot be
 * determined safely. A `command -v`/`-V` lookup names a command without executing it, so it keeps its wrapper; an
 * unrecognized wrapper reports uncertainty so the caller never takes an allow fallback.
 */
export function effective(input: string, depth = 0): Effective | undefined {
  if (depth > 8) return { uncertain: true }
  const source = depth === 0 ? normalize(input) : input
  let index = 0
  while (true) {
    const next = word(source, index)
    if (!next) return undefined
    if (ASSIGNMENT.test(next.raw)) {
      index = next.end
      continue
    }
    if (!PREFACE.has(next.value)) {
      const text = decodeWords(source, next.start)
      return text === undefined ? undefined : { text }
    }
    index = next.end
    if (next.value === "env") {
      const env = envPrefix(source, index)
      if (!env) return { uncertain: true }
      if (env.split !== undefined) {
        return effective(`env ${envSplit(env.split)} ${source.slice(env.index)}`, depth + 1)
      }
      index = envAssignments(source, env.index)
      continue
    }
    const handler = OPTIONS[next.value]
    if (!handler) continue
    const parsed = handler(source, index)
    if (parsed === undefined) return { uncertain: true }
    if (parsed.lookup) return undefined
    index = parsed.end
  }
}


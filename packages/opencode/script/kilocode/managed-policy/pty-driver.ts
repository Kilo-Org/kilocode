#!/usr/bin/env bun
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { createHash } from "node:crypto"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import z from "zod"
import { MANAGED_POLICY_EXIT_CODES } from "@kilocode/kilo-e2e/managed-policy/report"
import {
  classifyEvidence,
  declaredDeviations,
  developmentEndpoints,
  findProhibitedEnv,
  LifecycleContractError,
  parseConnection,
  type IsolatedConnection,
  type LifecycleEvidence,
} from "@kilocode/kilo-e2e/managed-policy/lifecycle"
import { completeLocalUtsDeviceSignIn } from "@kilocode/kilo-e2e/managed-policy/uts-device"
import { VtScreen } from "../../../src/kilocode/cli/cmd/tui/vt/vt-screen"
import {
  hostTarget,
  normalizeDigest,
  parseTarget,
  PrebuiltError,
  validateBinary,
  validateDistribution,
  type BinaryTarget,
} from "./prebuilt"

const DEFAULT_COLS = 100
const DEFAULT_ROWS = 40
const DEFAULT_TIMEOUT = 120_000
const STEP_TIMEOUT = 15_000
const MAX_TIMEOUT = 600_000
const KILL_GRACE_MS = 250
const OUTPUT_LIMIT = 20_000
const DIGEST = /^[0-9a-f]{64}$/
export const MAX_RECORDED_FRAMES = 200
export const MAX_RECORDED_FRAME_BYTES = 4 * 1024 * 1024

export class SessionFlowError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SessionFlowError"
  }
}

export class SessionError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "SessionError"
  }
}

export class SessionInterrupted extends Error {
  constructor(readonly signal: string) {
    super(`Session interrupted by ${signal}`)
    this.name = "SessionInterrupted"
  }
}

export class UsageError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "UsageError"
  }
}

const WaitSchema = z.union([
  z.enum(["nonempty", "changed"]),
  z.object({ contains: z.string().min(1).max(500) }),
  z.object({ matches: z.string().min(1).max(500) }),
  z.object({ absent: z.string().min(1).max(500) }),
])
const StepSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("wait"),
    until: WaitSchema,
    timeoutMs: z.number().int().positive().max(MAX_TIMEOUT).optional(),
  }),
  z.object({ kind: z.literal("type"), text: z.string().min(1).max(10_000) }),
  z.object({
    kind: z.literal("resize"),
    cols: z.number().int().min(1).max(500),
    rows: z.number().int().min(1).max(200),
  }),
  z.object({ kind: z.literal("signal"), signal: z.enum(["SIGINT", "SIGTERM"]) }),
  z.object({ kind: z.literal("exit"), timeoutMs: z.number().int().positive().max(MAX_TIMEOUT).optional() }),
  z.object({ kind: z.literal("mark"), name: z.string().regex(/^[a-z][a-z0-9-]{1,39}$/) }),
  z.object({ kind: z.literal("uts-device-sign-in") }),
])
export type FlowStep = z.infer<typeof StepSchema>

const FlowSchema = z.object({
  id: z.string().regex(/^[a-z][a-z0-9._-]{1,63}$/),
  description: z.string().max(200).optional(),
  steps: z.array(StepSchema).min(1).max(200),
})
export type SessionFlow = z.infer<typeof FlowSchema>

const TargetSchema = z.object({
  os: z.enum(["darwin", "linux", "win32"]),
  arch: z.enum(["arm64", "x64"]),
})

const CursorSchema = z.object({ x: z.number().int().nonnegative(), y: z.number().int().nonnegative() })

const FrameSchema = z.object({
  kind: z.literal("frame"),
  seq: z.number().int().positive(),
  offsetMs: z.number().nonnegative(),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  cursor: CursorSchema,
  text: z.string(),
  digest: z.string().regex(DIGEST),
})

const ResizeSchema = z.object({
  kind: z.literal("resize"),
  seq: z.number().int().positive(),
  offsetMs: z.number().nonnegative(),
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
})

const TimingSchema = z.object({
  kind: z.literal("timing"),
  seq: z.number().int().positive(),
  offsetMs: z.number().nonnegative(),
  name: z.string().min(1),
  durationMs: z.number().nonnegative().optional(),
  detail: z.string().max(200).optional(),
})

const EventSchema = z.discriminatedUnion("kind", [FrameSchema, ResizeSchema, TimingSchema])
export type SessionEvent = z.infer<typeof EventSchema>

const RowSchema = z
  .string()
  .refine((row) => !/[\r\n]/.test(row), "Screen cell rows must not contain line breaks")

const ScreenSchema = z.object({
  cols: z.number().int().positive(),
  rows: z.number().int().positive(),
  cursor: CursorSchema,
  text: z.string(),
  cells: z.array(RowSchema),
  digest: z.string().regex(DIGEST),
})
export type SessionScreen = z.infer<typeof ScreenSchema>

const ExitSchema = z.object({
  code: z.number().int().nullable(),
  signal: z.string().nullable(),
})
export type SessionExit = z.infer<typeof ExitSchema>

const RecordingSchema = z.object({
  schemaVersion: z.literal(1),
  flow: z.string().min(1),
  binary: z.object({ sha256: z.string().regex(DIGEST), target: TargetSchema }),
  initial: z.object({ cols: z.number().int().positive(), rows: z.number().int().positive() }),
  events: z.array(EventSchema),
  final: ScreenSchema,
  exit: ExitSchema,
  cleanup: z.object({ profileRemoved: z.boolean() }),
})
export type SessionRecording = z.infer<typeof RecordingSchema>

export type SessionResult = {
  profile: string
  cleaned: boolean
  recording: SessionRecording
  lifecycle?: LifecycleEvidence
}

export type LifecycleOptions = {
  connection: IsolatedConnection
  email: string
  getCode: (email: string, signal: AbortSignal) => Promise<string>
}

export type ReplayResult = {
  matched: boolean
  flow: string
  profile: string
  binary: { sha256: string; target: BinaryTarget }
  expected: SessionScreen
  actual: SessionScreen
  events: SessionEvent[]
}

export type SessionOptions = {
  binary: string
  args?: string[]
  target?: BinaryTarget
  expectedSha256?: string
  distribution?: boolean
  flow: string | SessionFlow
  cols?: number
  rows?: number
  cwd?: string
  env?: Record<string, string>
  secrets?: string[]
  timeoutMs?: number
  keepProfile?: boolean
  signal?: AbortSignal
  stream?: (event: SessionEvent) => void
  lifecycle?: LifecycleOptions
}

const flows = new Map<string, SessionFlow>()

type TerminalChunk = string | Uint8Array

type TerminalHandle = {
  write(data: string | Uint8Array): void
  resize(cols: number, rows: number): void
  close(): void
}

type TerminalOptions = {
  cols: number
  rows: number
  data: (terminal: TerminalHandle, chunk: TerminalChunk) => void
}

type TerminalConstructor = new (options: TerminalOptions) => TerminalHandle

type TerminalSubprocess = {
  pid: number
  exited: Promise<number>
  signalCode: string | null
  kill(signal?: NodeJS.Signals | number): void
}

type TerminalSpawn = (
  command: string[],
  options: { cwd: string; env: Record<string, string>; terminal: TerminalHandle },
) => TerminalSubprocess

type PtyProc = {
  pid: number
  onData(listener: (data: string) => void): { dispose(): void }
  onExit(listener: (event: { exitCode: number; signal?: number | string }) => void): { dispose(): void }
  write(data: string): void
  resize(cols: number, rows: number): void
  kill(signal?: string): void
}

function isEsrch(error: unknown) {
  return !!error && typeof error === "object" && "code" in error && error.code === "ESRCH"
}

function spawnTerminal(
  binary: string,
  args: string[],
  input: { cwd: string; env: Record<string, string>; cols: number; rows: number },
): { proc: PtyProc; close: () => void } {
  const Terminal = (Bun as unknown as { Terminal: TerminalConstructor }).Terminal
  const spawn = Bun.spawn as unknown as TerminalSpawn
  const decoder = new TextDecoder()
  const listeners = new Set<(data: string) => void>()
  const exitListeners = new Set<(event: { exitCode: number; signal?: number | string }) => void>()
  const pending: string[] = []
  const state = { exit: undefined as { exitCode: number; signal?: number | string } | undefined }
  const term = new Terminal({
    cols: input.cols,
    rows: input.rows,
    data(_terminal, chunk) {
      const text = typeof chunk === "string" ? chunk : decoder.decode(chunk, { stream: true })
      if (!text) return
      if (listeners.size === 0) {
        pending.push(text)
        return
      }
      for (const listener of listeners) listener(text)
    },
  })
  let child: TerminalSubprocess
  try {
    child = spawn([binary, ...args], { cwd: input.cwd, env: input.env, terminal: term })
  } catch (error) {
    term.close()
    throw error
  }
  const settle = (code: number) => {
    if (state.exit) return
    state.exit = { exitCode: code, signal: child.signalCode ?? undefined }
    for (const listener of exitListeners) listener(state.exit)
    exitListeners.clear()
  }
  void child.exited.then(
    (code) => settle(code),
    () => settle(1),
  )
  const proc: PtyProc = {
    pid: child.pid,
    onData(listener) {
      listeners.add(listener)
      if (pending.length) {
        const flushed = pending.splice(0)
        for (const chunk of flushed) listener(chunk)
      }
      return { dispose: () => listeners.delete(listener) }
    },
    onExit(listener) {
      if (state.exit) {
        listener(state.exit)
        return { dispose() {} }
      }
      exitListeners.add(listener)
      return { dispose: () => exitListeners.delete(listener) }
    },
    write(data) {
      term.write(data)
    },
    resize(cols, rows) {
      term.resize(cols, rows)
    },
    kill(signal) {
      if (state.exit) return
      try {
        if (signal == null) child.kill()
        else process.kill(child.pid, signal as NodeJS.Signals)
      } catch (error) {
        if (!isEsrch(error)) throw error
      }
    },
  }
  return { proc, close: () => term.close() }
}

export function validateFlow(input: unknown): SessionFlow {
  const parsed = FlowSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.length ? issue.path.join(".") : "$"
    throw new SessionFlowError(`Invalid session flow: ${path}: ${issue?.message ?? "schema mismatch"}`)
  }
  return parsed.data
}

export function registerFlow(input: unknown): SessionFlow {
  const flow = validateFlow(input)
  if (flows.has(flow.id)) throw new SessionFlowError(`Session flow already registered: ${flow.id}`)
  flows.set(flow.id, flow)
  return flow
}

export function resolveFlow(id: string): SessionFlow {
  const flow = flows.get(id)
  if (flow) return flow
  const registered = [...flows.keys()].sort().join(", ")
  throw new SessionFlowError(`Unknown session flow: ${id}. Registered: ${registered}`)
}

export function flowIds(): string[] {
  return [...flows.keys()].sort()
}

function lookupFlow(input: string | SessionFlow): SessionFlow {
  if (typeof input === "string") return resolveFlow(input)
  const parsed = validateFlow(input)
  const registered = resolveFlow(parsed.id)
  if (JSON.stringify(registered) !== JSON.stringify(parsed)) {
    throw new SessionFlowError(`Session flow ${parsed.id} does not match its registered definition`)
  }
  return registered
}

registerFlow({
  id: "tui.input",
  description: "Exercise keystrokes, terminal resize and SIGINT interruption",
  steps: [
    { kind: "wait", until: "nonempty", timeoutMs: STEP_TIMEOUT },
    { kind: "type", text: "alpha" },
    { kind: "wait", until: { contains: "alpha" }, timeoutMs: STEP_TIMEOUT },
    { kind: "resize", cols: 88, rows: 28 },
    { kind: "type", text: "beta" },
    { kind: "wait", until: { contains: "alphabeta" }, timeoutMs: STEP_TIMEOUT },
    { kind: "signal", signal: "SIGINT" },
    { kind: "exit", timeoutMs: STEP_TIMEOUT },
  ],
})

const HOME_READY = "Ask anything|ctrl\\+p|tab agents"

registerFlow({
  id: "tui.lifecycle",
  description:
    "Production-equivalent TUI lifecycle: daemon attach, local UTS device sign-in, deterministic gateway model, prompt turn, resize, cancellation and exit",
  steps: [
    { kind: "wait", until: { matches: HOME_READY }, timeoutMs: 60_000 },
    { kind: "mark", name: "daemon-attached" },
    { kind: "type", text: "/connect" },
    { kind: "wait", until: { contains: "/connect" }, timeoutMs: STEP_TIMEOUT },
    { kind: "type", text: "\r" },
    { kind: "wait", until: { contains: "Connect a provider" }, timeoutMs: 20_000 },
    { kind: "type", text: "\r" },
    { kind: "wait", until: { matches: "enter code:\\s*[A-Z0-9]{4}-[A-Z0-9]{4}" }, timeoutMs: 30_000 },
    { kind: "uts-device-sign-in" },
    { kind: "wait", until: { matches: "signed in to " }, timeoutMs: 60_000 },
    { kind: "mark", name: "signed-in" },
    { kind: "wait", until: { matches: HOME_READY }, timeoutMs: 30_000 },
    { kind: "mark", name: "onboarded" },
    { kind: "type", text: "/models" },
    { kind: "wait", until: { contains: "/models" }, timeoutMs: STEP_TIMEOUT },
    { kind: "type", text: "\r" },
    { kind: "wait", until: { contains: "Select model" }, timeoutMs: 15_000 },
    { kind: "type", text: "deterministic" },
    { kind: "wait", until: { matches: "deterministic" }, timeoutMs: 15_000 },
    { kind: "type", text: "\r" },
    { kind: "wait", until: { matches: HOME_READY }, timeoutMs: 15_000 },
    { kind: "mark", name: "model-configured" },
    { kind: "type", text: "pf3 lifecycle probe" },
    { kind: "wait", until: { contains: "pf3 lifecycle probe" }, timeoutMs: STEP_TIMEOUT },
    { kind: "type", text: "\r" },
    {
      kind: "wait",
      until: { matches: "pf3 lifecycle probe[\\s\\S]*pf3 lifecycle probe" },
      timeoutMs: 60_000,
    },
    { kind: "mark", name: "turn-completed" },
    { kind: "resize", cols: 88, rows: 28 },
    { kind: "mark", name: "resized" },
    { kind: "type", text: "__fake__:slow:20:500" },
    { kind: "wait", until: { contains: "__fake__:slow:20:500" }, timeoutMs: STEP_TIMEOUT },
    { kind: "type", text: "\r" },
    { kind: "wait", until: { matches: "esc\\s*interrupt" }, timeoutMs: STEP_TIMEOUT },
    { kind: "type", text: "\u001b" },
    { kind: "wait", until: { contains: "again to interrupt" }, timeoutMs: 5_000 },
    { kind: "type", text: "\u001b" },
    { kind: "wait", until: { absent: "again to interrupt" }, timeoutMs: STEP_TIMEOUT },
    { kind: "wait", until: { matches: "interrupted|ctrl\\+p|Ask anything" }, timeoutMs: STEP_TIMEOUT },
    { kind: "mark", name: "cancelled" },
    { kind: "signal", signal: "SIGINT" },
    { kind: "exit", timeoutMs: STEP_TIMEOUT },
  ],
})

const SECRET_PATTERNS = [
  /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  /\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
  /\b(?:sk|pk|rk)-(?:live-|test-)?[A-Za-z0-9_-]{8,}\b/g,
  /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{20,}\b/g,
  /\bgithub_pat_[A-Za-z0-9_]{20,}\b/g,
  /\bAKIA[0-9A-Z]{16}\b/g,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  /\beyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g,
]

function preserveNewlines(match: string) {
  return `[redacted]${"\n".repeat((match.match(/\n/g) ?? []).length)}`
}

export function retainedProfile(error: unknown) {
  if (!error || typeof error !== "object") return undefined
  const value = Reflect.get(error, "profile")
  return typeof value === "string" ? value : undefined
}

function redactSegments(input: string, secrets: readonly string[]) {
  let text = input
  for (const secret of secrets) {
    if (secret.length >= 4) text = text.split(secret).join(preserveNewlines(secret))
  }
  for (const pattern of SECRET_PATTERNS) text = text.replace(pattern, preserveNewlines)
  return text
}

function sanitizeBlock(input: string, secrets: readonly string[]) {
  const text = stripVTControlCharacters(input).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g, "")
  const segments = text.split("[redacted]")
  if (segments.length === 1) return redactSegments(text, secrets)
  return segments.map((segment) => redactSegments(segment, secrets)).join("[redacted]")
}

export function sanitizeText(input: string, secrets: readonly string[] = []): string {
  return sanitizeBlock(input, secrets)
}

function sanitizeCells(rows: readonly string[], secrets: readonly string[]): string[] {
  return sanitizeBlock(
    rows
      .map((row) => row.replace(/\s+$/u, ""))
      .join("\n"),
    secrets,
  )
    .split("\n")
    .map((row) => row.replace(/\s+$/u, ""))
}

function hashText(text: string) {
  return new Bun.CryptoHasher("sha256").update(text).digest("hex")
}

function redactScreen(screen: SessionScreen, secrets: readonly string[]): SessionScreen {
  const text = sanitizeText(screen.text, secrets)
  const cells = sanitizeCells(screen.cells, secrets)
  return { ...screen, text, cells, digest: hashText(text) }
}

function snapshot(screen: VtScreen, secrets: readonly string[]): SessionScreen {
  const text = sanitizeText(screen.text(), secrets)
  const cells = sanitizeCells(
    screen.cells().map((row) => row.map((cell) => cell.char).join("")),
    secrets,
  )
  return { cols: screen.cols, rows: screen.rows, cursor: screen.cursor(), text, cells, digest: hashText(text) }
}

export type ProfilePaths = {
  root: string
  project: string
  config: string
  data: string
  state: string
  cache: string
  tmp: string
}

const ENV_ALLOW = ["PATH", "SystemRoot", "SYSTEMROOT", "ComSpec", "LANG", "LC_ALL", "LC_CTYPE", "LANGUAGE"] as const
const ENV_PROTECTED = new Set([
  "HOME",
  "USERPROFILE",
  "APPDATA",
  "LOCALAPPDATA",
  "XDG_CONFIG_HOME",
  "XDG_DATA_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "KILO_NO_DAEMON",
  "TMPDIR",
  "TMP",
  "TEMP",
  "TERM",
])

export function isolatedEnv(profile: ProfilePaths, extra: Record<string, string> = {}): Record<string, string> {
  const env: Record<string, string> = {}
  for (const key of ENV_ALLOW) {
    const value = process.env[key]
    if (value != null) env[key] = value
  }
  Object.assign(env, {
    TERM: "xterm-256color",
    KILO_TERMINAL: "1",
    KILO_DISABLE_AUTOUPDATE: "1",
    KILO_DISABLE_MODELS_FETCH: "1",
    KILO_DISABLE_PROJECT_CONFIG: "1",
    KILO_DISABLE_DEFAULT_PLUGINS: "1",
    KILO_PURE: "1",
    KILO_AUTH_CONTENT: "{}",
    HOME: profile.root,
    USERPROFILE: profile.root,
    APPDATA: join(profile.root, "AppData", "Roaming"),
    LOCALAPPDATA: join(profile.root, "AppData", "Local"),
    XDG_CONFIG_HOME: profile.config,
    XDG_DATA_HOME: profile.data,
    XDG_STATE_HOME: profile.state,
    XDG_CACHE_HOME: profile.cache,
    TMPDIR: profile.tmp,
    TMP: profile.tmp,
    TEMP: profile.tmp,
  })
  for (const [key, value] of Object.entries(extra)) {
    if (ENV_PROTECTED.has(key.toUpperCase())) throw new SessionError(`Cannot override isolated environment key: ${key}`)
    env[key] = value
  }
  return env
}

export function productionProfileEnv(profile: ProfilePaths, endpoints: Record<string, string>): Record<string, string> {
  const prohibited = findProhibitedEnv(endpoints)
  if (prohibited.length > 0) {
    throw new SessionError(`Lifecycle environment contains prohibited keys: ${prohibited.join(", ")}`)
  }
  const env: Record<string, string> = {}
  for (const key of ENV_ALLOW) {
    const value = process.env[key]
    if (value != null) env[key] = value
  }
  Object.assign(env, {
    TERM: "xterm-256color",
    KILO_DISABLE_AUTOUPDATE: "1",
    KILO_TELEMETRY_LEVEL: "off",
    HOME: profile.root,
    USERPROFILE: profile.root,
    APPDATA: join(profile.root, "AppData", "Roaming"),
    LOCALAPPDATA: join(profile.root, "AppData", "Local"),
    XDG_CONFIG_HOME: profile.config,
    XDG_DATA_HOME: profile.data,
    XDG_STATE_HOME: profile.state,
    XDG_CACHE_HOME: profile.cache,
    TMPDIR: profile.tmp,
    TMP: profile.tmp,
    TEMP: profile.tmp,
    ...endpoints,
  })
  const bad = findProhibitedEnv(env)
  if (bad.length > 0) throw new SessionError(`Lifecycle environment contains prohibited keys: ${bad.join(", ")}`)
  return env
}

type LifecycleDaemonEvidence = LifecycleEvidence["daemon"]

function emptyDaemonEvidence(): LifecycleDaemonEvidence {
  return {
    started: false,
    reused: false,
    healthy: false,
    url: "",
    pid: 0,
    sessionsBefore: 0,
    sessionsAfter: 0,
    attached: false,
    stopped: false,
    runningAfterStop: false,
  }
}

type BinaryResult = { code: number; stdout: string; stderr: string }

type CommandInput = {
  env: Record<string, string | undefined>
  cwd: string
  timeoutMs: number
  signal?: AbortSignal
  tree?: boolean
}

function capture(stream: ReadableStream<Uint8Array>) {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ""
  const pending = (async () => {
    for (;;) {
      const { done, value } = await reader.read()
      if (done) return text + decoder.decode()
      text += decoder.decode(value, { stream: true })
    }
  })()
  return { text: pending, close: () => reader.cancel().then(() => undefined) }
}

function alive(pid: number): boolean {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    if (isEsrch(error)) return false
    throw error
  }
}

function groupAlive(pid: number): boolean {
  try {
    process.kill(-pid, 0)
    return true
  } catch (error) {
    if (isEsrch(error)) return false
    throw error
  }
}

async function signalProcess(
  proc: { pid: number; kill(signal?: NodeJS.Signals | number): void },
  value: "SIGTERM" | "SIGKILL",
  tree: boolean,
): Promise<void> {
  if (tree && process.platform === "win32") {
    const killer = Bun.spawn(["taskkill", "/pid", String(proc.pid), "/T", ...(value === "SIGKILL" ? ["/F"] : [])], {
      stdin: "ignore",
      stdout: "ignore",
      stderr: "ignore",
      windowsHide: true,
    })
    const code = await killer.exited
    if (code !== 0 && alive(proc.pid)) {
      throw new SessionError(`taskkill failed for process tree ${proc.pid} (${code})`)
    }
    return
  }
  if (tree) {
    try {
      process.kill(-proc.pid, value)
      return
    } catch (error) {
      if (!isEsrch(error)) throw error
    }
  }
  try {
    proc.kill(value)
  } catch (error) {
    if (!isEsrch(error)) throw error
  }
}

async function settle(finished: () => boolean, ms: number): Promise<void> {
  const deadline = Date.now() + ms
  while (!finished() && Date.now() < deadline) await Bun.sleep(10)
}

async function terminateProcess(
  proc: { pid: number; kill(signal?: NodeJS.Signals | number): void; exited: Promise<number> },
  tree: boolean,
): Promise<void> {
  const state = { exited: false }
  void proc.exited.then(
    () => {
      state.exited = true
    },
    () => {
      state.exited = true
    },
  )
  const group = tree && process.platform !== "win32"
  const finished = () => (group ? !groupAlive(proc.pid) : state.exited)
  if (finished()) return
  if (tree && process.platform === "win32") {
    await signalProcess(proc, "SIGKILL", true)
    await settle(finished, KILL_GRACE_MS)
    return
  }
  await signalProcess(proc, "SIGTERM", tree)
  await settle(finished, KILL_GRACE_MS)
  if (finished()) return
  await signalProcess(proc, "SIGKILL", tree)
  await settle(finished, KILL_GRACE_MS)
}

async function runCommand(command: string[], input: CommandInput): Promise<BinaryResult> {
  if (input.signal?.aborted) {
    const reason = input.signal.reason
    throw reason instanceof Error ? reason : new SessionError("Command was aborted")
  }
  const proc = Bun.spawn(command, {
    cwd: input.cwd,
    env: input.env,
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
    ...(input.tree === true && process.platform !== "win32" ? { detached: true } : {}),
  })
  const out = capture(proc.stdout)
  const err = capture(proc.stderr)
  const expired = Promise.withResolvers<never>()
  const state = { cleanup: undefined as Promise<void> | undefined, error: undefined as Error | undefined }
  const stop = (error: Error): void => {
    if (state.cleanup) return
    state.cleanup = (async () => {
      const problems: string[] = []
      try {
        await terminateProcess(proc, input.tree === true)
      } catch (cause) {
        problems.push(`termination failed: ${cause instanceof Error ? cause.message : String(cause)}`)
      }
      const closed = await Promise.allSettled([out.close(), err.close()])
      for (const result of closed) {
        if (result.status === "rejected") {
          const seen = result.reason instanceof Error ? result.reason.message : String(result.reason)
          problems.push(`closing output failed: ${seen}`)
        }
      }
      await Promise.allSettled([out.text, err.text])
      const final = problems.length > 0 ? new SessionError(`${error.message}; ${problems.join("; ")}`) : error
      state.error = final
      expired.reject(final)
    })()
  }
  const timer = setTimeout(() => {
    stop(new SessionError(`Command timed out after ${input.timeoutMs}ms: ${command.join(" ")}`))
  }, input.timeoutMs)
  const abort = () => {
    const reason = input.signal?.reason
    stop(reason instanceof Error ? reason : new SessionError("Command was aborted"))
  }
  if (input.signal) {
    if (input.signal.aborted) abort()
    else input.signal.addEventListener("abort", abort, { once: true })
  }
  const work = Promise.all([proc.exited, out.text, err.text]).then(async ([code, stdout, stderr]) => {
    if (state.cleanup) {
      await state.cleanup
      throw state.error ?? new SessionError("Command was stopped")
    }
    return { code, stdout, stderr }
  })
  try {
    return await Promise.race([work, expired.promise])
  } finally {
    clearTimeout(timer)
    input.signal?.removeEventListener("abort", abort)
  }
}

export async function runBinary(
  binary: string,
  args: string[],
  input: { env: Record<string, string>; cwd: string; timeoutMs?: number },
): Promise<BinaryResult> {
  return runCommand([binary, ...args], {
    cwd: input.cwd,
    env: input.env,
    timeoutMs: input.timeoutMs ?? 30_000,
  })
}

async function lifecycleDaemonState(profile: ProfilePaths): Promise<{ url: string; token: string }> {
  const file = join(profile.state, "kilo", "daemon.json")
  const text = await readFile(file, "utf8").catch(() => {
    throw new SessionError("Lifecycle daemon state file is missing")
  })
  let parsed: { url?: unknown; token?: unknown }
  try {
    parsed = JSON.parse(text) as { url?: unknown; token?: unknown }
  } catch {
    throw new SessionError("Lifecycle daemon state file is not valid JSON")
  }
  if (typeof parsed.url !== "string" || typeof parsed.token !== "string" || !parsed.url || !parsed.token) {
    throw new SessionError("Lifecycle daemon state file did not include a URL and credential")
  }
  return { url: parsed.url, token: parsed.token }
}

async function lifecycleDaemonSessions(profile: ProfilePaths, cwd: string): Promise<number> {
  const state = await lifecycleDaemonState(profile)
  const response = await fetch(`${state.url}/session?directory=${encodeURIComponent(cwd)}`, {
    headers: { Authorization: `Basic ${state.token}` },
    signal: AbortSignal.timeout(15_000),
  })
  if (!response.ok) {
    throw new SessionError(`Lifecycle daemon session query failed (${response.status})`)
  }
  const body = (await response.json().catch(() => undefined)) as unknown
  if (!Array.isArray(body)) throw new SessionError("Lifecycle daemon session query did not return a list")
  return body.length
}

export async function startLifecycleDaemon(input: {
  binary: string
  env: Record<string, string>
  cwd: string
  profile: ProfilePaths
}): Promise<LifecycleDaemonEvidence> {
  try {
    const result = await runBinary(input.binary, ["daemon", "start", "--json"], input)
    if (result.code !== 0) {
      const detail = sanitizeText((result.stderr || result.stdout).trim()).slice(0, 300)
      throw new SessionError(`Lifecycle daemon start failed (${result.code}): ${detail}`)
    }
    let doc: {
      running?: unknown
      reused?: unknown
      health?: { healthy?: unknown }
      state?: { url?: unknown; pid?: unknown }
    }
    try {
      doc = JSON.parse(result.stdout) as typeof doc
    } catch {
      throw new SessionError("Lifecycle daemon start did not return JSON status")
    }
    if (doc.running !== true) throw new SessionError("Lifecycle daemon did not report running after start")
    const state = doc.state
    if (!state || typeof state.url !== "string" || typeof state.pid !== "number" || state.pid <= 0) {
      throw new SessionError("Lifecycle daemon start did not expose a loopback state")
    }
    if (!/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\]):\d+$/.test(state.url)) {
      throw new SessionError("Lifecycle daemon URL is not loopback")
    }
    const daemon: LifecycleDaemonEvidence = {
      started: true,
      reused: doc.reused === true,
      healthy: doc.health?.healthy === true,
      url: state.url,
      pid: state.pid,
      sessionsBefore: await lifecycleDaemonSessions(input.profile, input.cwd),
      sessionsAfter: 0,
      attached: false,
      stopped: false,
      runningAfterStop: false,
    }
    return daemon
  } catch (error) {
    const stop = await runBinary(input.binary, ["daemon", "stop", "--json"], input).catch((cause: unknown) => ({
      code: -1,
      stdout: "",
      stderr: cause instanceof Error ? cause.message : String(cause),
    }))
    if (stop.code !== 0 && error instanceof Error) {
      const detail = sanitizeText((stop.stderr || stop.stdout).trim()).slice(0, 200)
      throw new SessionError(`${error.message}; daemon stop cleanup failed (${stop.code}): ${detail}`)
    }
    throw error
  }
}

export async function stopLifecycleDaemon(input: {
  binary: string
  env: Record<string, string>
  cwd: string
  profile: ProfilePaths
  daemon: LifecycleDaemonEvidence
}): Promise<LifecycleDaemonEvidence> {
  const sessions = await lifecycleDaemonSessions(input.profile, input.cwd).then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  )
  const stop = await runBinary(input.binary, ["daemon", "stop", "--json"], input)
  if (stop.code !== 0) {
    const detail = sanitizeText((stop.stderr || stop.stdout).trim()).slice(0, 300)
    throw new SessionError(`Lifecycle daemon stop failed (${stop.code}): ${detail}`)
  }
  let stoppedResult: { stopped?: unknown; running?: unknown }
  try {
    stoppedResult = JSON.parse(stop.stdout) as { stopped?: unknown; running?: unknown }
  } catch {
    throw new SessionError("Lifecycle daemon stop did not return JSON status")
  }
  const status = await runBinary(input.binary, ["daemon", "status", "--json"], input)
  let runningAfterStop = true
  if (status.code === 0) {
    try {
      runningAfterStop = (JSON.parse(status.stdout) as { running?: unknown }).running !== false
    } catch {
      runningAfterStop = true
    }
  }
  if (!sessions.ok) throw sessions.error
  return {
    ...input.daemon,
    sessionsAfter: sessions.value,
    attached: sessions.value > input.daemon.sessionsBefore,
    stopped: stoppedResult.stopped === true,
    runningAfterStop,
  }
}

async function digestFile(file: string): Promise<string> {
  return createHash("sha256")
    .update(await readFile(file))
    .digest("hex")
}

async function createProfile(): Promise<ProfilePaths> {
  const root = await mkdtemp(join(tmpdir(), "kilo-pty-session-"))
  const profile: ProfilePaths = {
    root,
    project: join(root, "project"),
    config: join(root, ".config"),
    data: join(root, ".local", "share"),
    state: join(root, ".local", "state"),
    cache: join(root, ".cache"),
    tmp: join(root, "tmp"),
  }
  const results = await Promise.allSettled(
    [profile.project, profile.config, profile.data, profile.state, profile.cache, profile.tmp].map((dir) =>
      mkdir(dir, { recursive: true }),
    ),
  )
  const failure = results.find((result): result is PromiseRejectedResult => result.status === "rejected")
  if (!failure) return profile
  await rm(root, { recursive: true, force: true }).catch(() => undefined)
  if (failure.reason instanceof Error) throw failure.reason
  throw new SessionError(`Failed to create profile directory: ${String(failure.reason)}`)
}

function parseRecording(input: unknown): SessionRecording {
  const parsed = RecordingSchema.safeParse(input)
  if (!parsed.success) {
    const issue = parsed.error.issues[0]
    const path = issue?.path.length ? issue.path.join(".") : "$"
    throw new SessionError(`Invalid session recording: ${path}: ${issue?.message ?? "schema mismatch"}`)
  }
  return parsed.data
}

export async function runSession(options: SessionOptions): Promise<SessionResult> {
  const flow = lookupFlow(options.flow)
  const lifecycleFlow = flow.id === "tui.lifecycle"
  if (lifecycleFlow && !options.lifecycle) {
    throw new SessionError("Flow tui.lifecycle requires lifecycle options with an isolated connection descriptor")
  }
  if (!lifecycleFlow && options.lifecycle) {
    throw new SessionError("Lifecycle options are only supported by the tui.lifecycle flow")
  }
  if (options.lifecycle) {
    const prohibited = findProhibitedEnv(options.env)
    if (prohibited.length > 0) {
      throw new SessionError(`Test-only or fixture environment is not allowed: ${prohibited.join(", ")}`)
    }
  }
  const cols = options.cols ?? DEFAULT_COLS
  const rows = options.rows ?? DEFAULT_ROWS
  if (!Number.isInteger(cols) || cols < 1 || cols > 500) throw new SessionError("cols must be an integer between 1 and 500")
  if (!Number.isInteger(rows) || rows < 1 || rows > 200) throw new SessionError("rows must be an integer between 1 and 200")
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > MAX_TIMEOUT) {
    throw new SessionError(`timeoutMs must be an integer between 1 and ${MAX_TIMEOUT}`)
  }
  const secrets = options.secrets ?? []
  const target = options.target ?? hostTarget()
  const binary = resolve(options.binary)
  const started = performance.now()
  const validated = options.distribution
    ? await validateDistribution({ dir: dirname(binary), binary, target, expectedSha256: options.expectedSha256 })
    : await validateBinary({ file: binary, target, expectedSha256: options.expectedSha256 })
  const validatedMs = Math.round(performance.now() - started)

  const events: SessionEvent[] = []
  const state = {
    seq: 0,
    lastFrame: "",
    exit: undefined as SessionExit | undefined,
    output: "",
    firstFrame: undefined as number | undefined,
    failure: undefined as unknown,
    streamFailure: undefined as unknown,
    final: undefined as SessionScreen | undefined,
    cleaned: false,
    frameCount: 0,
    frameBytes: 0,
    framesCoalesced: false,
  }
  const controller = new AbortController()
  const waiters = new Set<() => void>()
  const clock = () => Math.round(performance.now() - started)
  const nextSeq = () => ++state.seq
  const push = (event: SessionEvent) => {
    events.push(event)
    if (!options.stream) return
    try {
      options.stream(event)
    } catch (error) {
      const failure = error instanceof Error ? error : new SessionError(String(error))
      state.streamFailure ??= failure
      controller.abort(failure)
    }
  }
  const timing = (name: string, durationMs?: number, detail?: string) => {
    push({
      kind: "timing",
      seq: nextSeq(),
      offsetMs: clock(),
      name,
      ...(durationMs == null ? {} : { durationMs }),
      ...(detail == null ? {} : { detail }),
    })
  }
  const aborted = new Promise<never>((_, reject) => {
    const fail = () => {
      const reason = controller.signal.reason
      reject(reason instanceof Error ? reason : new SessionError(String(reason)))
    }
    if (controller.signal.aborted) {
      fail()
      return
    }
    controller.signal.addEventListener("abort", fail, { once: true })
  })
  aborted.catch((error) => error)

  timing("validate", validatedMs)
  const screen = new VtScreen(cols, rows)

  const isFirstFrame = (next: SessionScreen) => {
    if (state.firstFrame != null || next.text.trim().length === 0) return false
    state.firstFrame = clock()
    timing("frame.first")
    return true
  }
  const snap = (force: boolean) => {
    const next = snapshot(screen, secrets)
    const key = `${next.cols}x${next.rows}:${next.text}`
    if (!force && key === state.lastFrame) return next
    state.lastFrame = key
    if (
      !force &&
      (state.frameCount >= MAX_RECORDED_FRAMES || state.frameBytes + next.text.length > MAX_RECORDED_FRAME_BYTES)
    ) {
      if (!state.framesCoalesced) {
        state.framesCoalesced = true
        timing("frames.coalesced")
      }
      return next
    }
    state.frameCount++
    state.frameBytes += next.text.length
    push({
      kind: "frame",
      seq: nextSeq(),
      offsetMs: clock(),
      cols: next.cols,
      rows: next.rows,
      cursor: next.cursor,
      text: next.text,
      digest: next.digest,
    })
    isFirstFrame(next)
    return next
  }
  const notify = () => {
    for (const wake of waiters) wake()
  }
  const describe = () => JSON.stringify(snapshot(screen, secrets).text)
  const exitError = (label: string) =>
    new SessionError(
      `TUI exited during ${label} (code ${state.exit?.code ?? "unknown"}, signal ${state.exit?.signal ?? "none"}): ${describe()}`,
    )
  const waitUntil = (predicate: () => boolean, label: string, timeout: number, allowExit = false): Promise<void> => {
    if (predicate()) return Promise.resolve()
    if (!allowExit && state.exit) return Promise.reject(exitError(label))
    const deferred = Promise.withResolvers<void>()
    const finish = () => {
      if (timer != null) clearTimeout(timer)
      waiters.delete(wake)
    }
    let timer: ReturnType<typeof setTimeout> | undefined
    const wake = () => {
      if (predicate()) {
        finish()
        deferred.resolve()
        return
      }
      if (!allowExit && state.exit) {
        finish()
        deferred.reject(exitError(label))
      }
    }
    timer = setTimeout(() => {
      finish()
      deferred.reject(new SessionError(`Timed out during ${label} after ${timeout}ms: ${describe()}`))
    }, timeout)
    waiters.add(wake)
    return Promise.race([deferred.promise, aborted]).finally(finish)
  }

  const sigint = () => controller.abort(new SessionInterrupted("SIGINT"))
  const sigterm = () => controller.abort(new SessionInterrupted("SIGTERM"))
  const external = () => controller.abort(new SessionInterrupted("SIGTERM"))
  const overall = setTimeout(() => controller.abort(new SessionError(`Session timed out after ${timeoutMs}ms`)), timeoutMs)
  process.on("SIGINT", sigint)
  process.on("SIGTERM", sigterm)
  if (options.signal) {
    if (options.signal.aborted) controller.abort(new SessionInterrupted("SIGTERM"))
    else options.signal.addEventListener("abort", external, { once: true })
  }

  const hooks = {
    marks: [] as string[],
    authCompleted: false,
    daemon: emptyDaemonEvidence(),
    env: undefined as Record<string, string> | undefined,
    project: undefined as string | undefined,
    daemonError: undefined as unknown,
  }
  let proc: PtyProc | undefined
  let profile: ProfilePaths | undefined
  let closeTerminal: (() => void) | undefined
  let data: { dispose(): void } | undefined
  let exitListener: { dispose(): void } | undefined

  const attach = (child: PtyProc) => {
    data = child.onData((chunk: string) => {
      state.output = (state.output + chunk).slice(-OUTPUT_LIMIT)
      screen.write(chunk)
      snap(false)
      notify()
    })
    exitListener = child.onExit((event) => {
      state.exit = { code: event.exitCode, signal: event.signal == null ? null : String(event.signal) }
      notify()
    })
  }

  const runStep = async (step: FlowStep, index: number) => {
    if (!proc) throw new SessionError("PTY process was not started")
    if (step.kind === "mark") {
      hooks.marks.push(step.name)
      timing("mark", undefined, step.name)
      return
    }
    if (step.kind === "uts-device-sign-in") {
      if (!options.lifecycle) throw new SessionFlowError("uts-device-sign-in requires lifecycle options")
      const text = screen.text()
      const code = /[A-Z0-9]{4}-[A-Z0-9]{4}/.exec(text) ?? /\b[A-Za-z0-9]{4}-[A-Za-z0-9]{4}\b/.exec(text)
      if (!code) throw new SessionError(`Device sign-in code was not visible on screen during step ${index}`)
      const startedSignIn = performance.now()
      await completeLocalUtsDeviceSignIn({
        issuer: options.lifecycle.connection.origins.uts,
        email: options.lifecycle.email,
        userCode: code[0],
        getCode: options.lifecycle.getCode,
        signal: controller.signal,
        log: (message) => timing("lifecycle.signin", undefined, message.slice(0, 200)),
      })
      hooks.authCompleted = true
      timing("lifecycle.signin.complete", Math.round(performance.now() - startedSignIn))
      return
    }
    if (step.kind === "type") {
      proc.write(step.text)
      return
    }
    if (step.kind === "resize") {
      proc.resize(step.cols, step.rows)
      screen.resize(step.cols, step.rows)
      push({ kind: "resize", seq: nextSeq(), offsetMs: clock(), cols: step.cols, rows: step.rows })
      snap(true)
      notify()
      return
    }
    if (step.kind === "signal") {
      proc.kill(step.signal)
      return
    }
    if (step.kind === "exit") {
      await waitUntil(() => state.exit != null, `step ${index} exit`, step.timeoutMs ?? STEP_TIMEOUT, true)
      return
    }
    const baseline = { text: screen.text(), cols: screen.cols, rows: screen.rows }
    const timeout = step.timeoutMs ?? STEP_TIMEOUT
    const until = step.until
    if (until === "nonempty") {
      await waitUntil(() => screen.text().trim().length > 0, `step ${index} screen content`, timeout)
      return
    }
    if (until === "changed") {
      const changed = () =>
        screen.text() !== baseline.text || screen.cols !== baseline.cols || screen.rows !== baseline.rows
      await waitUntil(changed, `step ${index} screen change`, timeout)
      return
    }
    if (typeof until !== "object") throw new SessionFlowError(`Unsupported wait condition: ${String(until)}`)
    if ("contains" in until) {
      await waitUntil(() => screen.text().includes(until.contains), `step ${index} screen text`, timeout)
      return
    }
    if ("matches" in until) {
      let pattern: RegExp
      try {
        pattern = new RegExp(until.matches, "is")
      } catch {
        throw new SessionFlowError(`Invalid wait regex in step ${index}`)
      }
      await waitUntil(() => pattern.test(screen.text()), `step ${index} screen match`, timeout)
      return
    }
    if ("absent" in until) {
      await waitUntil(() => !screen.text().includes(until.absent), `step ${index} screen absence`, timeout)
      return
    }
    throw new SessionFlowError(`Unsupported wait condition: ${JSON.stringify(until)}`)
  }

  try {
    if (controller.signal.aborted) throw controller.signal.reason
    const profileStart = performance.now()
    profile = await createProfile()
    const profileMs = Math.round(performance.now() - profileStart)
    const project = options.cwd ? resolve(options.cwd) : profile.project
    if (options.cwd) await mkdir(project, { recursive: true })
    const env = options.lifecycle
      ? productionProfileEnv(profile, developmentEndpoints(options.lifecycle.connection))
      : isolatedEnv(profile, options.env)
    hooks.env = env
    hooks.project = project
    timing("profile", profileMs)
    if (controller.signal.aborted) throw controller.signal.reason
    if (options.lifecycle) {
      const daemonStart = performance.now()
      hooks.daemon = await startLifecycleDaemon({ binary, env, cwd: project, profile })
      timing("daemon", Math.round(performance.now() - daemonStart), `pid=${hooks.daemon.pid}`)
      if (controller.signal.aborted) throw controller.signal.reason
    }
    const spawnStart = performance.now()
    const spawned = spawnTerminal(binary, options.args ?? [], {
      cwd: project,
      env,
      cols,
      rows,
    })
    proc = spawned.proc
    closeTerminal = spawned.close
    attach(proc)
    timing("spawn", Math.round(performance.now() - spawnStart))
    for (const [index, step] of flow.steps.entries()) {
      const stepStart = performance.now()
      await Promise.race([runStep(step, index), aborted])
      timing("step", Math.round(performance.now() - stepStart), `${index}:${step.kind}`)
    }
    state.final = snap(true)
    if (controller.signal.aborted) throw controller.signal.reason
  } catch (error) {
    state.failure = error
  } finally {
    clearTimeout(overall)
    const stopStart = performance.now()
    let stopError: unknown
    if (proc) {
      try {
        const { KiloPtyTermination } = await import("@opencode-ai/core/kilocode/pty/termination")
        await KiloPtyTermination.terminate(proc)
      } catch (error) {
        stopError = error
      }
    }
    data?.dispose()
    exitListener?.dispose()
    try {
      closeTerminal?.()
    } catch (error) {
      stopError ??= error
    }
    timing("terminate", Math.round(performance.now() - stopStart))
    if (state.exit) timing("exit", undefined, `code=${state.exit.code}`)
    if (options.lifecycle && profile && hooks.project && hooks.daemon.started) {
      const stopDaemonStart = performance.now()
      try {
        hooks.daemon = await stopLifecycleDaemon({
          binary,
          env: hooks.env ?? productionProfileEnv(profile, developmentEndpoints(options.lifecycle.connection)),
          cwd: hooks.project,
          profile,
          daemon: hooks.daemon,
        })
        timing("daemon.stop", Math.round(performance.now() - stopDaemonStart))
      } catch (error) {
        hooks.daemonError = error instanceof Error ? error : new SessionError(String(error))
        timing("daemon.stop.error", Math.round(performance.now() - stopDaemonStart))
      }
    }
    const cleanupStart = performance.now()
    let removeError: unknown
    if (!options.keepProfile && profile) {
      try {
        await rm(profile.root, { recursive: true, force: true })
      } catch (error) {
        removeError = error
      }
    }
    state.cleaned = !options.keepProfile && removeError == null
    timing("cleanup", Math.round(performance.now() - cleanupStart), state.cleaned ? "profile_removed" : "profile_kept")
    state.failure ??= stopError ?? removeError ?? state.streamFailure ?? hooks.daemonError
    if (state.failure == null && controller.signal.aborted) {
      const reason = controller.signal.reason
      state.failure = reason instanceof Error ? reason : new SessionError(String(reason))
    }
    process.off("SIGINT", sigint)
    process.off("SIGTERM", sigterm)
    if (options.signal) options.signal.removeEventListener("abort", external)
    if (state.failure instanceof Error && !(state.failure instanceof SessionError) && !(state.failure instanceof SessionInterrupted)) {
      state.failure = new SessionError(sanitizeText(state.failure.message, secrets))
    }
    if (state.failure != null && !(state.failure instanceof Error)) {
      const text = typeof state.failure === "string" ? state.failure : JSON.stringify(state.failure)
      state.failure = new SessionError(sanitizeText(text ?? "unknown failure", secrets))
    }
  }

  if (state.failure) {
    if (options.keepProfile && profile && state.failure instanceof Error) {
      Object.defineProperty(state.failure, "profile", { value: profile.root, configurable: true })
    }
    throw state.failure
  }
  const root = profile?.root
  if (!root) throw new SessionError("Session profile was not created")
  const final = state.final ?? snapshot(screen, secrets)
  const recording: SessionRecording = {
    schemaVersion: 1,
    flow: flow.id,
    binary: { sha256: validated.sha256, target },
    initial: { cols, rows },
    events,
    final,
    exit: state.exit ?? { code: null, signal: null },
    cleanup: { profileRemoved: state.cleaned },
  }
  let lifecycle: LifecycleEvidence | undefined
  if (options.lifecycle) {
    const connection = options.lifecycle.connection
    const env = hooks.env
    if (!env) throw new SessionError("Lifecycle environment was not established")
    const binaryAfter = await digestFile(binary)
    const fixtureKeysPresent = findProhibitedEnv(env)
    const candidate = {
      version: 1,
      flow: "tui.lifecycle",
      fidelity: options.distribution ? "production-equivalent" : "boundary-fixture",
      recordedAt: new Date().toISOString(),
      target: `${target.os}-${target.arch}`,
      artifact: {
        distribution: Boolean(options.distribution),
        sha256Before: validated.sha256,
        sha256After: binaryAfter,
        unchanged: binaryAfter === validated.sha256,
      },
      connection: {
        instanceId: connection.instanceId,
        originNames: Object.keys(connection.origins).sort(),
        fixtureEnvAbsent: fixtureKeysPresent.length === 0,
      },
      environment: {
        keys: Object.keys(env).sort(),
        fixtureKeysPresent,
      },
      daemon: hooks.daemon,
      auth: {
        flow: "local-uts-device",
        issuer: connection.origins.uts,
        email: options.lifecycle.email,
        completed: hooks.authCompleted,
        emailCodeSource: "command",
      },
      terminal: {
        cols,
        rows,
        frames: events.filter((event) => event.kind === "frame").length,
        resizeEvents: events.filter((event) => event.kind === "resize").length,
        marks: [...hooks.marks],
        finalDigest: final.digest,
        replayable: events.some((event) => event.kind === "frame"),
        cancellation: "double-escape interrupted the slow deterministic response before SIGINT exit",
      },
      deviations: declaredDeviations(connection),
      recording: {
        events: events.length,
        digest: hashText(JSON.stringify(recording)),
      },
    }
    try {
      lifecycle = classifyEvidence(candidate)
    } catch (error) {
      if (error instanceof LifecycleContractError) {
        throw new SessionError(sanitizeText(error.message, secrets))
      }
      throw error
    }
  }
  return { profile: root, cleaned: state.cleaned, recording, ...(lifecycle ? { lifecycle } : {}) }
}

export async function replaySession(
  input: unknown,
  options: Omit<SessionOptions, "flow"> & { flow?: string },
): Promise<ReplayResult> {
  const recording = parseRecording(input)
  const flow = resolveFlow(recording.flow)
  if (options.flow != null && options.flow !== recording.flow) {
    throw new SessionFlowError(`Recording flow ${recording.flow} does not match requested flow ${options.flow}`)
  }
  if (
    options.target != null &&
    (options.target.os !== recording.binary.target.os || options.target.arch !== recording.binary.target.arch)
  ) {
    throw new PrebuiltError(
      "target",
      `Requested target ${options.target.os}-${options.target.arch} does not match recording target ${recording.binary.target.os}-${recording.binary.target.arch}`,
    )
  }
  if (options.expectedSha256 != null && normalizeDigest(options.expectedSha256) !== recording.binary.sha256) {
    throw new PrebuiltError(
      "digest",
      `Expected binary SHA-256 ${normalizeDigest(options.expectedSha256) ?? options.expectedSha256} does not match recording digest ${recording.binary.sha256}`,
    )
  }
  const result = await runSession({
    ...options,
    flow,
    target: recording.binary.target,
    expectedSha256: recording.binary.sha256,
    cols: recording.initial.cols,
    rows: recording.initial.rows,
  })
  const secrets = options.secrets ?? []
  const expected = redactScreen(recording.final, secrets)
  const actual = result.recording.final
  const matched =
    actual.cols === expected.cols &&
    actual.rows === expected.rows &&
    actual.cells.length === expected.cells.length &&
    actual.cells.every((row, index) => row === expected.cells[index])
  return {
    matched,
    flow: recording.flow,
    profile: result.profile,
    binary: result.recording.binary,
    expected,
    actual,
    events: result.recording.events,
  }
}

type CliOptions = {
  help: boolean
  binary?: string
  flow?: string
  flowFile?: string
  replay?: string
  target?: BinaryTarget
  expectedSha256?: string
  distribution: boolean
  cols: number
  rows: number
  out?: string
  events?: string
  keepProfile: boolean
  timeoutMs: number
  args: string[]
  connection?: string
  email?: string
  emailCodeCommand?: string
  evidence?: string
}

export function usage() {
  return [
    "Usage: bun script/kilocode/managed-policy/pty-driver.ts --binary <path> [options] [-- <binary args...>]",
    "",
    "Options:",
    "  --binary <path>          Prebuilt TUI binary to execute",
    "  --flow <id>              Registered session flow to run",
    "  --flow-file <file>       Register a session flow definition from JSON",
    "  --replay <file>          Replay a recording and compare final visible cells",
    "  --target <os-arch>       Expected binary target (default: host target)",
    "  --expected-sha256 <hex>  Require the binary SHA-256 to match",
    "  --distribution           Require a complete CLI distribution beside the binary",
    "  --cols <n> --rows <n>    Initial terminal size (default 100x40)",
    "  --out <file>             Write the recording or replay result JSON",
    "  --evidence <file>        Write lifecycle evidence JSON (required for tui.lifecycle runs)",
    '  --events <file|->        Write sanitized events as JSON lines ("-" for stdout)',
    "  --keep-profile           Keep the temporary isolated profile and print its path",
    "  --timeout-ms <n>         Overall session timeout (default 120000, max 600000)",
    "  --connection <file>      Isolated environment connection descriptor (tui.lifecycle)",
    "  --email <address>        Synthetic local UTS account email (tui.lifecycle)",
    "  --email-code-command <c> Boundary command printing the local UTS email code (tui.lifecycle)",
    "  --help, -h               Show this help",
    "",
    "Exit codes: 0 passed, 1 failed/mismatch, 2 usage/setup, 130 interrupted.",
  ].join("\n")
}

function integer(value: string, flag: string) {
  if (!/^\d+$/.test(value)) throw new UsageError(`Invalid ${flag} value: ${value}`)
  return Number(value)
}

function value(argv: string[], index: number, arg: string, flag: string) {
  const raw = arg === flag ? argv[++index] : arg.slice(`${flag}=`.length)
  if (!raw || (arg === flag && raw.startsWith("--"))) throw new UsageError(`Missing value for ${flag}\n\n${usage()}`)
  return raw
}

export function parseCli(argv: string[]): CliOptions {
  const options: CliOptions = {
    help: false,
    distribution: false,
    cols: DEFAULT_COLS,
    rows: DEFAULT_ROWS,
    keepProfile: false,
    timeoutMs: DEFAULT_TIMEOUT,
    args: [],
  }
  for (let index = 0; index < argv.length; index++) {
    const arg = argv.at(index)
    if (arg === undefined) continue
    if (arg === "--") {
      options.args = argv.slice(index + 1)
      break
    }
    if (arg === "--help" || arg === "-h") {
      options.help = true
      continue
    }
    if (arg === "--distribution") {
      options.distribution = true
      continue
    }
    if (arg === "--keep-profile") {
      options.keepProfile = true
      continue
    }
    if (arg === "--binary" || arg.startsWith("--binary=")) {
      options.binary = value(argv, index, arg, "--binary")
      if (arg === "--binary") index++
      continue
    }
    if (arg === "--flow" || arg.startsWith("--flow=")) {
      options.flow = value(argv, index, arg, "--flow")
      if (arg === "--flow") index++
      continue
    }
    if (arg === "--flow-file" || arg.startsWith("--flow-file=")) {
      options.flowFile = value(argv, index, arg, "--flow-file")
      if (arg === "--flow-file") index++
      continue
    }
    if (arg === "--replay" || arg.startsWith("--replay=")) {
      options.replay = value(argv, index, arg, "--replay")
      if (arg === "--replay") index++
      continue
    }
    if (arg === "--target" || arg.startsWith("--target=")) {
      options.target = parseTarget(value(argv, index, arg, "--target"))
      if (arg === "--target") index++
      continue
    }
    if (arg === "--expected-sha256" || arg.startsWith("--expected-sha256=")) {
      const digest = normalizeDigest(value(argv, index, arg, "--expected-sha256"))
      if (!digest) throw new UsageError("Invalid --expected-sha256 value: expected 64 lowercase hex characters")
      options.expectedSha256 = digest
      if (arg === "--expected-sha256") index++
      continue
    }
    if (arg === "--cols" || arg.startsWith("--cols=")) {
      options.cols = integer(value(argv, index, arg, "--cols"), "--cols")
      if (arg === "--cols") index++
      continue
    }
    if (arg === "--rows" || arg.startsWith("--rows=")) {
      options.rows = integer(value(argv, index, arg, "--rows"), "--rows")
      if (arg === "--rows") index++
      continue
    }
    if (arg === "--out" || arg.startsWith("--out=")) {
      options.out = value(argv, index, arg, "--out")
      if (arg === "--out") index++
      continue
    }
    if (arg === "--events" || arg.startsWith("--events=")) {
      options.events = value(argv, index, arg, "--events")
      if (arg === "--events") index++
      continue
    }
    if (arg === "--timeout-ms" || arg.startsWith("--timeout-ms=")) {
      options.timeoutMs = integer(value(argv, index, arg, "--timeout-ms"), "--timeout-ms")
      if (arg === "--timeout-ms") index++
      continue
    }
    if (arg === "--connection" || arg.startsWith("--connection=")) {
      options.connection = value(argv, index, arg, "--connection")
      if (arg === "--connection") index++
      continue
    }
    if (arg === "--email" || arg.startsWith("--email=")) {
      options.email = value(argv, index, arg, "--email")
      if (arg === "--email") index++
      continue
    }
    if (arg === "--email-code-command" || arg.startsWith("--email-code-command=")) {
      options.emailCodeCommand = value(argv, index, arg, "--email-code-command")
      if (arg === "--email-code-command") index++
      continue
    }
    if (arg === "--evidence" || arg.startsWith("--evidence=")) {
      options.evidence = value(argv, index, arg, "--evidence")
      if (arg === "--evidence") index++
      continue
    }
    throw new UsageError(`Unknown option: ${arg}\n\n${usage()}`)
  }
  if (!options.help && !options.binary) throw new UsageError(`Missing --binary\n\n${usage()}`)
  if (!options.help && !options.replay && !options.flow && !options.flowFile) {
    throw new UsageError(`Missing --flow or --flow-file\n\n${usage()}`)
  }
  if (options.cols < 1 || options.cols > 500) throw new UsageError("--cols must be between 1 and 500")
  if (options.rows < 1 || options.rows > 200) throw new UsageError("--rows must be between 1 and 200")
  if (options.timeoutMs < 1 || options.timeoutMs > MAX_TIMEOUT) {
    throw new UsageError(`--timeout-ms must be between 1 and ${MAX_TIMEOUT}`)
  }
  const lifecycleFlags = [options.connection, options.email, options.emailCodeCommand, options.evidence].some(
    (value) => value !== undefined,
  )
  if (!options.help && !options.replay && options.flow === "tui.lifecycle") {
    if (!options.distribution) throw new UsageError("--flow tui.lifecycle requires --distribution")
    if (!options.connection) throw new UsageError("--flow tui.lifecycle requires --connection <file>")
    if (!options.email) throw new UsageError("--flow tui.lifecycle requires --email <address>")
    if (!options.emailCodeCommand) {
      throw new UsageError("--flow tui.lifecycle requires --email-code-command <command>")
    }
    if (!options.evidence) throw new UsageError("--flow tui.lifecycle requires --evidence <file>")
  } else if (lifecycleFlags && !options.help && !options.replay) {
    throw new UsageError(
      "--connection/--email/--email-code-command/--evidence are only valid with --flow tui.lifecycle",
    )
  }
  return options
}

export async function emailCodeFromCommand(command: string, email: string, signal: AbortSignal): Promise<string> {
  const shell = process.platform === "win32" ? ["cmd", "/c", command] : ["sh", "-c", command]
  const result = await runCommand(shell, {
    cwd: process.cwd(),
    env: { ...process.env, KILO_LIFECYCLE_EMAIL: email },
    timeoutMs: 30_000,
    signal,
    tree: true,
  })
  if (result.code !== 0) {
    const detail = sanitizeText(result.stderr.trim()).slice(0, 200)
    throw new SessionError(`Email code command failed (${result.code})${detail === "" ? "" : `: ${detail}`}`)
  }
  const value = result.stdout.trim().split(/\s+/)[0] ?? ""
  if (!/^[A-Za-z0-9-]{4,16}$/.test(value)) {
    throw new SessionError("Email code command did not print a usable verification code")
  }
  return value
}

async function readJsonFile(file: string): Promise<unknown> {
  const text = await readFile(file, "utf8").then(
    (value) => value,
    (error: unknown) => {
      const message = error instanceof Error ? error.message : String(error)
      throw new UsageError(`Unable to read ${file}: ${sanitizeText(message)}`)
    },
  )
  try {
    return JSON.parse(text)
  } catch {
    throw new UsageError(`Invalid JSON document: ${file}`)
  }
}

async function writeJson(file: string, value: unknown) {
  const target = resolve(process.cwd(), file)
  await mkdir(dirname(target), { recursive: true })
  await writeFile(target, `${JSON.stringify(value, null, 2)}\n`, { mode: 0o600 })
}

async function writeEvents(file: string, events: readonly SessionEvent[]) {
  const target = resolve(process.cwd(), file)
  await mkdir(dirname(target), { recursive: true })
  const body = events.map((event) => `${JSON.stringify(event)}\n`).join("")
  await writeFile(target, body, { mode: 0o600 })
}

export async function main(argv = process.argv.slice(2)): Promise<number> {
  try {
    const options = parseCli(argv)
    if (options.help) {
      console.log(usage())
      return MANAGED_POLICY_EXIT_CODES.passed
    }
    if (options.flowFile) {
      const flow = registerFlow(await readJsonFile(resolve(process.cwd(), options.flowFile)))
      if (!options.flow) options.flow = flow.id
    }
    let lifecycle: LifecycleOptions | undefined
    const lifecycleFlags =
      options.connection !== undefined ||
      options.email !== undefined ||
      options.emailCodeCommand !== undefined ||
      options.evidence !== undefined
    const buildLifecycle = async (): Promise<LifecycleOptions> => {
      if (!options.connection) throw new UsageError("--flow tui.lifecycle requires --connection <file>")
      if (!options.email) throw new UsageError("--flow tui.lifecycle requires --email <address>")
      const command = options.emailCodeCommand
      if (!command) throw new UsageError("--flow tui.lifecycle requires --email-code-command <command>")
      let connection: IsolatedConnection
      try {
        connection = parseConnection(await readJsonFile(resolve(process.cwd(), options.connection)))
      } catch (error) {
        if (error instanceof LifecycleContractError) throw new UsageError(`Invalid --connection: ${error.message}`)
        throw error
      }
      return {
        connection,
        email: options.email,
        getCode: (email, signal) => emailCodeFromCommand(command, email, signal),
      }
    }
    const stream =
      options.events === "-"
        ? (event: SessionEvent) => {
            process.stdout.write(`${JSON.stringify(event)}\n`)
          }
        : undefined
    const common = {
      binary: options.binary!,
      args: options.args,
      target: options.target,
      expectedSha256: options.expectedSha256,
      distribution: options.distribution,
      cols: options.cols,
      rows: options.rows,
      keepProfile: options.keepProfile,
      timeoutMs: options.timeoutMs,
      stream,
    }
    if (options.replay) {
      const recording = await readJsonFile(resolve(process.cwd(), options.replay))
      const recordedFlow =
        recording != null && typeof recording === "object" && "flow" in recording && typeof recording.flow === "string"
          ? recording.flow
          : undefined
      if ((options.flow ?? recordedFlow) === "tui.lifecycle") {
        lifecycle = await buildLifecycle()
      } else if (lifecycleFlags) {
        throw new UsageError(
          "--connection/--email/--email-code-command/--evidence are only valid with --flow tui.lifecycle",
        )
      }
      const result = await replaySession(recording, {
        ...common,
        ...(options.flow ? { flow: options.flow } : {}),
        ...(lifecycle ? { lifecycle } : {}),
      })
      if (options.keepProfile) console.error(`[pty-driver] retained profile: ${result.profile}`)
      if (options.events && options.events !== "-") await writeEvents(options.events, result.events)
      if (options.out) await writeJson(options.out, result)
      else if (options.events !== "-") console.log(JSON.stringify(result, null, 2))
      if (!result.matched) {
        console.error("[pty-driver] Replay final visible cells did not match the recording")
        return MANAGED_POLICY_EXIT_CODES.failed
      }
      return MANAGED_POLICY_EXIT_CODES.passed
    }
    if (options.flow === "tui.lifecycle") lifecycle = await buildLifecycle()
    const result = await runSession({ ...common, flow: options.flow!, ...(lifecycle ? { lifecycle } : {}) })
    if (options.keepProfile) console.error(`[pty-driver] retained profile: ${result.profile}`)
    if (options.events && options.events !== "-") await writeEvents(options.events, result.recording.events)
    if (options.out) await writeJson(options.out, result.recording)
    else if (options.events !== "-") console.log(JSON.stringify(result.recording, null, 2))
    if (result.lifecycle) {
      if (!options.evidence) throw new UsageError("--flow tui.lifecycle requires --evidence <file>")
      let evidence = result.lifecycle
      if (options.out) {
        try {
          evidence = classifyEvidence({
            ...evidence,
            recording: { ...evidence.recording, file: options.out },
          })
        } catch (error) {
          if (error instanceof LifecycleContractError) throw new SessionError(sanitizeText(error.message))
          throw error
        }
      }
      await writeJson(options.evidence, evidence)
    }
    return MANAGED_POLICY_EXIT_CODES.passed
  } catch (error) {
    const retained = retainedProfile(error)
    if (retained) console.error(`[pty-driver] retained profile: ${retained}`)
    if (error instanceof SessionInterrupted) {
      console.error(`[pty-driver] ${error.message}`)
      return MANAGED_POLICY_EXIT_CODES.interrupted
    }
    if (error instanceof UsageError || error instanceof PrebuiltError || error instanceof SessionFlowError) {
      console.error(`[pty-driver] ${sanitizeText(error.message)}`)
      return MANAGED_POLICY_EXIT_CODES.usage
    }
    const message = error instanceof Error ? error.message : String(error)
    console.error(`[pty-driver] ${sanitizeText(message)}`)
    return MANAGED_POLICY_EXIT_CODES.failed
  }
}

if (import.meta.main) {
  process.exitCode = await main()
}

#!/usr/bin/env bun
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { dirname, join, resolve } from "node:path"
import { stripVTControlCharacters } from "node:util"
import z from "zod"
import { MANAGED_POLICY_EXIT_CODES } from "@kilocode/kilo-e2e/managed-policy/report"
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

const WaitSchema = z.union([z.enum(["nonempty", "changed"]), z.object({ contains: z.string().min(1) })])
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
    await waitUntil(() => screen.text().includes(until.contains), `step ${index} screen text`, timeout)
  }

  try {
    if (controller.signal.aborted) throw controller.signal.reason
    const profileStart = performance.now()
    profile = await createProfile()
    const profileMs = Math.round(performance.now() - profileStart)
    const project = options.cwd ? resolve(options.cwd) : profile.project
    if (options.cwd) await mkdir(project, { recursive: true })
    const env = isolatedEnv(profile, options.env)
    timing("profile", profileMs)
    if (controller.signal.aborted) throw controller.signal.reason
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
    state.failure ??= stopError ?? removeError ?? state.streamFailure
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
  return { profile: root, cleaned: state.cleaned, recording }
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
    "  --events <file|->        Write sanitized events as JSON lines (\"-\" for stdout)",
    "  --keep-profile           Keep the temporary isolated profile and print its path",
    "  --timeout-ms <n>         Overall session timeout (default 120000, max 600000)",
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
  return options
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
      const result = await replaySession(recording, { ...common, ...(options.flow ? { flow: options.flow } : {}) })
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
    const result = await runSession({ ...common, flow: options.flow! })
    if (options.keepProfile) console.error(`[pty-driver] retained profile: ${result.profile}`)
    if (options.events && options.events !== "-") await writeEvents(options.events, result.recording.events)
    if (options.out) await writeJson(options.out, result.recording)
    else if (options.events !== "-") console.log(JSON.stringify(result.recording, null, 2))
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

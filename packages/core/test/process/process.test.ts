import { describe, expect } from "bun:test"
import fs from "fs/promises"
import { execFileSync } from "node:child_process" // kilocode_change
import { realpathSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Cause, Duration, Effect, Exit, Fiber, Option, Stream } from "effect" // kilocode_change
import { ChildProcess } from "effect/unstable/process"
import { LayerNode } from "@opencode-ai/core/effect/layer-node"
import { AppProcess } from "@opencode-ai/core/process"
import { testEffect } from "../lib/effect"

const it = testEffect(LayerNode.compile(AppProcess.node))

const NODE = process.execPath
const cmd = (...args: string[]) => ChildProcess.make(NODE, args)

// kilocode_change start
const isMissingFile = (error: unknown) =>
  typeof error === "object" && error !== null && "code" in error && error.code === "ENOENT"

const readIfPresent = (file: string) =>
  Effect.promise(async () => {
    try {
      return await fs.readFile(file, "utf8")
    } catch (error) {
      if (isMissingFile(error)) return undefined
      throw error
    }
  })

// Every marker wait has a deadline well below Bun's 5 s test timeout, so a marker that never
// appears fails the test and runs the temp-directory finalizer instead of leaving the poll pending.
const MARKER_DEADLINE = "1 second"
const MARKER_GRACE = "500 millis"
// The run's timeout counts from spawn, so the readiness deadline stays below it: a child that
// publishes readiness in time has already installed its signal handler when the timeout fires.
const RUN_TIMEOUT = "2 seconds"
const READY_DEADLINE = "1500 millis"

// A polling loop built from interruptible steps, so the caller's deadline can cancel it.
const waitForFile = (file: string) =>
  Effect.gen(function* () {
    while (true) {
      const content = yield* readIfPresent(file)
      if (content !== undefined) return content
      yield* Effect.sleep("10 millis")
    }
  })

// Waits for a marker after the child is known to be gone, allowing a short window between the
// write and the process exit becoming visible to the spawner.
const awaitMarkerAfterExit = (file: string, name: string, exit: Exit.Exit<unknown, unknown>) =>
  waitForFile(file).pipe(
    Effect.timeoutOrElse({
      duration: MARKER_GRACE,
      orElse: () => Effect.fail(new Error(`child process ${describeRunExit(exit)} before writing the ${name} marker`)),
    }),
  )

const describeRunExit = (exit: Exit.Exit<unknown, unknown>) => {
  if (Exit.isSuccess(exit)) {
    const value = exit.value
    const exitCode =
      value && typeof value === "object" && "exitCode" in value && typeof value.exitCode === "number"
        ? value.exitCode
        : undefined
    return exitCode === undefined ? "exited" : `exited with code ${exitCode}`
  }
  const message = Option.match(Cause.findErrorOption(exit.cause), {
    onNone: () => undefined,
    onSome: (error) => (error instanceof Error ? error.message : String(error)),
  })
  return message === undefined ? "was interrupted or failed" : `failed: ${message}`
}

// Races the marker against the child's exit, so a child that dies before publishing fails the test
// with a clear message instead of leaving the wait polling for a marker it will never write, and
// bounds the wait itself.
const awaitMarker = (
  fiber: Fiber.Fiber<unknown, unknown>,
  file: string,
  name: string,
  deadline: Duration.Input = MARKER_DEADLINE,
) =>
  Effect.raceFirst(
    waitForFile(file),
    Fiber.await(fiber).pipe(Effect.flatMap((exit) => awaitMarkerAfterExit(file, name, exit))),
  ).pipe(
    Effect.timeoutOrElse({
      duration: deadline,
      orElse: () => Effect.fail(new Error(`timed out waiting for the ${name} marker`)),
    }),
  )

// Interruption is bounded as well: a child that ignores the signal must not hang the test or the
// finalizer that removes the temp directory.
const stopFiber = (fiber: Fiber.Fiber<unknown, unknown>, deadline: Duration.Input = MARKER_GRACE) =>
  Fiber.interrupt(fiber).pipe(
    Effect.timeoutOrElse({
      duration: deadline,
      orElse: () => Effect.fail(new Error("child process did not stop within the interruption deadline")),
    }),
    Effect.asVoid,
  )

const awaitRun = <A, E>(fiber: Fiber.Fiber<A, E>, deadline: Duration.Input = "2500 millis") =>
  Fiber.await(fiber).pipe(
    Effect.timeoutOrElse({
      duration: deadline,
      orElse: () => Effect.fail(new Error("child process did not end within the run deadline")),
    }),
  )

// The interruption deadline bounds the wait, not the spawner's teardown: a child that ignores
// SIGTERM can outlive the run fiber, so it is killed by the PID it published before the temp
// directory is removed. A PID from disk may already be recycled, so the process is signalled only
// while its command line still names this test's temp directory.
const isOurChild = (pid: number, marker: string) => {
  try {
    return execFileSync("ps", ["-p", String(pid), "-o", "command="], { encoding: "utf8" }).includes(
      path.dirname(marker),
    )
  } catch {
    return false
  }
}

const killByMarker = (file: string) =>
  Effect.gen(function* () {
    const pid = Number(yield* readIfPresent(file))
    if (!Number.isInteger(pid) || pid <= 0) return
    if (!(yield* Effect.sync(() => isOurChild(pid, file)))) return
    yield* Effect.sync(() => {
      try {
        process.kill(pid, "SIGKILL")
      } catch {
        // the child exited between the check and the signal
      }
    })
  })

const reapChild = (fiber: Fiber.Fiber<unknown, unknown>, ...markers: string[]) =>
  Effect.gen(function* () {
    for (const marker of markers) yield* killByMarker(marker)
    yield* stopFiber(fiber).pipe(Effect.ignore)
  })
// Writes through a temp file and renames, so a reader never observes a half-written marker.
// The optional gate pauses the writer between opening the temp file and writing its content.
type MarkerGate = { opened: string; release: string; pid: string }
const markerWriter = (gate?: MarkerGate) =>
  [
    "const fs=require('fs')",
    gate
      ? `const hold=()=>{fs.writeFileSync(${JSON.stringify(gate.opened)},'');while(!fs.existsSync(${JSON.stringify(gate.release)})){}}`
      : "",
    `const publish=(file,value)=>{const temp=file+'.tmp';const fd=fs.openSync(temp,'w');${gate ? "hold();" : ""}fs.writeFileSync(fd,value);fs.closeSync(fd);fs.renameSync(temp,file)}`,
  ]
    .filter(Boolean)
    .join(";")

// Publishes the child's PID first so teardown can still find it after a stall, then installs the
// SIGTERM handler before publishing readiness, so the process cannot miss the signal that it
// advertises.
const markerScript = (pid: string, ready: string, settled: string) =>
  [
    markerWriter(),
    `publish(${JSON.stringify(pid)},String(process.pid))`,
    `process.on('SIGTERM',()=>{publish(${JSON.stringify(settled)},'settled');process.exit(0)})`,
    `publish(${JSON.stringify(ready)},String(process.pid))`,
    "setInterval(()=>{},60000)",
  ].join(";")
// kilocode_change end

describe("AppProcess", () => {
  describe("run", () => {
    it.effect(
      "captures stdout and exit code zero",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.run(cmd("-e", "process.stdout.write('hi\\n')"))
        expect(result.exitCode).toBe(0)
        expect(result.stdout.toString("utf8")).toBe("hi\n")
        expect(result.stdoutTruncated).toBe(false)
        expect(result.stderrTruncated).toBe(false)
      }),
    )

    it.effect(
      "captures stdout and stderr in emission order",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const script = [
          'process.stdout.write("out 1\\n")',
          'setTimeout(() => process.stderr.write("err 1\\n"), 10)',
          'setTimeout(() => process.stdout.write("out 2\\n"), 20)',
        ].join(";")
        const result = yield* svc.run(cmd("-e", script), { combineOutput: true })
        expect(result.output?.toString("utf8")).toBe("out 1\nerr 1\nout 2\n")
        expect(result.stdout.toString("utf8")).toBe("")
        expect(result.stderr.toString("utf8")).toBe("")
      }),
    )

    it.effect(
      "non-zero exit returns RunResult; caller can require success",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.run(cmd("-e", "process.exit(1)"))
        expect(result.exitCode).toBe(1)
      }),
    )

    it.effect(
      "requireSuccess fails on non-zero exit",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const exit = yield* Effect.exit(
          svc.run(cmd("-e", "process.exit(1)")).pipe(Effect.flatMap(AppProcess.requireSuccess)),
        )
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const reason = exit.cause.reasons[0]
          if (reason && reason._tag === "Fail") {
            expect(reason.error).toBeInstanceOf(AppProcess.AppProcessError)
            expect((reason.error as AppProcess.AppProcessError).exitCode).toBe(1)
            expect((reason.error as AppProcess.AppProcessError).message).toContain("Command failed (exit 1)")
          } else {
            throw new Error("expected fail reason")
          }
        }
      }),
    )

    it.effect(
      "requireSuccess succeeds on exit 0",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.run(cmd("-e", "process.exit(0)")).pipe(Effect.flatMap(AppProcess.requireSuccess))
        expect(result.exitCode).toBe(0)
      }),
    )

    it.effect(
      "requireExitIn allowlists multiple exit codes",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const requireZeroOrOne = AppProcess.requireExitIn([0, 1])
        const okZero = yield* svc.run(cmd("-e", "process.exit(0)")).pipe(Effect.flatMap(requireZeroOrOne))
        expect(okZero.exitCode).toBe(0)
        const okOne = yield* svc.run(cmd("-e", "process.exit(1)")).pipe(Effect.flatMap(requireZeroOrOne))
        expect(okOne.exitCode).toBe(1)
        const exit = yield* Effect.exit(svc.run(cmd("-e", "process.exit(2)")).pipe(Effect.flatMap(requireZeroOrOne)))
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const reason = exit.cause.reasons[0]
          if (reason && reason._tag === "Fail") {
            expect(reason.error).toBeInstanceOf(AppProcess.AppProcessError)
            expect((reason.error as AppProcess.AppProcessError).exitCode).toBe(2)
          }
        }
      }),
    )

    it.effect(
      "truncates stdout when maxOutputBytes is set",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.run(cmd("-e", "process.stdout.write('0123456789')"), { maxOutputBytes: 5 })
        expect(result.exitCode).toBe(0)
        expect(result.stdoutTruncated).toBe(true)
        expect(result.stderrTruncated).toBe(false)
        expect(result.stdout.length).toBe(5)
        expect(result.stdout.toString("utf8")).toBe("01234")
      }),
    )

    it.effect(
      "truncates stderr when maxErrorBytes is set",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.run(cmd("-e", "process.stderr.write('0123456789')"), { maxErrorBytes: 5 })
        expect(result.exitCode).toBe(0)
        expect(result.stdoutTruncated).toBe(false)
        expect(result.stderrTruncated).toBe(true)
        expect(result.stderr.length).toBe(5)
        expect(result.stderr.toString("utf8")).toBe("01234")
      }),
    )

    it.effect(
      "result includes command description",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.run(cmd("-e", "process.stdout.write('hi')"))
        expect(result.command).toBe(`${NODE} -e process.stdout.write('hi')`)
      }),
    )

    if (process.platform !== "win32") {
      // kilocode_change start
      it.live(
        "timeout cleans up the scoped child process",
        Effect.acquireUseRelease(
          Effect.promise(() => fs.mkdtemp(path.join(tmpdir(), "opencode-process-timeout-"))),
          (directory) => {
            const pid = path.join(directory, "pid")
            const ready = path.join(directory, "ready")
            const settled = path.join(directory, "settled")
            const script = markerScript(pid, ready, settled) // kilocode_change
            return Effect.gen(function* () {
              const svc = yield* AppProcess.Service
              const fiber = yield* svc.run(cmd("-e", script), { timeout: RUN_TIMEOUT }).pipe(Effect.forkChild)
              return yield* Effect.gen(function* () {
                expect(yield* awaitMarker(fiber, ready, "ready", READY_DEADLINE)).toMatch(/^\d+$/)
                const exit = yield* awaitRun(fiber)
                expect(Exit.isFailure(exit)).toBe(true)
                expect(yield* awaitMarker(fiber, settled, "settled")).toBe("settled")
              }).pipe(Effect.onExit(() => reapChild(fiber, pid, ready)))
            })
          },
          (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
        ),
        5_000,
      )

      it.live(
        "fiber interruption cleans up the scoped child process after readiness",
        Effect.acquireUseRelease(
          Effect.promise(() => fs.mkdtemp(path.join(tmpdir(), "opencode-process-interrupt-"))),
          (directory) => {
            const pid = path.join(directory, "pid")
            const ready = path.join(directory, "ready")
            const settled = path.join(directory, "settled")
            const script = markerScript(pid, ready, settled) // kilocode_change
            return Effect.gen(function* () {
              const svc = yield* AppProcess.Service
              const fiber = yield* svc.run(cmd("-e", script)).pipe(Effect.forkChild)
              return yield* Effect.gen(function* () {
                expect(yield* awaitMarker(fiber, ready, "ready")).toMatch(/^\d+$/)
                yield* stopFiber(fiber, "2 seconds")
                expect(yield* awaitMarker(fiber, settled, "settled")).toBe("settled")
              }).pipe(Effect.onExit(() => reapChild(fiber, pid, ready)))
            })
          },
          (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
        ),
        5_000,
      )
      // kilocode_change end

      // kilocode_change start
      it.live(
        "marker writer exposes the final path only once its content is complete",
        Effect.acquireUseRelease(
          Effect.promise(() => fs.mkdtemp(path.join(tmpdir(), "opencode-process-marker-writer-"))),
          (directory) => {
            const gate = (name: string): MarkerGate => ({
              opened: path.join(directory, `${name}.opened`),
              release: path.join(directory, `${name}.release`),
              pid: path.join(directory, `${name}.pid`),
            })
            const waitForOpened = (file: string) =>
              Effect.gen(function* () {
                while (true) {
                  if ((yield* readIfPresent(file)) !== undefined) return
                  yield* Effect.sleep("5 millis")
                }
              }).pipe(
                Effect.timeoutOrElse({
                  duration: MARKER_DEADLINE,
                  orElse: () =>
                    Effect.fail(new Error(`timed out after ${MARKER_DEADLINE} waiting for ${path.basename(file)}`)),
                }),
              )
            return Effect.gen(function* () {
              const svc = yield* AppProcess.Service
              const observe = (script: string, paused: MarkerGate, target: string) =>
                Effect.gen(function* () {
                  const fiber = yield* svc.run(cmd("-e", script)).pipe(Effect.forkChild)
                  return yield* Effect.gen(function* () {
                    const first = yield* Effect.raceFirst(
                      waitForOpened(paused.opened).pipe(Effect.as("opened" as const)),
                      Fiber.await(fiber).pipe(Effect.as("exited" as const)),
                    )
                    if (first === "exited") {
                      const exit = yield* awaitRun(fiber)
                      const exitCode = Exit.isSuccess(exit)
                        ? exit.value.exitCode
                        : Option.getOrElse(
                            Option.flatMap(Cause.findErrorOption(exit.cause), (error) =>
                              Option.fromNullishOr(error.exitCode),
                            ),
                            () => undefined,
                          )
                      return { status: "exited" as const, exitCode }
                    }
                    const pending = yield* readIfPresent(target)
                    yield* Effect.promise(() => fs.writeFile(paused.release, ""))
                    const exit = yield* awaitRun(fiber)
                    expect(Exit.isSuccess(exit)).toBe(true)
                    expect(yield* readIfPresent(target)).toBe("settled")
                    return { status: "opened" as const, pending }
                  }).pipe(Effect.onExit(() => reapChild(fiber, paused.pid)))
                })

              const base = path.join(directory, "base")
              const baseGate = gate("base")
              const baseScript = [
                "const fs=require('fs')",
                `fs.writeFileSync(${JSON.stringify(baseGate.pid)},String(process.pid))`,
                `const hold=()=>{fs.writeFileSync(${JSON.stringify(baseGate.opened)},'');while(!fs.existsSync(${JSON.stringify(baseGate.release)})){}}`,
                `const fd=fs.openSync(${JSON.stringify(base)},'w');hold();fs.writeSync(fd,'settled');fs.closeSync(fd)`,
              ].join(";")
              expect(yield* observe(baseScript, baseGate, base)).toEqual({ status: "opened", pending: "" })

              const fixed = path.join(directory, "fixed")
              const fixedGate = gate("fixed")
              const fixedScript = `${markerWriter(fixedGate)};fs.writeFileSync(${JSON.stringify(fixedGate.pid)},String(process.pid));publish(${JSON.stringify(fixed)},'settled')`
              expect(yield* observe(fixedScript, fixedGate, fixed)).toEqual({ status: "opened", pending: undefined })

              const early = path.join(directory, "early")
              expect(yield* observe("process.exit(2)", gate("early"), early)).toEqual({
                status: "exited",
                exitCode: 2,
              })
            })
          },
          (directory) => Effect.promise(() => fs.rm(directory, { recursive: true, force: true })),
        ),
        5_000,
      )
      // kilocode_change end
    }
  })

  describe("inherited platform methods", () => {
    it.effect(
      "string returns stdout as string",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const out = yield* svc.string(cmd("-e", "process.stdout.write('hi\\n')"))
        expect(out).toBe("hi\n")
      }),
    )

    it.effect(
      "lines returns the platform's array of lines",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const out = yield* svc.lines(cmd("-e", "process.stdout.write('a\\nb\\n')"))
        expect(Array.from(out)).toEqual(["a", "b"])
      }),
    )
  })

  describe("run with stdin option", () => {
    const echoStdin = "process.stdin.on('data', c => process.stdout.write(c))"

    it.effect(
      "feeds a string to stdin and returns it on stdout",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.run(cmd("-e", echoStdin), { stdin: "hello" })
        expect(result.exitCode).toBe(0)
        expect(result.stdout.toString("utf8")).toBe("hello")
      }),
    )

    it.effect(
      "feeds a Uint8Array to stdin",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const bytes = new TextEncoder().encode("bytes")
        const result = yield* svc.run(cmd("-e", echoStdin), { stdin: bytes })
        expect(result.exitCode).toBe(0)
        expect(result.stdout.toString("utf8")).toBe("bytes")
      }),
    )

    it.effect(
      "feeds a Stream of Uint8Array chunks to stdin",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const enc = new TextEncoder()
        const stream = Stream.fromIterable([enc.encode("one"), enc.encode("-two"), enc.encode("-three")])
        const result = yield* svc.run(cmd("-e", echoStdin), { stdin: stream })
        expect(result.exitCode).toBe(0)
        expect(result.stdout.toString("utf8")).toBe("one-two-three")
      }),
    )

    it.effect(
      "completes correctly with empty input",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.run(cmd("-e", echoStdin), { stdin: "" })
        expect(result.exitCode).toBe(0)
        expect(result.stdout.toString("utf8")).toBe("")
      }),
    )

    it.effect(
      "carries existing Command options like env",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const script =
          "process.stdout.write(process.env.FEED + ':'); process.stdin.on('data', c => process.stdout.write(c))"
        const command = ChildProcess.make(NODE, ["-e", script], { env: { FEED: "envset" }, extendEnv: true })
        const result = yield* svc.run(command, { stdin: "payload" })
        expect(result.exitCode).toBe(0)
        expect(result.stdout.toString("utf8")).toBe("envset:payload")
      }),
    )

    it.effect(
      "carries existing Command options like cwd",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const dir = realpathSync(tmpdir())
        const script =
          "process.stdout.write(process.cwd() + '|'); process.stdin.on('data', c => process.stdout.write(c))"
        const command = ChildProcess.make(NODE, ["-e", script], { cwd: dir })
        const result = yield* svc.run(command, { stdin: "ok" })
        expect(result.exitCode).toBe(0)
        const [cwd, stdin] = result.stdout.toString("utf8").split("|")
        expect(realpathSync(cwd)).toBe(dir)
        expect(stdin).toBe("ok")
      }),
    )
  })

  describe("runStream", () => {
    it.live(
      "emits lines incrementally and ends cleanly on exit 0",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc
          .runStream(cmd("-e", "console.log('one'); console.log('two'); console.log('three')"))
          .pipe(Stream.runCollect)
        expect(Array.from(result)).toEqual(["one", "two", "three"])
      }),
    )

    it.live(
      "okExitCodes determines whether a non-zero exit fails the stream",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const allowed = yield* svc
          .runStream(cmd("-e", "console.log('only'); process.exit(1)"), { okExitCodes: [0, 1] })
          .pipe(Stream.runCollect)
        expect(Array.from(allowed)).toEqual(["only"])
        const exit = yield* Effect.exit(
          svc
            .runStream(cmd("-e", "console.log('a'); process.exit(2)"), { okExitCodes: [0, 1] })
            .pipe(Stream.runCollect),
        )
        expect(Exit.isFailure(exit)).toBe(true)
        if (Exit.isFailure(exit)) {
          const reason = exit.cause.reasons[0]
          if (reason && reason._tag === "Fail") {
            expect(reason.error).toBeInstanceOf(AppProcess.AppProcessError)
          }
        }
      }),
    )

    it.live(
      "without okExitCodes, never fails on exit code",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const result = yield* svc.runStream(cmd("-e", "console.log('only'); process.exit(7)")).pipe(Stream.runCollect)
        expect(Array.from(result)).toEqual(["only"])
      }),
    )

    it.live(
      "AbortSignal interrupts the stream",
      Effect.gen(function* () {
        const svc = yield* AppProcess.Service
        const controller = new AbortController()
        controller.abort()
        const exit = yield* Effect.exit(
          svc
            .runStream(cmd("-e", "setInterval(() => {}, 60_000)"), { signal: controller.signal })
            .pipe(Stream.runCollect),
        )
        expect(Exit.isFailure(exit)).toBe(true)
      }),
    )
  })

  describe("spawn (inherited)", () => {
    it.live(
      "returns the platform ChildProcessHandle for advanced use",
      Effect.scoped(
        Effect.gen(function* () {
          const svc = yield* AppProcess.Service
          const handle = yield* svc.spawn(cmd("-e", "setInterval(() => {}, 1_000)"))
          expect(yield* handle.isRunning).toBe(true)
          yield* handle.kill()
        }),
      ),
    )
  })
})

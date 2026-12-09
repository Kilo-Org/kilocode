import { randomUUID } from "node:crypto"
import { dirname } from "node:path"
import { batchMutations, decorateFileSystem, enabled, ensureDirectory, prepare, prepareCommand } from "@kilocode/sandbox"
import { Environment } from "@opencode/core/environment/index"
import { PersistentPty } from "@opencode/core/persistent-pty"
import { Context, Effect, FileSystem, Layer, Option, PlatformError, Redacted } from "effect"
import { ChildProcess } from "effect/process"
import { make } from "effect/process/ChildProcessSpawner"

/**
 * Ties a shell launch to the sandboxed tool call that started it. The local spawner runs on a separate fiber, so
 * the `shell` `create.before` hook captures the tool call's context in a one-time token. Both launch paths consume
 * the token and remove it from the child's environment.
 */
export const marker = "KILO_SANDBOX_LAUNCH"

const launches = new Map<string, Context.Context<never>>()

/** Registers the current fiber's sandbox context for one spawn. Returns the token for {@link marker}. */
export const register = Effect.gen(function* () {
  const token = randomUUID()
  launches.set(token, yield* Effect.context<never>())
  return token
})

export function release(token: string) {
  launches.delete(token)
}

function take(token: string) {
  const context = launches.get(token)
  release(token)
  return context
}

function environment(options: ChildProcess.CommandOptions) {
  const env = options.extendEnv ? { ...process.env, ...options.env } : options.env
  // A command can carry redacted values; the confined launcher needs their plain text.
  return (
    env &&
    Object.fromEntries(
      Object.entries(env).map(([key, value]) => [key, Redacted.isRedacted(value) ? Redacted.value(value) : value]),
    )
  )
}

function denied(command: string, description: string) {
  return PlatformError.systemError({
    _tag: "PermissionDenied",
    module: "Sandbox",
    method: "spawn",
    pathOrDescriptor: command,
    description,
  })
}

function prepareSpawn(command: ChildProcess.Command) {
  return Effect.gen(function* () {
    if (command._tag !== "StandardCommand") {
      if (yield* enabled) return yield* Effect.fail(denied("pipeline", "Sandbox cannot confine a piped command"))
      return command
    }
    const env = environment(command.options)
    const token = env?.[marker]
    if (token === undefined) return yield* prepareCommand(command, command.options.cwd, env)
    const context = take(token)
    if (!context) return yield* Effect.fail(denied(command.command, "Unknown sandbox launch"))
    const { [marker]: _, ...rest } = env ?? {}
    return yield* prepareCommand(
      ChildProcess.make(command.command, command.args, { ...command.options, env: rest, extendEnv: false }),
      command.options.cwd,
      rest,
    ).pipe(Effect.provideContext(context))
  })
}

const node = Effect.promise(() => import("@effect/platform-node"))

function failed(path: string) {
  return (cause: unknown) => new Environment.Failed({ path, cause })
}

/** A spawner that prepares every command in the current fiber's sandbox profile before the base spawner runs it. */
export function confine(base: Pick<Environment.Interface["spawner"], "spawn">) {
  return make((command) => prepareSpawn(command).pipe(Effect.flatMap((next) => base.spawn(next))))
}

function decorateDaemon(base: PersistentPty.Interface): PersistentPty.Interface {
  return {
    ...base,
    createPipe: Effect.fnUntraced(function* (input) {
      const { [marker]: token, ...env } = input.env
      if (token === undefined) {
        if (yield* enabled) return yield* new PersistentPty.RequestError({ message: "Missing sandbox launch" })
        return yield* base.createPipe(input)
      }
      const context = launches.get(token)
      if (!context) return yield* new PersistentPty.RequestError({ message: "Unknown sandbox launch" })
      // On Linux --die-with-parent tracks the spawning thread. The daemon's per-request thread exits
      // after createPipe replies, even while the daemon is healthy. Leave the token for the confined
      // local spawner, whose parent lives for the duration of the command.
      if (process.platform === "linux" && (yield* enabled.pipe(Effect.provideContext(context))))
        return yield* new PersistentPty.UnavailableError({ message: "Bubblewrap requires a stable parent" })
      release(token)
      const launch = yield* prepare({
        command: input.program,
        args: input.args,
        cwd: input.cwd,
        environment: env,
      }).pipe(
        Effect.provideContext(context),
        Effect.mapError((error) => new PersistentPty.RequestError({ message: error.message })),
      )
      return yield* base
        .createPipe({
          ...input,
          program: launch.command,
          args: launch.args,
          cwd: launch.cwd ?? input.cwd,
          env: Object.fromEntries(
            Object.entries(launch.environment ?? {}).filter((entry): entry is [string, string] => entry[1] !== undefined),
          ),
        })
        .pipe(
          // An unavailable daemon did not accept the request; Shell falls back to the local, confining spawner.
          Effect.tapErrorTag("PersistentPty.UnavailableError", () => Effect.sync(() => launches.set(token, context))),
        )
    }, Effect.scoped),
  }
}

/** Use the already-configured process daemon so its startup options and handoff remain intact. */
export const shellDaemon = <A, E, R>(base: Layer.Layer<A, E, R>) =>
  Layer.unwrap(
    Effect.gen(function* () {
      // Shell.daemonNode supplies PersistentPty; mapLayer hides the types of its declared dependencies.
      const pty = yield* Effect.serviceOption(PersistentPty.Service)
      if (Option.isNone(pty)) return yield* Effect.die(new Error("Shell daemon requires the persistent PTY service"))
      return base.pipe(Layer.provide(Layer.succeed(PersistentPty.Service, decorateDaemon(pty.value))))
    }),
  )

function decorate(base: Environment.Interface): Environment.Interface {
  const spawner = confine(base.spawner)
  // Writes from a sandboxed tool call go through the sandbox mutation worker, which runs inside the profile. The Node
  // file system loads on the first confined write: importing it at module load costs every host start.
  const confined = <A, E>(
    path: string,
    fallback: Effect.Effect<A, E>,
    mutation: (fs: FileSystem.FileSystem) => Effect.Effect<A, PlatformError.PlatformError>,
  ) =>
    Effect.flatMap(enabled, (active): Effect.Effect<A, E | Environment.Failed> => {
      if (!active) return fallback
      return Effect.flatMap(node, ({ NodeFileSystem }) =>
        Effect.gen(function* () {
          const fs = decorateFileSystem(yield* FileSystem.FileSystem)
          return yield* batchMutations(mutation(fs))
        }).pipe(Effect.provide(NodeFileSystem.layer), Effect.mapError(failed(path))),
      )
    })
  const files: Environment.Files = {
    ...base.files,
    write: (path, bytes) =>
      confined(path, base.files.write(path, bytes), (fs) =>
        ensureDirectory(fs, dirname(path)).pipe(Effect.andThen(fs.writeFile(path, bytes))),
      ),
    remove: (path) =>
      confined(path, base.files.remove(path), (fs) => fs.remove(path, { recursive: true, force: true })),
    mkdir: (path) => confined(path, base.files.mkdir(path), (fs) => ensureDirectory(fs, path)),
    append: (path, bytes) =>
      confined(path, base.files.append(path, bytes), (fs) =>
        ensureDirectory(fs, dirname(path)).pipe(Effect.andThen(fs.writeFile(path, bytes, { flag: "a" }))),
      ),
    move: (from, to) =>
      Effect.flatMap(enabled, (active) => {
        if (!active) return base.files.move(from, to)
        return Effect.gen(function* () {
          yield* base.files.stat(from)
          const target = yield* base.files.stat(to).pipe(
            Effect.map((info) => (info.type === "directory" ? `${to}/${from.split("/").pop()}` : to)),
            Effect.catchTag("Environment.NotFound", () => Effect.succeed(to)),
          )
          yield* confined(from, Effect.void, (fs) => fs.rename(from, target))
        })
      }),
  }
  return { ...base, files, spawner }
}

/** Decorates the Location's Environment so that sandboxed tool calls spawn and write inside the sandbox. */
export const layer = <E, R>(base: Layer.Layer<Environment.Service, E, R>) =>
  Layer.effect(
    Environment.Service,
    Effect.gen(function* () {
      return decorate(yield* Environment.Service)
    }),
  ).pipe(Layer.provide(base))

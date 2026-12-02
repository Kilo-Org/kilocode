import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)

/** Runs a command and returns raw stdout, or undefined when it fails. */
export function runRaw(input: {
  readonly directory: string
  readonly path: string | undefined
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly timeout?: number
  readonly maxBuffer?: number
}) {
  return exec(input.command, [...input.args], {
    cwd: input.directory,
    timeout: input.timeout ?? 2000,
    maxBuffer: input.maxBuffer ?? 64 * 1024,
    env: { ...process.env, PATH: input.path, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
  })
    .then((result) => result.stdout)
    .catch(() => undefined)
}

/** Runs a command and returns trimmed stdout, or undefined when it fails. Metadata only: never route diffs through it. */
export function run(input: {
  readonly directory: string
  readonly path: string | undefined
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly timeout?: number
}) {
  return runRaw(input).then((stdout) => stdout?.trim())
}

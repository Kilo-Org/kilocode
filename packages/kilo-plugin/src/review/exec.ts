import { execFile } from "node:child_process"
import { promisify } from "node:util"

const exec = promisify(execFile)

/** Runs a bounded command. Stdout is trimmed unless requested otherwise. Never route diffs through it. */
export function run(input: {
  readonly directory: string
  readonly path: string | undefined
  readonly command: string
  readonly args: ReadonlyArray<string>
  readonly timeout?: number
  readonly trim?: boolean
}) {
  return exec(input.command, [...input.args], {
    cwd: input.directory,
    timeout: input.timeout ?? 2000,
    maxBuffer: 64 * 1024,
    env: { ...process.env, PATH: input.path, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
  })
    .then((result) => (input.trim === false ? result.stdout : result.stdout.trim()))
    .catch(() => undefined)
}

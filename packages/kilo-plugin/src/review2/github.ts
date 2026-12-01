import { Effect, Option, Schema } from "effect"
import { execFile } from "node:child_process"
import { promisify } from "node:util"

/**
 * i'm not sure if i should define this inline here, or what
 * leaving as an open TODO for myself - make sure that there's not
 * a shared primitive for this behavior later
 */
const run = (params: { directory: string; path?: string; command: string; args: string[]; timeout?: number }) => {
  const { directory: cwd, command, args, path: PATH } = params
  const timeout = params.timeout ?? 2000

  const exec = promisify(execFile)

  return exec(command, args, {
    cwd,
    timeout,
    // LLM generated this constant value, not sure what it's for
    maxBuffer: 64 * 1024,
    env: { ...process.env, PATH, GH_PROMPT_DISABLED: "1", GIT_TERMINAL_PROMPT: "0" },
  })
    .then((result) => result.stdout.trim())
    .catch(() => undefined)
}

const Auth = Schema.Struct({
  hosts: Schema.Record(Schema.String, Schema.Array(Schema.Struct({ state: Schema.String }))),
})

export const init = (directory: string, path = process.env.PATH) =>
  Effect.promise(async () => {
    const ghCommand = Bun.which("gh", { PATH: path })

    if (ghCommand === null) return { state: "binaryMissing" as const }

    const authJson = await run({
      directory,
      path,
      command: ghCommand,
      args: ["auth", "status", "--active", "--json", "hosts"],
      timeout: 3000,
    })

    const auth = Schema.decodeUnknownOption(Schema.fromJsonString(Auth))(authJson)
    if (Option.isNone(auth)) {
      return { state: "authUnverified" as const }
    }

    const accounts = Object.values(auth.value.hosts).flat()

    if (accounts.some((account) => account.state === "success") === false) {
      return { state: "unauthenticated" as const }
    }

    // placeholder for: an object full of fns that call the `gh` bin
    // also is it just me or is it bizzarroland that we're using the `gh` bin??
    // is this normal? really feel like we should be using a gh dep from npm
    const gh = {}

    return { gh, state: "authenticated" as const, accounts }
  })

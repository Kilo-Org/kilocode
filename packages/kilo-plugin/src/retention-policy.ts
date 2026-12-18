import { KiloConfigPolicy } from "@opencode/core/kilocode/config/policy"
import { KiloConfigFiles } from "@opencode/util/kilocode/config/files"
import { Effect, Option, Schema } from "effect"
import { parse, type ParseError } from "jsonc-parser"
import path from "node:path"

const decode = Schema.decodeUnknownOption(Schema.Struct({ retention: KiloConfigPolicy.Info.fields.retention }))
type Policy = NonNullable<KiloConfigPolicy.Info["retention"]>

// A Location's cached settings can outlive consent, including when file watching is disabled.
export function readRetentionConfig(globalDirectory: string) {
  return Effect.tryPromise(async (): Promise<Policy> => {
    const policy: Policy = {}
    for (const name of KiloConfigFiles.names) {
      const text = await Bun.file(path.join(globalDirectory, name))
        .text()
        .catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return undefined
          throw error
        })
      if (text === undefined) continue
      const errors: ParseError[] = []
      const document = decode(parse(text, errors, { allowTrailingComma: true }))
      if (errors.length || Option.isNone(document)) return {}
      Object.assign(policy, document.value.retention)
    }
    return policy
  }).pipe(Effect.orElseSucceed((): Policy => ({})))
}

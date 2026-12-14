import { Spec } from "@opencode/cli/framework/spec"
import { Flag } from "effect/cli"

// Hidden: `import v1` only refuses and points to `kilo migrate` (./v1). Its old flags still parse, so a caller that
// passes them (VS Code's startup offer) gets that message instead of a usage error.
export const ImportCommand = Spec.make("import", {
  hidden: true,
  commands: [
    Spec.make("v1", {
      hidden: true,
      params: {
        from: Flag.String("from").pipe(Flag.optional),
        since: Flag.String("since").pipe(Flag.optional),
        config: Flag.Boolean("config").pipe(Flag.withDefault(false)),
      },
    }),
  ],
})

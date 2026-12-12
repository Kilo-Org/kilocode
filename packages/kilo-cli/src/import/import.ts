import { Spec } from "@opencode/cli/framework/spec"
import { Flag } from "effect/cli"

export const ImportCommand = Spec.make("import", {
  description: "Import data from an earlier Kilo installation",
  commands: [
    Spec.make("v1", {
      description:
        "Import the sessions of a Kilo v1 store into the Kilo v2 session store. A new store gets the v1 store; an existing one gets the v1 sessions it does not have yet. The v1 store is only read and stays as it is.",
      params: {
        from: Flag.String("from").pipe(
          Flag.withDescription(
            "Kilo v1 kilo.db file or its data directory (default: kilo.db in the Kilo data directory)",
          ),
          Flag.optional,
        ),
        since: Flag.String("since").pipe(
          Flag.withDescription(
            "Import only the sessions updated since this time, plus their parent and child sessions: a duration such as 14d, 2w or 36h, or a date such as 2026-10-27 (default: the full store)",
          ),
          Flag.optional,
        ),
        config: Flag.Boolean("config").pipe(
          Flag.withDescription(
            "Also copy the Kilo v1 global config (kilo.json, skills, agents, commands, modes, rules, AGENTS.md) into the Kilo config directory, without overwriting existing files. Kilo v2 shares the v1 config directory and reads it in place, so this copies nothing there",
          ),
          Flag.withDefault(false),
        ),
      },
    }),
  ],
})

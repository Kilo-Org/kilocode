import { Server, Standalone } from "@opencode/cli/commands/commands"
import { Spec } from "@opencode/cli/framework/spec"
import { Flag } from "effect/cli"
import { MigrateCopy } from "@kilocode/kilo-i18n/migration"

export const MigrateCommand = Spec.make("migrate", {
  description: MigrateCopy.text("cli.migrate.description"),
  globalFlags: [Standalone, Server],
  params: {
    sessions: Flag.String("sessions").pipe(
      Flag.withDescription(MigrateCopy.text("cli.migrate.flag.sessions")),
      Flag.optional,
    ),
    backup: Flag.Boolean("backup").pipe(
      Flag.withDescription(MigrateCopy.text("cli.migrate.flag.backup")),
      Flag.optional,
    ),
    yes: Flag.Boolean("yes").pipe(
      Flag.withAlias("y"),
      Flag.withDescription(MigrateCopy.text("cli.migrate.flag.yes")),
      Flag.withDefault(false),
    ),
  },
})

import type { Argv, ArgumentsCamelCase, CommandModule } from "yargs"

type Load<T, U> = () => Promise<CommandModule<T, U>>
// Commands registered through `lazy`, kept so completion can find the one
// command whose builder it actually needs (see waitForLazyCommands).
const pending: Array<{ names: string[]; load: () => Promise<void> }> = []
let selected = false

// Shell completion re-invokes the CLI on every Tab press, so it must stay on
// the fast path: no bootstrap work and no importing every command module.
export function completion() {
  return process.argv.includes("--get-yargs-completions")
}

function build<T, U>(command: CommandModule<T, U>, args: Argv<T>) {
  if (!command.builder) return args as unknown as Argv<U>
  if (typeof command.builder === "function") return command.builder(args)
  return args.options(command.builder) as unknown as Argv<U>
}

// The command word being completed, if any. The shell script passes the
// words as typed, program name first (`kilo auth ""`); direct invocation may
// omit the program name (`auth ""`), so only drop the first word when it is
// not a known command. A partial word (`kilo au`) matches nothing, which is
// fine: top-level completion only needs the names on the lazy wrappers.
function target() {
  const at = process.argv.indexOf("--get-yargs-completions")
  if (at === -1) return undefined
  const words = process.argv.slice(at + 1)
  const names = new Set(pending.flatMap((item) => item.names))
  const first = words.at(0)
  const rest = first && !first.startsWith("-") && !names.has(first) ? words.slice(1) : words
  let skip = false
  for (const word of rest) {
    if (skip) skip = false
    else if (word === "--log-level") skip = true
    else if (!word.startsWith("-")) return word
  }
  return undefined
}

export async function waitForLazyCommands() {
  if (!completion()) return
  // yargs invokes builders synchronously during completion, so the selected
  // command must be loaded before parsing for its options/subcommands to be
  // offered. Loading every command instead made each Tab press import the
  // whole CLI (#17034); the other wrappers already carry their names.
  const word = target()
  if (!word) return
  await pending.find((item) => item.names.includes(word))?.load()
}

export function hasLazyCommandSelection() {
  return selected
}

export function resetLazyCommandSelection() {
  selected = false
}

export function markLazyCommandSelection() {
  selected = true
}

export function lazy<T = {}, U = {}>(input: {
  command: string | readonly string[]
  aliases?: string | readonly string[]
  describe?: string | false
  load: Load<T, U>
}): CommandModule<T, U> {
  const state: { command?: CommandModule<T, U>; task?: Promise<CommandModule<T, U>> } = {}
  const load = () => (state.task ??= input.load())
  const names = [
    ...(typeof input.command === "string" ? [input.command] : input.command).map(
      (command) => command.split(" ").at(0) ?? command,
    ),
    ...(typeof input.aliases === "string" ? [input.aliases] : (input.aliases ?? [])),
  ]
  pending.push({
    names,
    load: () =>
      load()
        .then((command) => {
          state.command = command
        })
        .catch(() => undefined),
  })
  return {
    command: input.command,
    aliases: input.aliases,
    describe: input.describe,
    builder: ((args: Argv<T>) => {
      markLazyCommandSelection()
      if (state.command) return build(state.command, args)
      return load().then((command) => build(command, args))
    }) as never,
    async handler(args: ArgumentsCamelCase<U>) {
      const command = await load()
      await command.handler(args)
    },
  }
}

export const AcpCommand = lazy({
  command: "acp",
  describe: "start ACP (Agent Client Protocol) server",
  load: async () => (await import("@/cli/cmd/acp")).AcpCommand,
})

export const AttachCommand = lazy({
  command: "attach <url>",
  describe: "attach to a running kilo server",
  load: async () => (await import("@/cli/cmd/attach")).AttachCommand,
})

export const RunCommand = lazy({
  command: "run [message..]",
  describe: "run kilo with a message",
  load: async () => (await import("@/cli/cmd/run")).RunCommand,
})

export const GenerateCommand = lazy({
  command: "generate",
  load: async () => (await import("@/cli/cmd/generate")).GenerateCommand,
})

export const McpCommand = lazy({
  command: "mcp",
  describe: "manage MCP (Model Context Protocol) servers",
  load: async () => (await import("@/cli/cmd/mcp")).McpCommand,
})

export const DebugCommand = lazy({
  command: "debug",
  describe: "debugging and troubleshooting tools",
  load: async () => (await import("@/cli/cmd/debug")).DebugCommand,
})

export const ProvidersCommand = lazy({
  command: "auth",
  aliases: ["providers"],
  describe: "manage AI providers and credentials",
  load: async () => (await import("@/cli/cmd/providers")).ProvidersCommand,
})

export const AgentCommand = lazy({
  command: "agent",
  describe: "manage agents",
  load: async () => (await import("@/cli/cmd/agent")).AgentCommand,
})

export const UpgradeCommand = lazy({
  command: "upgrade [target]",
  describe: "upgrade kilo to the latest or a specific version",
  load: async () => (await import("@/cli/cmd/upgrade")).UpgradeCommand,
})

export const UninstallCommand = lazy({
  command: "uninstall",
  describe: "uninstall kilo and remove all related files",
  load: async () => (await import("@/cli/cmd/uninstall")).UninstallCommand,
})

export const ServeCommand = lazy({
  command: "serve",
  describe: "starts a headless kilo server",
  load: async () => (await import("@/cli/cmd/serve")).ServeCommand,
})

export const ModelsCommand = lazy({
  command: "models [provider]",
  describe: "list all available models",
  load: async () => (await import("@/cli/cmd/models")).ModelsCommand,
})

export const StatsCommand = lazy({
  command: "stats",
  describe: "show token usage and cost statistics",
  load: async () => (await import("@/cli/cmd/stats")).StatsCommand,
})

export const ExportCommand = lazy({
  command: "export [sessionID]",
  describe: "export session data as JSON",
  load: async () => (await import("@/cli/cmd/export")).ExportCommand,
})

export const ImportCommand = lazy({
  command: "import <file>",
  describe: "import session data from JSON file or URL",
  load: async () => (await import("@/cli/cmd/import")).ImportCommand,
})

export const SessionCommand = lazy({
  command: "session",
  describe: "manage sessions",
  load: async () => (await import("@/cli/cmd/session")).SessionCommand,
})

export const GithubCommand = lazy({
  command: "github",
  describe: "manage GitHub agent",
  load: async () => (await import("@/cli/cmd/github")).GithubCommand,
})

export const PrCommand = lazy({
  command: "pr",
  describe: "manage pull requests",
  load: async () => (await import("@/cli/cmd/pr")).PrCommand,
})

export const PluginCommand = lazy({
  command: "plugin <module>",
  aliases: ["plug"],
  describe: "install plugin and update config",
  load: async () => (await import("@/cli/cmd/plug")).PluginCommand,
})

export const DbCommand = lazy({
  command: "db",
  describe: "database tools",
  load: async () => (await import("@/cli/cmd/db")).DbCommand,
})

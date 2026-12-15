import { describe, expect, test } from "bun:test"
import yargs from "yargs"
import { hasLazyCommandSelection, lazy, waitForLazyCommands } from "../../../src/kilocode/cli/lazy-commands"

describe("lazy CLI command", () => {
  test("loads once after command selection", async () => {
    const calls: string[] = []
    const command = lazy({
      command: "sample",
      describe: "sample command",
      async load() {
        calls.push("load")
        return {
          command: "sample",
          describe: "sample command",
          builder: (args) => args.option("value", { type: "string", demandOption: true }),
          handler: (args) => {
            calls.push(String(args.value))
          },
        }
      },
    })
    const cli = yargs([]).exitProcess(false).command(command)

    expect(calls).toEqual([])
    await cli.parseAsync(["sample", "--value", "ready"])
    expect(calls).toEqual(["load", "ready"])
    expect(hasLazyCommandSelection()).toBe(true)
  })

  test("preserves builder validation", async () => {
    const command = lazy({
      command: "sample",
      describe: "sample command",
      async load() {
        return {
          command: "sample",
          describe: "sample command",
          builder: (args) => args.option("value", { type: "string", demandOption: true }),
          handler() {},
        }
      },
    })

    await expect(yargs([]).exitProcess(false).command(command).parseAsync(["sample"])).rejects.toThrow(
      "Missing required argument: value",
    )
  })

  test("completion preloads only the selected command", async () => {
    const calls: string[] = []
    const make = (name: string, aliases?: string[]) =>
      lazy({
        command: name,
        aliases,
        describe: name,
        async load() {
          calls.push(name)
          return { command: name, describe: name, handler() {} }
        },
      })
    make("alpha")
    make("beta")
    make("delta", ["d"])

    const size = process.argv.length
    const complete = async (...words: string[]) => {
      process.argv.length = size
      process.argv.push("--get-yargs-completions", ...words)
      await waitForLazyCommands()
    }
    try {
      // Shell script form: program name first, then the command being completed.
      await complete("kilo", "alpha", "")
      expect(calls).toEqual(["alpha"])

      // Top-level completion needs only the wrapper names, so nothing loads.
      await complete("kilo", "")
      expect(calls).toEqual(["alpha"])

      // Direct invocation without the program name, via an alias.
      await complete("d", "")
      expect(calls).toEqual(["alpha", "delta"])

      // A global --log-level value is not the command word, even when the
      // value happens to match a command name.
      await complete("kilo", "--log-level", "alpha", "beta", "")
      expect(calls).toEqual(["alpha", "delta", "beta"])

      // --log-level with no command after it stays top-level.
      await complete("kilo", "--log-level", "DEBUG", "")
      expect(calls).toEqual(["alpha", "delta", "beta"])
    } finally {
      process.argv.length = size
    }
  })
})

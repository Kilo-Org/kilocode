import { arch, platform, release, tmpdir } from "node:os"
import { chmod, mkdtemp, mkdir, rm } from "node:fs/promises"
import { join } from "node:path"
import { describe, test, expect, beforeEach, spyOn } from "bun:test"
import { Client } from "../client.js"
import { Conda } from "../conda.js"
import { Identity } from "../identity.js"
import { TelemetryEvent } from "../events.js"
import { Telemetry } from "../telemetry.js"

describe("Identity", () => {
  beforeEach(() => {
    Identity.reset()
  })

  test("getDistinctId returns 'unknown' when no machineId or userId set", () => {
    expect(Identity.getDistinctId()).toBe("unknown")
  })

  test("reset clears userId and organizationId", () => {
    Identity.setOrganizationId("org-123")
    expect(Identity.getOrganizationId()).toBe("org-123")

    Identity.reset()
    expect(Identity.getOrganizationId()).toBeNull()
    expect(Identity.getUserId()).toBeNull()
  })

  test("setOrganizationId sets and gets organization ID", () => {
    Identity.setOrganizationId("org-456")
    expect(Identity.getOrganizationId()).toBe("org-456")

    Identity.setOrganizationId(null)
    expect(Identity.getOrganizationId()).toBeNull()
  })
})

describe("TelemetryEvent", () => {
  test("CLI lifecycle events are defined", () => {
    expect(TelemetryEvent.CLI_START).toBeDefined()
    expect(TelemetryEvent.CLI_EXIT).toBeDefined()
  })

  test("session events are defined", () => {
    expect(TelemetryEvent.SESSION_START).toBeDefined()
    expect(TelemetryEvent.SESSION_END).toBeDefined()
    expect(TelemetryEvent.SESSION_MESSAGE).toBeDefined()
  })

  test("LLM events are defined", () => {
    expect(TelemetryEvent.LLM_COMPLETION).toBeDefined()
  })

  test("feature events are defined", () => {
    expect(TelemetryEvent.COMMAND_USED).toBeDefined()
    expect(TelemetryEvent.TOOL_USED).toBeDefined()
    expect(TelemetryEvent.AGENT_USED).toBeDefined()
    expect(TelemetryEvent.SUGGESTION_SHOWN).toBeDefined()
    expect(TelemetryEvent.SUGGESTION_ACCEPTED).toBeDefined()
  })

  test("indexing events are defined", () => {
    expect(TelemetryEvent.INDEXING_STARTED).toBeDefined()
    expect(TelemetryEvent.INDEXING_COMPLETED).toBeDefined()
    expect(TelemetryEvent.INDEXING_FILE_COUNT).toBeDefined()
    expect(TelemetryEvent.INDEXING_BATCH_RETRY).toBeDefined()
    expect(TelemetryEvent.INDEXING_ERROR).toBeDefined()
  })

  test("auth events are defined", () => {
    expect(TelemetryEvent.AUTH_SUCCESS).toBeDefined()
    expect(TelemetryEvent.AUTH_LOGOUT).toBeDefined()
  })

  test("MCP events are defined", () => {
    expect(TelemetryEvent.MCP_SERVER_CONNECTED).toBeDefined()
    expect(TelemetryEvent.MCP_SERVER_ERROR).toBeDefined()
    // Reporting models select these names; renaming them breaks dashboards.
    const names: string[] = Object.values(TelemetryEvent)
    expect(names).toContain("MCP Auth Started")
    expect(names).toContain("MCP Auth Completed")
    // The editors sent these names before the CLI owned them; existing reports select them.
    expect(names).toContain("Marketplace Item Installed")
    expect(names).toContain("Marketplace Item Removed")
  })

  test("share events are defined", () => {
    expect(TelemetryEvent.SHARE_CREATED).toBeDefined()
    expect(TelemetryEvent.SHARE_DELETED).toBeDefined()
  })

  test("error event is defined", () => {
    expect(TelemetryEvent.ERROR).toBeDefined()
  })
})

describe("Telemetry", () => {
  test("skips identity updates when disabled", async () => {
    const enabled = spyOn(Client, "isEnabled").mockReturnValue(false)
    const update = spyOn(Identity, "updateFromKiloAuth").mockResolvedValue()

    try {
      await Telemetry.updateIdentity("token")
      expect(update).not.toHaveBeenCalled()
    } finally {
      enabled.mockRestore()
      update.mockRestore()
    }
  })

  test("includes host OS properties", () => {
    const capture = spyOn(Client, "capture").mockReturnValue(true)

    Telemetry.track(TelemetryEvent.CLI_START)

    expect(capture).toHaveBeenCalledWith(
      TelemetryEvent.CLI_START,
      expect.objectContaining({
        os_name: platform(),
        os_version: release(),
        os_arch: arch(),
      }),
    )
    capture.mockRestore()
  })

  test("ignores a forwarded conda client ID", () => {
    const capture = spyOn(Client, "capture").mockReturnValue(true)
    try {
      Telemetry.track(TelemetryEvent.CLI_START, { aauClientToken: "supplied" })
      expect(capture.mock.calls[0]?.[1]).not.toHaveProperty("aauClientToken")
    } finally {
      capture.mockRestore()
    }
  })

  test("indexing helpers are exposed", () => {
    expect(typeof Telemetry.trackIndexingStarted).toBe("function")
    expect(typeof Telemetry.trackIndexingCompleted).toBe("function")
    expect(typeof Telemetry.trackIndexingFileCount).toBe("function")
    expect(typeof Telemetry.trackIndexingBatchRetry).toBe("function")
    expect(typeof Telemetry.trackIndexingError).toBe("function")
  })

  test("suggestion helper is exposed", () => {
    expect(typeof Telemetry.trackSuggestionShown).toBe("function")
    expect(typeof Telemetry.trackSuggestionAccepted).toBe("function")
  })

  test("trackToolUsed sends Tool Used event with tool name and sessionId", () => {
    const capture = spyOn(Client, "capture").mockReturnValue(true)
    const scope = { ...Telemetry.neutral }

    try {
      Telemetry.trackToolUsed("chart", "session-123", scope)
      expect(capture).toHaveBeenCalledWith(
        TelemetryEvent.TOOL_USED,
        expect.objectContaining({ tool: "chart", sessionId: "session-123" }),
        scope,
      )
    } finally {
      capture.mockRestore()
    }
  })
})

const shell = process.platform === "win32" ? test.skip : test

shell("uses conda's effective client ID in events", async () => {
  const root = await mkdtemp(join(tmpdir(), "kilo-aau-"))
  const home = process.env.HOME
  const exe = process.env.CONDA_EXE
  const token = "abcdefghijklmnopqrstuv"
  const conda = join(root, "conda")
  const capture = spyOn(Client, "capture").mockReturnValue(true)
  const machine = spyOn(Identity, "getMachineId").mockResolvedValue(undefined)

  try {
    await mkdir(join(root, ".conda"))
    await Bun.write(join(root, ".conda", "aau_token"), token)
    await Bun.write(conda, `#!/bin/sh\nprintf '%s\\n' '{"user_agent":"conda/26.1 c/${token}"}'\n`)
    await chmod(conda, 0o755)
    process.env.HOME = root
    process.env.CONDA_EXE = conda

    const signals = ["SIGTERM", "SIGINT", "SIGHUP"] as const
    const listeners = signals.map((signal) => process.listeners(signal))
    expect(await Conda.clientToken()).toBe(token)
    expect(signals.map((signal) => process.listeners(signal))).toEqual(listeners)

    // Conda does not answer until the gate file exists, so init only resolves here if it does not wait.
    const gate = join(root, "gate")
    await Bun.write(
      conda,
      `#!/bin/sh\nwhile [ ! -f '${gate}' ]; do sleep 0.01; done\nprintf '%s\\n' '{"user_agent":"conda/26.1 c/${token}"}'\n`,
    )
    await Telemetry.init({ dataPath: root, version: "test", enabled: true })
    Telemetry.trackCliStart()
    expect(capture.mock.calls.at(-1)?.at(1)).not.toHaveProperty("aauClientToken")

    await Bun.write(gate, "")
    while (!JSON.stringify(capture.mock.calls.at(-1)).includes(token)) {
      await Bun.sleep(10)
      Telemetry.trackCliStart()
    }

    await Bun.write(conda, "#!/bin/sh\nprintf '%s\\n' '{\"user_agent\":\"conda/26.1\"}'\n")
    expect(await Conda.clientToken()).toBeUndefined()

    Telemetry.setEnabled(false)
    capture.mockClear()
    Telemetry.trackCliStart()
    expect(capture).toHaveBeenCalledTimes(1)
    expect(capture.mock.calls.at(0)?.at(1)).not.toHaveProperty("aauClientToken")
  } finally {
    // Clear conda properties while the client is still active; shutdown alone
    // leaves them behind for tests that run later in randomized order.
    Telemetry.setEnabled(false)
    capture.mockRestore()
    machine.mockRestore()
    await Client.shutdown()
    if (home === undefined) delete process.env.HOME
    else process.env.HOME = home
    if (exe === undefined) delete process.env.CONDA_EXE
    else process.env.CONDA_EXE = exe
    await rm(root, { recursive: true, force: true })
  }
})

shell.each(["exit", "SIGTERM", "SIGINT", "SIGHUP", "handled SIGTERM"])("stops pending conda on %s", async (mode) => {
  const root = await mkdtemp(join(tmpdir(), "kilo-aau-"))
  const conda = join(root, "conda")
  const file = join(root, "pid")
  const code = `
    import { Conda } from ${JSON.stringify(join(import.meta.dir, "..", "conda.ts"))}
    const mode = ${JSON.stringify(mode)}
    if (mode === "handled SIGTERM") process.once("SIGTERM", () => process.exit(42))
    setTimeout(() => process.exit(1), 3000)
    void Conda.clientToken()
    while (!(await Bun.file(${JSON.stringify(file)}).text().catch(() => ""))) await Bun.sleep(10)
    if (mode === "exit") process.exit(0)
    process.kill(process.pid, mode === "handled SIGTERM" ? "SIGTERM" : mode)
  `
  const running = (pid: number) => {
    try {
      return process.kill(pid, 0)
    } catch {
      return false
    }
  }

  let pid = 0

  try {
    await mkdir(join(root, ".conda"))
    await Bun.write(join(root, ".conda", "aau_token"), "abcdefghijklmnopqrstuv")
    await Bun.write(conda, `#!/bin/sh\necho $$ > '${file}'\nexec sleep 25\n`)
    await chmod(conda, 0o755)

    const parent = Bun.spawn([process.execPath, "-e", code], {
      env: { ...process.env, HOME: root, CONDA_EXE: conda },
      stdout: "ignore",
      stderr: "inherit",
    })
    const status = await parent.exited
    pid = Number(await Bun.file(file).text())
    expect(pid).toBeGreaterThan(0)
    if (mode === "exit") expect(status).toBe(0)
    else if (mode === "handled SIGTERM") expect(status).toBe(42)
    else expect(parent.signalCode).toBe(mode)
    for (let i = 0; i < 100 && running(pid); i++) await Bun.sleep(10)
    expect(running(pid)).toBe(false)
  } finally {
    if (pid && running(pid)) process.kill(pid)
    await rm(root, { recursive: true, force: true })
  }
})

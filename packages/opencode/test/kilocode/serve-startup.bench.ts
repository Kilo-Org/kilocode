import { expect, test } from "bun:test"
import fs from "node:fs/promises"
import path from "node:path"
import { TestCli } from "../../script/kilocode/test-cli"
import { tmpdir } from "../fixture/fixture"

const root = path.resolve(import.meta.dir, "../..")

async function measure(entry: string, telemetry: boolean, conda: boolean) {
  await using dir = await tmpdir()
  const home = dir.path
  const exe = path.join(home, "conda")
  const log = path.join(home, "invoked")
  if (conda) {
    await Bun.write(path.join(home, ".conda", "aau_token"), "fixture")
    await fs.writeFile(exe, '#!/bin/sh\necho "$@" > "$HOME/invoked"\nsleep 1\necho "{}"\n', { mode: 0o755 })
  }
  // Exercise actual telemetry initialization, but never send events from the benchmark.
  const preload = path.join(home, "offline.js")
  await Bun.write(preload, "globalThis.fetch = async () => new Response(null, {status: 204})")
  const env = {
    PATH: "/usr/bin:/bin",
    HOME: home,
    XDG_CONFIG_HOME: path.join(home, "config"),
    XDG_DATA_HOME: path.join(home, "data"),
    XDG_CACHE_HOME: path.join(home, "cache"),
    XDG_STATE_HOME: path.join(home, "state"),
    CONDA_EXE: exe,
    KILO_TELEMETRY_LEVEL: telemetry ? "on" : "off",
    KILO_DISABLE_MODELS_FETCH: "1",
    KILO_DISABLE_AUTOUPDATE: "1",
    KILO_DISABLE_PROJECT_CONFIG: "1",
    KILO_CONFIG_CONTENT: "{}",
    KILO_AUTH_CONTENT: "{}",
    KILO_DB: ":memory:",
    KILO_PURE: "1",
    KILO_SERVER_PASSWORD: "test",
  }
  const start = performance.now()
  const proc = Bun.spawn(
    [process.execPath, "--preload", preload, entry, "serve", "--hostname", "127.0.0.1", "--port", "0"],
    {
      cwd: home,
      env,
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
    },
  )
  const errors = new Response(proc.stderr).text()
  const timeout = setTimeout(() => proc.kill("SIGKILL"), 30_000)
  const decoder = new TextDecoder()
  let output = ""
  try {
    for await (const chunk of proc.stdout) {
      output += decoder.decode(chunk, { stream: true })
      if (/kilo server listening on http:\/\/127\.0\.0\.1:\d+/.test(output)) return performance.now() - start
    }
    throw new Error(`No listener within 30s: ${output}\n${await errors}`)
  } finally {
    if (proc.exitCode === null) proc.kill("SIGKILL")
    await proc.exited
    clearTimeout(timeout)
    await errors
    if (conda && telemetry) expect((await Bun.file(log).text()).trim()).toBe("info --json --offline")
    else expect(await Bun.file(log).exists()).toBe(false)
  }
}

// The controlled Conda executable is a POSIX shell script.
test.skipIf(process.platform === "win32")(
  "measure fresh serve processes up to the listening signal",
  async () => {
    const entry = process.env[TestCli.ENV] ?? (await TestCli.build(root))
    const cases = [
      { telemetry: false, conda: false },
      { telemetry: true, conda: false },
      { telemetry: false, conda: true },
      { telemetry: true, conda: true },
    ].map((item) => ({ ...item, samples: [] as number[] }))
    for (let i = 0; i < 4; i++) {
      for (const item of cases) item.samples.push(Math.round(await measure(entry, item.telemetry, item.conda)))
    }
    const results = cases.map(({ telemetry, conda, samples }) => {
      const median =
        samples
          .slice(1)
          .toSorted((a, b) => a - b)
          .at(1) ?? Infinity
      // Bootstrap on an unloaded machine is ~1.5 s. Allow 1 s of runner noise
      // and the deliberate 1 s fixture delay while Conda lookup is synchronous.
      const baseline = 1500 + (telemetry && conda ? 1000 : 0)
      return { telemetry, conda, samples, median, baseline, budget: baseline + 1000 }
    })
    const report = { platform: process.platform, arch: process.arch, bun: Bun.version, results }
    console.log(JSON.stringify(report))
    await Bun.write(path.join(root, ".artifacts/unit/serve-startup.json"), JSON.stringify(report, null, 2))
    for (const item of results) {
      if (item.median <= item.budget) continue
      console.warn(
        `::warning title=Slow kilo serve::telemetry=${item.telemetry} conda=${item.conda} median=${item.median}ms budget=${item.budget}ms`,
      )
    }
  },
  120_000,
)

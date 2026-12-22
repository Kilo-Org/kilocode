import { expect, test } from "bun:test"
import path from "path"
import { KiloConfigFiles } from "../../src/kilocode/config/files.js"

test("Kilo reads and writes the kilo names", () => {
  expect(KiloConfigFiles.names).toEqual(["kilo.json", "kilo.jsonc"])
  expect(KiloConfigFiles.directoryFiles).toEqual(["kilo.jsonc", "kilo.json"])
  expect(KiloConfigFiles.directories).toEqual([".kilo"])
  expect(KiloConfigFiles.newFile).toBe("kilo.json")
  expect(KiloConfigFiles.managedFiles).toEqual(["kilo.jsonc", "kilo.json"])
  expect(KiloConfigFiles.writeCandidates("/repo", false)).toEqual([
    path.join("/repo", ".kilo", "kilo.json"),
    path.join("/repo", ".kilo", "kilo.jsonc"),
    path.join("/repo", "kilo.jsonc"),
    path.join("/repo", "kilo.json"),
  ])
  expect(KiloConfigFiles.writeCandidates("/global", true)).toEqual([
    path.join("/global", "kilo.jsonc"),
    path.join("/global", "kilo.json"),
  ])
})

test("the names don't depend on the environment", async () => {
  const module = JSON.stringify(path.join(import.meta.dir, "../../src/kilocode/config/files.ts"))
  const child = Bun.spawn(
    [process.execPath, "-e", `const { KiloConfigFiles: f } = await import(${module}); process.stdout.write(f.newFile)`],
    { env: { ...process.env, KILO_USE_RELEASE_CONFIG: "0" }, stdout: "pipe", stderr: "pipe" },
  )
  const [stdout, stderr, code] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  expect(code, stderr).toBe(0)
  expect(stdout).toBe("kilo.json")
}, 30_000)

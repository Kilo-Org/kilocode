import { $ } from "bun"
import { lstatSync } from "node:fs"
import { mkdtemp, realpath, rm } from "node:fs/promises"
import { createRequire } from "node:module"
import { tmpdir } from "node:os"
import path from "node:path"
import { digest } from "../../../../script/kilocode/sbom/artifact"

export namespace NpmPublish {
  const attempts = 3
  const base = 10_000
  const jitter = 5_000

  export async function registry<T>(name: string, version: string, read: (file: string) => Promise<T>) {
    const dir = await mkdtemp(path.join(tmpdir(), "kilo-npm-"))
    try {
      const spec = `${name}@${version}`
      const cache = path.join(dir, "cache")
      const packed = await $`npm pack ${spec} --pack-destination ${dir} --cache ${cache} --json --ignore-scripts --fetch-retries=0`
        .quiet()
        .nothrow()
      if (packed.exitCode !== 0) return undefined
      const result: unknown = packed.json()
      const filename: unknown = Array.isArray(result) && result.length === 1 ? result[0]?.filename : undefined
      if (typeof filename !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._+-]*\.tgz$/.test(filename)) {
        throw new Error(`npm pack returned an invalid filename for ${spec}`)
      }
      return await read(path.join(dir, filename))
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  }

  export async function verifyExecutable(tarball: string, executable: string, spec: string) {
    const launcher = Bun.which(process.platform === "win32" ? "node.exe" : "npm")
    if (!launcher) throw new Error("npm is required to verify the registry executable")
    const executablePath = await realpath(launcher)
    const cli =
      process.platform === "win32"
        ? path.join(path.dirname(executablePath), "node_modules", "npm", "bin", "npm-cli.js")
        : executablePath
    // Use npm's unpacker so duplicate members and links behave as they do at install time.
    const pacote: { extract(file: string, dest: string, options: { offline: true; cache: string }): Promise<unknown> } =
      createRequire(cli)("pacote")
    const dir = await mkdtemp(path.join(await realpath(tmpdir()), "kilo-npm-extract-"))
    try {
      const unpacked = path.join(dir, "package")
      await pacote.extract(path.resolve(tarball), unpacked, { offline: true, cache: path.join(dir, "cache") })
      const binary = path.join(unpacked, "bin", "kilo")
      if (
        !lstatSync(binary, { throwIfNoEntry: false })?.isFile() ||
        (await realpath(binary)) !== binary ||
        (await digest(binary)) !== (await digest(executable))
      ) {
        throw new Error(`Registry executable for ${spec} does not match the signed build`)
      }
    } finally {
      await rm(dir, { force: true, recursive: true })
    }
  }

  export async function retry(input: {
    name: string
    version: string
    run: () => Promise<unknown>
    sha256: string
    registryDigest: () => Promise<string | undefined>
    sleep?: (ms: number) => Promise<void>
  }) {
    for (let attempt = 1; attempt <= attempts; attempt++) {
      try {
        await input.run()
        return
      } catch (err) {
        const actual = await input.registryDigest()
        if (actual !== undefined) {
          if (actual !== input.sha256) {
            throw new Error(`Registry tarball for ${input.name}@${input.version} differs from the staged tarball`, {
              cause: err,
            })
          }
          console.log(`published ${input.name}@${input.version} despite a failed npm publish command`)
          return
        }
        if (attempt === attempts) throw err

        const delay = attempt * base + Math.floor(Math.random() * jitter)
        console.warn(
          `npm publish ${input.name}@${input.version} failed (attempt ${attempt}/${attempts}), retrying in ${delay / 1000}s`,
        )
        await (input.sleep ?? Bun.sleep)(delay)
      }
    }
  }
}

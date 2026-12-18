import { createHash } from "node:crypto"
import { basename } from "node:path"
import { Artifact } from "../../../script/kilocode/sbom/index"

async function list(file: string) {
  const proc = Bun.spawn(["unzip", "-Z1", file], { stdout: "pipe", stderr: "pipe", windowsHide: true })
  const [code, stdout, stderr] = await Promise.all([
    proc.exited,
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
  ])
  if (code !== 0) throw new Error(`Could not list ${basename(file)}: ${stderr.trim() || `unzip exited ${code}`}`)
  return stdout.split(/\r?\n/).filter(Boolean)
}

async function digest(file: string, entry: string) {
  const proc = Bun.spawn(["unzip", "-p", file, entry], { stdout: "pipe", stderr: "pipe", windowsHide: true })
  const hash = createHash("sha256")
  const error = new Response(proc.stderr).text()
  for await (const chunk of proc.stdout) hash.update(chunk)
  const [code, stderr] = await Promise.all([proc.exited, error])
  if (code !== 0)
    throw new Error(`Could not read ${entry} from ${basename(file)}: ${stderr.trim() || `unzip exited ${code}`}`)
  return hash.digest("hex")
}

export async function verify(input: { file: string; binary: string; entry: string }) {
  const count = (await list(input.file)).filter((entry) => entry === input.entry).length
  if (count !== 1) {
    throw new Error(`${basename(input.file)} must contain exactly one ${input.entry}; found ${count}`)
  }

  const [expected, actual] = await Promise.all([Artifact.digest(input.binary), digest(input.file, input.entry)])
  if (actual !== expected) {
    throw new Error(`${basename(input.file)} embeds ${input.entry} with SHA-256 ${actual}; expected ${expected}`)
  }
  return actual
}

import { expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"

const script = join(import.meta.dir, "../fixture/uts-transport-probe.ts")

async function run(args: string[], env: NodeJS.ProcessEnv) {
  const child = Bun.spawn([process.execPath, script, ...args], {
    env: { PATH: process.env.PATH, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [status, output, diagnostic] = await Promise.all([
    child.exited,
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
  ])
  expect(status).toBe(0)
  return { output, diagnostic }
}

test("does not emit a managed issuer form or bearer in Bun curl traces", async () => {
  const { output, diagnostic } = await run(["trace"], { BUN_CONFIG_VERBOSE_FETCH: "curl" })
  expect(output).toContain("scoped bearer delivered")
  expect(output).toContain("worker refused")
  expect(output).toContain("worker again delivered")
  expect(output).toContain("web delivered")
  expect(output).toContain("exchanges 4 hosted deliveries 3")
  expect(/refresh_token=|authorization: Bearer|DPoP:/i.test(diagnostic)).toBe(false)
})

test.skipIf(!Bun.which("openssl"))(
  "rejects untrusted managed HTTPS despite the legacy TLS opt-out and keeps extra CAs",
  async () => {
    const root = await mkdtemp(join(tmpdir(), "kilo-uts-tls-"))
    try {
      const key = join(root, "key")
      const cert = join(root, "cert")
      const made = Bun.spawnSync(
        [
          "openssl",
          "req",
          "-x509",
          "-newkey",
          "rsa:2048",
          "-nodes",
          "-subj",
          "/CN=127.0.0.1",
          "-addext",
          "subjectAltName=IP:127.0.0.1",
          "-keyout",
          key,
          "-out",
          cert,
        ],
        { stdout: "ignore", stderr: "ignore" },
      )
      expect(made.exitCode).toBe(0)
      const env = { NODE_TLS_REJECT_UNAUTHORIZED: "0" }
      const rejected = await run(["tls", root], env)
      expect(rejected.output).toContain("legacy 200")
      expect(rejected.output).toContain("managed certificate refused")
      expect(rejected.output).toContain("worker refused")
      expect(rejected.output).toContain("web refused")
      expect(rejected.output).toContain("exchanges 4 hosted deliveries 0")
      const trusted = await run(["tls", root], { ...env, NODE_EXTRA_CA_CERTS: cert })
      expect(trusted.output).toContain("managed scoped bearer delivered")
      expect(trusted.output).toContain("worker again delivered")
      expect(trusted.output).toContain("web delivered")
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  },
)

import { expect, test } from "bun:test"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"

const install = resolve(import.meta.dir, "../../install")
const bash = Bun.which("bash")
const skip = process.platform !== "linux" || bash === null

// Stands in for curl so the test never reaches the network. It serves a fixture archive,
// generates the checksum manifest from that archive, and can corrupt or omit the digest.
const curl = `#!/usr/bin/env bash
set -uo pipefail
out=""
status=0
url=""
while [ $# -gt 0 ]; do
  case "$1" in
    -o) out="$2"; shift 2 ;;
    -w) status=1; shift 2 ;;
    -sI) shift ;;
    -*) shift ;;
    *) url="$1"; shift ;;
  esac
done
case "$url" in
  */releases/tag/*) [ "$status" = 1 ] && printf 200; exit 0 ;;
  *kilo-cli-SHA256SUMS)
    if [ "\${FAKE_MANIFEST:-valid}" = "404" ]; then [ "$status" = 1 ] && printf 404; exit 0; fi
    name=$(cat "$FAKE_STATE/name")
    if command -v sha256sum >/dev/null 2>&1; then
      digest=$(sha256sum "$FAKE_ARCHIVE" | awk '{print $1}')
    else
      digest=$(shasum -a 256 "$FAKE_ARCHIVE" | awk '{print $1}')
    fi
    case "\${FAKE_MANIFEST:-valid}" in
      invalid) digest=$(printf '%064d' 0) ;;
      missing) name="other.tar.gz" ;;
    esac
    printf '%s  %s\\n' "$digest" "$name" > "$out"
    [ "$status" = 1 ] && printf 200
    exit 0 ;;
  *.tar.gz|*.zip)
    cp "$FAKE_ARCHIVE" "$out"
    basename "$url" > "$FAKE_STATE/name"
    exit 0 ;;
esac
exit 1
`

const output = (run: ReturnType<typeof Bun.spawnSync>) => run.stdout.toString() + run.stderr.toString()

test.skipIf(skip)(
  "install verifies the release archive checksum before extracting it",
  () => {
    const root = mkdtempSync(join(tmpdir(), "kilo-install-"))
    try {
      const bin = join(root, "bin")
      const tmp = join(root, "tmp")
      const state = join(root, "state")
      const home = join(root, "home")
      const src = join(root, "src")
      const archive = join(root, "archive.tar.gz")
      for (const dir of [bin, tmp, state, home, src]) mkdirSync(dir, { recursive: true })

      writeFileSync(join(bin, "kilo"), "#!/bin/sh\necho 0.0.0\n")
      chmodSync(join(bin, "kilo"), 0o755)
      writeFileSync(join(bin, "curl"), curl)
      chmodSync(join(bin, "curl"), 0o755)
      writeFileSync(join(src, "kilo"), "#!/bin/sh\necho 9.9.9\n")
      chmodSync(join(src, "kilo"), 0o755)
      const tar = Bun.spawnSync(["tar", "-czf", archive, "-C", src, "kilo"])
      expect(tar.exitCode).toBe(0)

      const run = (manifest: string) => {
        rmSync(home, { recursive: true, force: true })
        mkdirSync(home, { recursive: true })
        return Bun.spawnSync([bash!, install, "--version", "9.9.9", "--no-modify-path"], {
          env: {
            PATH: `${bin}:${process.env.PATH ?? "/usr/bin:/bin"}`,
            HOME: home,
            TMPDIR: tmp,
            FAKE_ARCHIVE: archive,
            FAKE_STATE: state,
            FAKE_MANIFEST: manifest,
          },
        })
      }

      const valid = run("valid")
      expect(valid.exitCode).toBe(0)
      expect(output(valid)).toContain("Verified")
      expect(existsSync(join(home, ".kilo/bin/kilo"))).toBe(true)

      const invalid = run("invalid")
      expect(invalid.exitCode).not.toBe(0)
      expect(output(invalid)).toContain("SHA-256 mismatch")
      expect(existsSync(join(home, ".kilo/bin/kilo"))).toBe(false)

      const missing = run("missing")
      expect(missing.exitCode).not.toBe(0)
      expect(output(missing)).toContain("has no digest")

      const legacy = run("404")
      expect(legacy.exitCode).toBe(0)
      expect(output(legacy)).toContain("skipping verification")
    } finally {
      rmSync(root, { recursive: true, force: true })
    }
  },
  30_000,
)

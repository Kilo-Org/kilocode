// kilocode_change - new file
// Runs .github/actions/sts-github-app-token/sts-github-app-token.sh with stand-in `curl` and
// `sleep` commands. Checks request encoding, token masking, output shape, retries, refusals,
// input validation, and that neither the OIDC token nor the installation token appears in argv.
import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

const ACTION_DIR = path.resolve(import.meta.dir, "../../.github/actions/sts-github-app-token")
const SCRIPT = path.join(ACTION_DIR, "sts-github-app-token.sh")
const OIDC_TOKEN = ["stand-in-header", "stand-in-payload", "stand-in-signature"].join(".")
const APP_TOKEN = "ghs_standInInstallationToken0123456789"
const EXPIRES_AT = "2026-12-04T13:00:00Z"

const STUB_CURL = `#!/usr/bin/env bash
dir="$STUB_DIR"
output="" headers="" bodyfile=""
printf '%s\\n' "$*" >>"$dir/argv.log"
while (($#)); do
  case $1 in
    --output) output=$2; shift ;;
    --dump-header) headers=$2; shift ;;
    --data-binary) bodyfile=\${2#@}; shift ;;
  esac
  shift
done
config=$(cat)
printf '%s\\n' "$config" >>"$dir/configs.log"
if [[ $config == *'/v1/ci/github-app-token"'* ]]; then
  n=$(($(cat "$dir/sts.count" 2>/dev/null || echo 0) + 1))
  echo "$n" >"$dir/sts.count"
  if [[ -n $bodyfile && -f $bodyfile ]]; then
    cp "$bodyfile" "$dir/request.$n.json"
  fi
  prefix="$dir/sts.$n"
  [[ -f $prefix.status ]] || prefix="$dir/sts"
else
  n=$(($(cat "$dir/oidc.count" 2>/dev/null || echo 0) + 1))
  echo "$n" >"$dir/oidc.count"
  prefix="$dir/oidc.$n"
  [[ -f $prefix.status ]] || prefix="$dir/oidc.1"
fi
if [[ -f $prefix.exit ]]; then exit "$(cat "$prefix.exit")"; fi
[[ -z $output ]] || cp "$prefix.body" "$output"
if [[ -n $headers ]]; then cp "$prefix.headers" "$headers" 2>/dev/null || : >"$headers"; fi
printf '%s' "$(cat "$prefix.status")"
`

const STUB_SLEEP = `#!/usr/bin/env bash
printf '%s\\n' "$1" >>"$STUB_DIR/sleeps.log"
`

type Answer = { status?: number; body?: unknown; headers?: string; exit?: number }

function run(
  options: {
    sts?: Answer[]
    oidc?: Answer[]
    inputs?: Record<string, string>
  } = {},
) {
  const {
    sts = [{ status: 200, body: { status: "ok", token: APP_TOKEN, expiresAt: EXPIRES_AT } }],
    oidc = [{ status: 200, body: { value: OIDC_TOKEN } }],
    inputs = {},
  } = options
  const dir = mkdtempSync(path.join(tmpdir(), "sts-app-token-test-"))
  try {
    const stubs = path.join(dir, "bin")
    mkdirSync(stubs, { recursive: true })
    writeFileSync(path.join(stubs, "curl"), STUB_CURL)
    writeFileSync(path.join(stubs, "sleep"), STUB_SLEEP)
    chmodSync(path.join(stubs, "curl"), 0o755)
    chmodSync(path.join(stubs, "sleep"), 0o755)
    oidc.forEach((answer, index) => {
      const prefix = path.join(dir, `oidc.${index + 1}`)
      writeFileSync(`${prefix}.status`, String(answer.status ?? "000"))
      writeFileSync(`${prefix}.body`, typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body ?? {}))
      if (answer.exit !== undefined) writeFileSync(`${prefix}.exit`, String(answer.exit))
    })
    sts.forEach((answer, index) => {
      const prefix = path.join(dir, `sts.${index + 1}`)
      writeFileSync(`${prefix}.status`, String(answer.status ?? "000"))
      writeFileSync(`${prefix}.body`, typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body ?? {}))
      if (answer.headers !== undefined) writeFileSync(`${prefix}.headers`, answer.headers)
      if (answer.exit !== undefined) writeFileSync(`${prefix}.exit`, String(answer.exit))
    })
    const output = path.join(dir, "github-output")
    writeFileSync(output, "")
    const result = spawnSync("bash", [SCRIPT], {
      encoding: "utf8",
      env: {
        PATH: `${stubs}:${process.env.PATH}`,
        STUB_DIR: dir,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: output,
        GITHUB_ACTION_PATH: ACTION_DIR,
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example.test/token?api-version=2.0",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token-value",
        INPUT_REPOSITORIES: "Kilo-Org/kilocode",
        INPUT_PERMISSIONS: "contents: write\npull_requests: write\n",
        INPUT_STS_URL: "https://sts.kilo-sts.dev",
        ...inputs,
      },
    })
    const read = (name: string) => (existsSync(path.join(dir, name)) ? readFileSync(path.join(dir, name), "utf8") : "")
    return {
      status: result.status,
      stdout: result.stdout,
      stderr: result.stderr,
      output: read("github-output"),
      argv: read("argv.log"),
      request1: read("request.1.json"),
      sleeps: read("sleeps.log").split("\n").filter(Boolean),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

describe("sts-github-app-token", () => {
  test("mints a scoped token, masks secrets and encodes the JSON request", () => {
    const result = run({
      inputs: {
        INPUT_REPOSITORIES: "Kilo-Org/kilocode, Kilo-Org/homebrew-tap",
        INPUT_PERMISSIONS: "contents: write\nmetadata: read\n",
      },
    })
    expect(result.status).toBe(0)
    expect(JSON.parse(result.request1)).toEqual({
      repositories: ["Kilo-Org/kilocode", "Kilo-Org/homebrew-tap"],
      permissions: { contents: "write", metadata: "read" },
    })
    expect(result.stdout).toContain(`::add-mask::${OIDC_TOKEN}`)
    expect(result.stdout).toContain(`::add-mask::${APP_TOKEN}`)
    expect(result.output).toMatch(new RegExp(`token<<ghadelimiter_[0-9a-f]{32}\\n${APP_TOKEN}\\nghadelimiter_[0-9a-f]{32}\\n`))
    expect(result.output).toMatch(new RegExp(`expires-at<<ghadelimiter_[0-9a-f]{32}\\n${EXPIRES_AT}\\nghadelimiter_[0-9a-f]{32}\\n`))
    expect(result.argv).not.toContain(OIDC_TOKEN)
    expect(result.argv).not.toContain(APP_TOKEN)
    expect(result.argv).not.toContain("request-token-value")
  })

  test("retries STS 503 with capped retryAfterSeconds and Retry-After", () => {
    const result = run({
      sts: [
        { status: 503, body: { status: "unavailable", retryAfterSeconds: 90 } },
        { status: 503, body: { status: "unavailable" }, headers: "Retry-After: 7\r\n" },
        { status: 200, body: { status: "ok", token: APP_TOKEN, expiresAt: EXPIRES_AT } },
      ],
    })
    expect(result.status).toBe(0)
    expect(result.sleeps).toEqual(["60", "7"])
  })

  test("fails immediately on 403/429 without leaking body text", () => {
    const result = run({
      sts: [{ status: 403, body: { status: "denied", reason: "request_exceeds_grant", secret: "nope" } }],
    })
    expect(result.status).toBe(1)
    expect(result.sleeps).toEqual([])
    expect(result.output).toBe("")
    expect(result.stdout).toContain("HTTP 403 (denied request_exceeds_grant)")
    expect(result.stdout).not.toContain("nope")
  })

  test("refuses invalid inputs before calling curl", () => {
    for (const inputs of [
      { INPUT_STS_URL: "https://evil.example" },
      { INPUT_REPOSITORIES: "kilocode" },
      { INPUT_REPOSITORIES: "Kilo-Org/kilocode, kilo-org/kilocode" },
      { INPUT_PERMISSIONS: "metadata: write" },
      { INPUT_PERMISSIONS: "contents: admin" },
    ]) {
      const result = run({ inputs })
      expect(result.status).toBe(1)
      expect(result.argv).toBe("")
    }
  })
})

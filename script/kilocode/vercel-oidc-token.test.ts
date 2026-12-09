// kilocode_change - new file
// Runs .github/actions/vercel-oidc-token/vercel-oidc-token.sh with a stand-in `curl` command. The
// stand-in answers the GitHub OIDC request and the Vercel exchange from files, records its argv,
// the header file and the content of any `name@file` request field, so a test can prove neither
// token reaches argv. `raw` writes bytes verbatim, which lets a test answer with a body no JSON
// parser accepts.
import { expect, test } from "bun:test"
import { spawnSync } from "node:child_process"
import { chmodSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { fileURLToPath } from "node:url"

const actionPath = fileURLToPath(new URL("../../.github/actions/vercel-oidc-token/", import.meta.url))
// A JWT-shaped stand-in: three base64url segments.
const OIDC_TOKEN = ["stand-in-header", "stand-in-payload", "stand-in-signature"].join(".")
const ACCESS_TOKEN = "vca_vercel-access-token-0123456789"
const POLICY_ID = "pol_3fbd6516-2427-4c5e-ba46-e43664562c71"
// A value that must never be printed, whatever the response shape.
const MARKER = "response-body-marker-0123456789"

const STUB_CURL = `#!/usr/bin/env bash
dir="$STUB_DIR"
output=""
printf '%s\\n' "$*" >>"$dir/argv.log"
args=("$@")
for ((i = 0; i < \${#args[@]}; i++)); do
  case \${args[i]} in
    --output) output=\${args[i + 1]} ;;
    -H)
      header=\${args[i + 1]}
      case $header in
        @*) cat "\${header#@}" >"$dir/headers.log" ;;
      esac
      ;;
    --data-urlencode)
      value=\${args[i + 1]}
      case $value in
        subject_token@*) cat "\${value#subject_token@}" >"$dir/subject.log" ;;
      esac
      ;;
  esac
done
case "$*" in
  *api.vercel.com/login/oauth/token*) prefix="$dir/exchange" ;;
  *) prefix="$dir/oidc" ;;
esac
if [[ -f $prefix.exit ]]; then exit "$(cat "$prefix.exit")"; fi
[[ -z $output ]] || cp "$prefix.body" "$output"
printf '%s' "$(cat "$prefix.status")"
`

type Answer = {
  status?: number
  body?: unknown
  raw?: string
  exit?: number
}

type RunResult = {
  status: number | null
  stdout: string
  stderr: string
  output: string
  githubEnv: string
  argv: string
  subject: string
  headers: string
}

function run({
  oidc,
  exchange,
  inputs = {},
  trace = false,
}: {
  oidc?: Answer
  exchange?: Answer
  inputs?: Record<string, string>
  trace?: boolean
} = {}): RunResult {
  const dir = mkdtempSync(join(tmpdir(), "vercel-oidc-token-test-"))
  try {
    const stubs = join(dir, "bin")
    spawnSync("mkdir", ["-p", stubs])
    writeFileSync(join(stubs, "curl"), STUB_CURL)
    chmodSync(join(stubs, "curl"), 0o755)
    const answer = (prefix: string, value: Answer) => {
      writeFileSync(`${prefix}.status`, String(value.status ?? 200))
      writeFileSync(`${prefix}.body`, value.raw ?? JSON.stringify(value.body ?? {}))
      if (value.exit !== undefined) writeFileSync(`${prefix}.exit`, String(value.exit))
    }
    answer(join(dir, "oidc"), { body: { value: OIDC_TOKEN }, ...oidc })
    answer(join(dir, "exchange"), {
      body: { access_token: ACCESS_TOKEN, token_type: "Bearer" },
      ...exchange,
    })
    const output = join(dir, "github-output")
    writeFileSync(output, "")
    const condition = join(dir, "github-env")
    writeFileSync(condition, "")
    const script = join(actionPath, "vercel-oidc-token.sh")
    const result = spawnSync("bash", trace ? ["-x", script] : [script], {
      encoding: "utf8",
      env: {
        PATH: `${stubs}:${process.env.PATH}`,
        STUB_DIR: dir,
        RUNNER_TEMP: dir,
        GITHUB_OUTPUT: output,
        GITHUB_ENV: condition,
        ACTIONS_ID_TOKEN_REQUEST_URL: "https://token.actions.example.test/token?api-version=2.0",
        ACTIONS_ID_TOKEN_REQUEST_TOKEN: "request-token-value",
        INPUT_POLICY_ID: POLICY_ID,
        INPUT_TEAM_ID: "team_ItxRShuUkJaEd9GmXMEEgunb",
        INPUT_AUDIENCE: "https://github.com/Kilo-Org",
        ...inputs,
      },
    })
    const read = (name: string) => (existsSync(join(dir, name)) ? readFileSync(join(dir, name), "utf8") : "")
    return {
      status: result.status,
      stdout: result.stdout ?? "",
      stderr: result.stderr ?? "",
      output: read("github-output"),
      githubEnv: read("github-env"),
      argv: read("argv.log"),
      subject: read("subject.log"),
      headers: read("headers.log"),
    }
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
}

function assertNoLeak(result: RunResult, secrets = [OIDC_TOKEN, ACCESS_TOKEN, MARKER]) {
  // `::add-mask::` lines are the sanctioned place a token may appear; everything else must not.
  for (const stream of [result.stdout, result.stderr]) {
    const sanitized = stream
      .split("\n")
      .filter((line) => !line.startsWith("::add-mask::"))
      .join("\n")
    for (const secret of secrets) expect(sanitized).not.toContain(secret)
  }
}

test("masks the exchanged token and sets it as the only output", () => {
  const result = run()
  expect(result.status).toBe(0)
  // The only thing on stdout is the two mask commands: no other line carries a token.
  expect(result.stdout).toBe(`::add-mask::${OIDC_TOKEN}\n::add-mask::${ACCESS_TOKEN}\n`)
  expect(result.output).toMatch(new RegExp(`^token<<(ghadelimiter_[0-9a-f]{32})\n${ACCESS_TOKEN}\n\\1\n$`))
  expect(result.githubEnv).toBe("")
})

test("masks the GitHub and Vercel tokens before writing the output", () => {
  // The trace names the commands in execution order: the GitHub subject token is masked, then the
  // Vercel token, then the output write. A write that came first would publish a value no mask
  // covers yet.
  const result = run({ trace: true })
  expect(result.status).toBe(0)
  const masks = [...result.stderr.matchAll(/::add-mask::/g)].map((match) => match.index ?? -1)
  expect(masks.length).toBeGreaterThanOrEqual(2)
  const write = result.stderr.indexOf("token<<")
  expect(write).toBeGreaterThanOrEqual(0)
  expect(masks[0]).toBeLessThan(masks[1])
  expect(masks[1]).toBeLessThan(write)
})

test("requests the policy audience and performs the RFC 8693 exchange", () => {
  const result = run()
  expect(result.status).toBe(0)
  // The request token rides in a header file, never in argv.
  expect(result.headers).toBe("Authorization: Bearer request-token-value\n")
  expect(result.argv).not.toContain("request-token-value")
  // curl encodes the whole audience; a hand-encoded value would not match a custom audience.
  expect(result.argv).toMatch(/-G\b/)
  expect(result.argv).toMatch(/--data-urlencode audience=https:\/\/github\.com\/Kilo-Org\b/)
  expect(result.argv).not.toContain("audience=https%3A")
  for (const field of [
    "grant_type=urn:ietf:params:oauth:grant-type:token-exchange",
    "client_id=cl_HYyOPBNtFMfHhaUn9L4QPfTZz6TP47bp",
    "subject_token_type=urn:ietf:params:oauth:token-type:id_token",
    "requested_token_type=urn:ietf:params:oauth:token-type:access_token",
    "team_id_or_slug=team_ItxRShuUkJaEd9GmXMEEgunb",
    `policy_id=${POLICY_ID}`,
  ]) {
    expect(result.argv).toContain(field)
  }
  expect(result.argv).toMatch(/--url https:\/\/api\.vercel\.com\/login\/oauth\/token/)
  // Every request is pinned to https with a bounded size and time, and reads no .curlrc.
  for (const line of result.argv.trim().split("\n")) expect(line.startsWith("-q ")).toBe(true)
  expect(result.argv).toContain("--proto =https")
  expect(result.argv).toContain("--max-filesize 65536")
  expect(result.argv).toContain("--max-time 30")
  // The exchange is a form POST to the token endpoint with no Authorization header.
  const exchangeLine = result.argv.split("\n").find((line) => line.includes("https://api.vercel.com/login/oauth/token"))
  expect(exchangeLine).toBeDefined()
  expect(exchangeLine).not.toMatch(/Authorization|--get|--head|-G\b/)
  // The subject token reaches curl as a file, never as an argv element.
  expect(result.argv).toMatch(/--data-urlencode subject_token@\S+/)
  expect(result.argv).not.toContain(OIDC_TOKEN)
  expect(result.subject).toBe(OIDC_TOKEN)
})

test("pins the exchange endpoint against an environment override", () => {
  // A configurable endpoint would let a caller redirect the subject token; the URL is fixed.
  const result = run({ inputs: { VERCEL_OIDC_EXCHANGE_URL: "https://evil.example.test/token" } })
  expect(result.status).toBe(0)
  expect(result.argv).toContain("--url https://api.vercel.com/login/oauth/token")
  expect(result.argv).not.toContain("evil.example.test")
})

test("accepts a lowercase bearer token type", () => {
  const result = run({
    exchange: { body: { access_token: ACCESS_TOKEN, token_type: "bearer" } },
  })
  expect(result.status).toBe(0)
  expect(result.stdout).toBe(`::add-mask::${OIDC_TOKEN}\n::add-mask::${ACCESS_TOKEN}\n`)
})

test("requires a Bearer token_type", () => {
  for (const body of [
    { access_token: ACCESS_TOKEN },
    { access_token: ACCESS_TOKEN, token_type: "mac" },
    { access_token: ACCESS_TOKEN, token_type: 42 },
  ]) {
    const result = run({ exchange: { body } })
    expect(result.status).not.toBe(0)
    expect(result.output).toBe("")
    expect(result.stdout).toMatch(/returned no Bearer token_type/)
    assertNoLeak(result)
  }
})

test("rejects a token that masking cannot preserve", () => {
  for (const token of ["vca_good%0Abad", "vca_good\nbad", "vca good"]) {
    const result = run({ exchange: { body: { access_token: token, token_type: "Bearer" } } })
    expect(result.status).not.toBe(0)
    expect(result.output).toBe("")
    expect(result.stdout).toMatch(/returned no usable access token/)
    assertNoLeak(result, [OIDC_TOKEN, MARKER, token])
  }
})

test("rejects a terminal newline in the access token", () => {
  // `$` matches before a trailing newline; only an absolute end rejects it, so the masked value
  // and the written value cannot disagree.
  const result = run({
    exchange: { body: { access_token: `${ACCESS_TOKEN}\n`, token_type: "Bearer" } },
  })
  expect(result.status).not.toBe(0)
  expect(result.output).toBe("")
  expect(result.stdout).toMatch(/returned no usable access token/)
  assertNoLeak(result)
})

test("rejects a terminal newline in the GitHub OIDC token", () => {
  const result = run({ oidc: { body: { value: `${OIDC_TOKEN}\n` } } })
  expect(result.status).not.toBe(0)
  expect(result.output).toBe("")
  expect(result.stdout).toMatch(/GitHub OIDC response holds no token/)
  assertNoLeak(result)
})

test("refuses a response that is not exactly one JSON object", () => {
  for (const raw of [
    `{"access_token":"${MARKER}"`,
    `{"access_token":"${MARKER}","token_type":"Bearer"}{"access_token":"${MARKER}"}`,
    `[]`,
    ``,
  ]) {
    const result = run({ exchange: { raw } })
    expect(result.status).not.toBe(0)
    expect(result.output).toBe("")
    expect(result.stdout).toMatch(/did not return one JSON object/)
    assertNoLeak(result)
  }
})

test("refuses a malformed GitHub OIDC body without printing it", () => {
  for (const raw of [`<html>${MARKER}</html>`, `{"value":`, `{"value":[]}`]) {
    const result = run({ oidc: { raw } })
    expect(result.status).not.toBe(0)
    expect(result.output).toBe("")
    expect(result.stdout).toMatch(/GitHub OIDC response holds no token/)
    assertNoLeak(result, [OIDC_TOKEN, MARKER])
  }
})

test("refuses to exchange without the GitHub OIDC token source", () => {
  for (const inputs of [{ ACTIONS_ID_TOKEN_REQUEST_TOKEN: "" }, { ACTIONS_ID_TOKEN_REQUEST_URL: "" }]) {
    const result = run({ inputs })
    expect(result.status).not.toBe(0)
    expect(result.output).toBe("")
    expect(result.stdout).toMatch(/no GitHub OIDC token available/)
    expect(result.argv).toBe("")
  }
})

test("refuses a malformed policy id before any request", () => {
  for (const policy of ["pol_x", "pol_bad_policy_id", "", "3fbd6516-2427-4c5e"]) {
    const result = run({ inputs: { INPUT_POLICY_ID: policy } })
    expect(result.status).not.toBe(0)
    expect(result.stdout).toMatch(/input policy-id is not a Vercel OIDC policy id/)
    expect(result.argv).toBe("")
  }
})

test("refuses a malformed team id before any request", () => {
  for (const team of ["", "team_", "kilocode", "team_Itx RShu"]) {
    const result = run({ inputs: { INPUT_TEAM_ID: team } })
    expect(result.status).not.toBe(0)
    expect(result.stdout).toMatch(/input team-id is not a Vercel team id/)
    expect(result.argv).toBe("")
  }
})

test("refuses an audience that is not an https URL before any request", () => {
  for (const audience of ["", "http://github.com/Kilo-Org", "https://github.com/Kilo Org"]) {
    const result = run({ inputs: { INPUT_AUDIENCE: audience } })
    expect(result.status).not.toBe(0)
    expect(result.stdout).toMatch(/input audience is not an https URL/)
    expect(result.argv).toBe("")
  }
})

test("refuses an OIDC request URL that is not https", () => {
  const result = run({
    inputs: { ACTIONS_ID_TOKEN_REQUEST_URL: "http://token.actions.example.test/token" },
  })
  expect(result.status).not.toBe(0)
  expect(result.stdout).toMatch(/ACTIONS_ID_TOKEN_REQUEST_URL is not an https URL/)
  expect(result.argv).toBe("")
})

test("refuses a malformed OIDC request token", () => {
  for (const token of ["has space", "quote'", "paren)"]) {
    const result = run({ inputs: { ACTIONS_ID_TOKEN_REQUEST_TOKEN: token } })
    expect(result.status).not.toBe(0)
    expect(result.stdout).toMatch(/ACTIONS_ID_TOKEN_REQUEST_TOKEN has an unexpected format/)
    expect(result.argv).toBe("")
  }
})

test("refuses to run without GITHUB_OUTPUT", () => {
  const result = run({ inputs: { GITHUB_OUTPUT: "/nonexistent/github-output" } })
  expect(result.status).not.toBe(0)
  expect(result.stdout).toMatch(/GITHUB_OUTPUT is not set/)
  expect(result.argv).toBe("")
})

test("reports the exchange status only, never the response or the subject token", () => {
  const result = run({
    exchange: { status: 401, body: { error: "invalid_grant", echo: MARKER } },
  })
  expect(result.status).not.toBe(0)
  expect(result.output).toBe("")
  expect(result.stdout).toMatch(/Vercel token exchange returned HTTP 401/)
  expect(result.stdout).not.toMatch(/invalid_grant|echo/)
  assertNoLeak(result)
})

test("fails closed when the GitHub OIDC request cannot reach GitHub", () => {
  const result = run({ oidc: { exit: 7 } })
  expect(result.status).not.toBe(0)
  expect(result.stdout).toMatch(/GitHub OIDC token request failed \(curl exit 7\)/)
  expect(result.output).toBe("")
  assertNoLeak(result)
})

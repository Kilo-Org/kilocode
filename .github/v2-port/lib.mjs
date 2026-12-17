// kilocode_change - new file

/**
 * Shared helpers for the v2-port tracker scripts. Dependency-free (Node 20+
 * global fetch) so the workflow does not rely on runner images shipping the
 * gh CLI.
 */

import fs from "node:fs"

// Test hook: DOCS_SYNC_API_BASE points the API at a local stub server. The workflow
// never sets it — only selftests do.
const API = process.env.DOCS_SYNC_API_BASE || "https://api.github.com"
const MAX_RETRIES = 3

export function token() {
  const t = process.env.GH_TOKEN || process.env.GITHUB_TOKEN
  if (!t) throw new Error("GH_TOKEN (or GITHUB_TOKEN) is required")
  return t
}

export function repo() {
  const r = process.env.GITHUB_REPOSITORY
  if (!r) throw new Error("GITHUB_REPOSITORY is required")
  return r
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// `maxRetryAfter` (seconds) is the longest rate-limit wait the caller accepts;
// a longer Retry-After fails the call at once. `timeoutMs` aborts a request
// that takes longer and fails the call without a retry. The defaults wait any
// length and never abort.
export async function api(path, { method = "GET", body, auth, maxRetryAfter = Infinity, timeoutMs } = {}) {
  for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
    let res
    try {
      res = await fetch(`${API}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${auth ?? token()}`,
          accept: "application/vnd.github+json",
          "x-github-api-version": "2022-11-28",
          "user-agent": "kilo-v2-port-tracker",
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        signal: timeoutMs === undefined ? undefined : AbortSignal.timeout(timeoutMs),
      })
    } catch (err) {
      if (attempt < MAX_RETRIES && err.name !== "TimeoutError") {
        console.warn(`network error (${err.message}), retrying in ${5 * attempt}s`)
        await sleep(5000 * attempt)
        continue
      }
      throw err
    }

    if (res.status === 403) {
      const text = await res.text()
      const retryAfter = Number(res.headers.get("retry-after")) || 30
      if (text.includes("rate limit") && attempt < MAX_RETRIES && retryAfter <= maxRetryAfter) {
        console.warn(`rate limited, retrying in ${retryAfter}s`)
        await sleep(retryAfter * 1000)
        continue
      }
      const err = new Error(`${method} ${path} -> 403: ${text}`)
      err.status = 403
      throw err
    }

    if (res.status >= 500 && attempt < MAX_RETRIES) {
      console.warn(`${method} ${path} -> ${res.status}, retrying in ${5 * attempt}s`)
      await sleep(5000 * attempt)
      continue
    }

    if (!res.ok) {
      const text = await res.text()
      const err = new Error(`${method} ${path} -> ${res.status}: ${text}`)
      err.status = res.status
      throw err
    }

    if (res.status === 204) return null
    return res.json()
  }
  throw new Error(`${method} ${path}: exhausted retries`)
}

export function appendOutput(name, value) {
  const out = process.env.GITHUB_OUTPUT
  if (out) fs.appendFileSync(out, `${name}=${value}\n`)
  console.log(`output ${name}=${value}`)
}

export function appendSummary(markdown) {
  const summary = process.env.GITHUB_STEP_SUMMARY
  if (summary) fs.appendFileSync(summary, markdown + "\n")
}

/**
 * Redacts exact values of secret-looking environment variables before stdout/stderr
 * is persisted or printed. Matching is exact-substring and case-sensitive on values
 * of at least 8 characters, sorted longest-first.
 */
export function redactEnvSecrets(text) {
  let out = String(text ?? "")
  const nameRe = /KEY|TOKEN|SECRET|CREDENTIAL|PASSWORD|ORG_ID|_PAT$/i
  const candidates = []
  for (const [name, value] of Object.entries(process.env)) {
    if (!nameRe.test(name)) continue
    if (typeof value !== "string" || value.length < 8) continue
    candidates.push(value)
  }
  candidates.sort((a, b) => b.length - a.length)
  for (const value of candidates) {
    if (!out.includes(value)) continue
    out = out.split(value).join("***")
  }
  return out
}

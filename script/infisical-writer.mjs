// The four helpers below are inlined verbatim from the cloud repository's
// scripts/secrets-migration/runtime-copy/src/core.mjs so this copy is self-contained; the rest of
// the file is the cloud scripts/secrets-migration/batch-copy/infisical-writer.mjs.
const API_BASE = 'https://eu.infisical.com';
const PROJECT_ID = '8cf601df-1c5a-4c8f-9e21-7e9af6728b06'; // EU project "kilo"
// Infisical parses `${...}` as a secret reference at create time.
const INFISICAL_REFERENCE = /\$\{[a-zA-Z0-9-_.]+\}/;
// Infisical's v4 create schema stores `val.at(-1) === "\n" ? `${val.trim()}\n` : val.trim()`.
// A value that rule would change is refused, never normalized.
const infisicalStoredForm = v => (v.at(-1) === '\n' ? `${v.trim()}\n` : v.trim());

// Shared Infisical writer for the step 1 exporters (Cloudflare Workers and Secrets Store, Vercel,
// GitHub). Every exporter writes under EXPORT_ROOT in the production environment with the one
// temporary identity: secrets Create + Read and folder Create on EXPORT_ROOT/**. EXPORT_ROOT itself
// is created by the operator. Per value: create (never overwrite), read back, compare in memory.
// Nothing here logs or returns a value, prefix, length or digest; callers report outcome names.

export const INFISICAL_ENVIRONMENT = 'production';
export const EXPORT_ROOT = '/migration-temp';
export const EXPORT_OUTCOMES = Object.freeze([
  'created_equal',
  'exists_equal',
  'exists_differs',
  'failed',
]);
export const SECRET_NAME = /^[A-Za-z_][A-Za-z0-9_]{0,127}$/;
const FOLDER_PATH = /^\/migration-temp(?:\/[a-z0-9][a-z0-9_.-]{0,99})+$/;
const MAX_VALUE_BYTES = 65_536;
const MAX_RESPONSE_BYTES = 1_048_576;
const FETCH_TIMEOUT_MS = 15_000;
// Quota and transient failures: at most five attempts per request. A 429 waits for Retry-After
// (capped) or 5, 10, 20, 40 s, about one rate-limit window in total; a 5xx, a network error or a
// response body that stalls or breaks waits 1, 2, 4, 8 s. Every backoff has jitter.
const MAX_ATTEMPTS = 5;
const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000];
const QUOTA_BACKOFF_MS = [5_000, 10_000, 20_000, 40_000];
const MAX_RETRY_AFTER_MS = 60_000;

// Keep the receiver unbound for runtimes that reject a detached `fetch`.
const globalFetch = (url, init) => fetch(url, init);
const globalSleep = ms => new Promise(resolve => setTimeout(resolve, ms));

/**
 * The parsed JSON body, or undefined when it is empty, oversized or not JSON. Throws when the body
 * stalls past the request timeout or the stream breaks, so the caller can retry.
 */
async function readJson(response) {
  if (!response.body) return undefined;
  const reader = response.body.getReader();
  const chunks = [];
  let size = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE_BYTES) return undefined;
      chunks.push(value);
    }
  } finally {
    // Do not let a stalled cancellation delay the verdict.
    void reader.cancel().catch(() => {});
  }
  try {
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes));
  } catch {
    return undefined;
  }
}

function retryDelay(response, attempt, quota) {
  const header = quota ? response.headers.get('retry-after') : null;
  if (header) {
    const seconds = Number(header);
    const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - Date.now();
    if (Number.isFinite(ms)) return Math.min(Math.max(ms, 0), MAX_RETRY_AFTER_MS);
  }
  const schedule = quota ? QUOTA_BACKOFF_MS : BACKOFF_MS;
  const base = schedule[Math.min(attempt, schedule.length - 1)];
  return Math.round(base * (0.75 + Math.random() * 0.5));
}

/**
 * One request with quota-aware retries. Resolves to `{ status, json }`; `status` 0 means no
 * complete reply arrived by the last attempt. A retried create can answer 400 for its own earlier
 * write; callers treat 400 as "exists" and decide by readback, never by overwriting.
 */
async function call({ fetchImpl, sleep }, accessToken, method, path, body) {
  for (let attempt = 0; ; attempt++) {
    let response;
    try {
      response = await fetchImpl(`${API_BASE}${path}`, {
        method,
        headers: {
          authorization: `Bearer ${accessToken}`,
          ...(body === undefined ? {} : { 'content-type': 'application/json' }),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
        redirect: 'manual',
        signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
      });
    } catch {
      // Network errors and timeouts can quote request data; only the attempt is kept.
      response = undefined;
    }
    const status = response?.status ?? 0;
    const quota = status === 429;
    let complete = response !== undefined && !quota && status < 500;
    let json;
    if (complete) {
      try {
        json = await readJson(response);
      } catch {
        complete = false;
      }
    }
    if (complete) return { status, json };
    const last = attempt + 1 >= MAX_ATTEMPTS;
    if (last) return { status: quota || status >= 500 ? status : 0, json: undefined };
    void response?.body?.cancel().catch(() => {});
    await sleep(retryDelay(response, attempt, quota));
  }
}

function storable(value) {
  return (
    typeof value === 'string' &&
    value.length > 0 &&
    new TextEncoder().encode(value).length <= MAX_VALUE_BYTES &&
    // Infisical trims stored values and parses `${...}` as a reference; neither copy is faithful.
    infisicalStoredForm(value) === value &&
    !INFISICAL_REFERENCE.test(value)
  );
}

async function create(transport, accessToken, name, secretPath, value) {
  const { status, json } = await call(
    transport,
    accessToken,
    'POST',
    `/api/v4/secrets/${encodeURIComponent(name)}`,
    {
      projectId: PROJECT_ID,
      environment: INFISICAL_ENVIRONMENT,
      secretPath,
      secretValue: value,
      type: 'shared',
    }
  );
  if (status === 200) {
    // An `approval` reply means nothing was written yet.
    return json?.secret?.secretKey === name && !Object.hasOwn(json, 'approval')
      ? 'created'
      : 'failed';
  }
  // Infisical refuses a duplicate with 400; the readback decides whether the name exists.
  return status === 400 ? 'refused' : 'failed';
}

async function readBack(transport, accessToken, name, secretPath) {
  const query = new URLSearchParams({
    projectId: PROJECT_ID,
    environment: INFISICAL_ENVIRONMENT,
    secretPath,
    type: 'shared',
    viewSecretValue: 'true',
    expandSecretReferences: 'false',
    includeImports: 'false',
  });
  const { status, json } = await call(
    transport,
    accessToken,
    'GET',
    `/api/v4/secrets/${encodeURIComponent(name)}?${query}`
  );
  const secret = json?.secret;
  if (
    status !== 200 ||
    secret?.secretKey !== name ||
    secret.secretValueHidden === true ||
    typeof secret.secretValue !== 'string'
  ) {
    return undefined;
  }
  return secret.secretValue;
}

/**
 * Create `name` at `secretPath` without overwriting, then read it back and compare it with `value`
 * in memory. Returns one of EXPORT_OUTCOMES and never throws. `sleep(ms)` is for tests.
 */
export async function exportSecret({
  name,
  secretPath,
  value,
  accessToken,
  fetchImpl = globalFetch,
  sleep = globalSleep,
}) {
  try {
    if (
      typeof name !== 'string' ||
      !SECRET_NAME.test(name) ||
      typeof secretPath !== 'string' ||
      !FOLDER_PATH.test(secretPath) ||
      typeof accessToken !== 'string' ||
      accessToken.length === 0 ||
      !storable(value)
    ) {
      return 'failed';
    }
    const transport = { fetchImpl, sleep };
    const created = await create(transport, accessToken, name, secretPath, value);
    if (created === 'failed') return 'failed';
    const stored = await readBack(transport, accessToken, name, secretPath);
    if (stored === undefined) return 'failed';
    if (created === 'created') return stored === value ? 'created_equal' : 'failed';
    return stored === value ? 'exists_equal' : 'exists_differs';
  } catch {
    // Fetch and parse errors can quote request or response data.
    return 'failed';
  }
}

/**
 * Create each missing folder below EXPORT_ROOT, parents first. EXPORT_ROOT itself must exist.
 * Returns `created` or `present` per folder path; throws on any other reply (status only).
 */
export async function createFolders({
  paths,
  accessToken,
  fetchImpl = globalFetch,
  sleep = globalSleep,
}) {
  if (typeof accessToken !== 'string' || accessToken.length === 0) {
    throw new Error('Writer token unset');
  }
  const transport = { fetchImpl, sleep };
  const results = new Map();
  for (const path of paths) {
    if (typeof path !== 'string' || !FOLDER_PATH.test(path)) throw new Error('Invalid folder path');
    const segments = path.slice(EXPORT_ROOT.length + 1).split('/');
    let parent = EXPORT_ROOT;
    for (const name of segments) {
      const folder = `${parent}/${name}`;
      if (!results.has(folder)) {
        const { status } = await call(transport, accessToken, 'POST', '/api/v2/folders', {
          projectId: PROJECT_ID,
          environment: INFISICAL_ENVIRONMENT,
          name,
          path: parent,
        });
        // Infisical answers a folder that already exists (or a retried create) with 400.
        if (status !== 200 && status !== 400) {
          throw new Error(`Folder ${folder} refused (HTTP ${status})`);
        }
        results.set(folder, status === 200 ? 'created' : 'present');
      }
      parent = folder;
    }
  }
  return results;
}

/**
 * Names-only receipt summary for `{ NAME: outcome }` rows: the count per outcome and whether every
 * row holds an equal copy.
 */
export function summarizeOutcomes(rows) {
  const counts = Object.fromEntries(EXPORT_OUTCOMES.map(outcome => [outcome, 0]));
  for (const outcome of Object.values(rows)) {
    counts[EXPORT_OUTCOMES.includes(outcome) ? outcome : 'failed'] += 1;
  }
  const total = Object.values(counts).reduce((sum, count) => sum + count, 0);
  return { counts, complete: total > 0 && counts.created_equal + counts.exists_equal === total };
}

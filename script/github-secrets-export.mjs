#!/usr/bin/env node
// Step 1 of the secrets cutover: copy one GitHub Actions secret scope into Infisical.
//
// The workflow passes the job's whole `secrets` context as one JSON env value (`toJSON(secrets)`).
// For every name in it this script creates the secret below EXPORT_ROOT with the shared writer,
// which reads the stored value back and compares it with the source in memory, and prints a
// names-only receipt: { source, scope, name, outcome }. No value, prefix, length or digest is
// printed, written to disk or uploaded as an artifact.
//
// Outcomes: created_equal, exists_equal, exists_differs, failed (all from the shared writer), plus
// `excluded` for a name this exporter does not write: the platform token, the writer token and the
// STS/UTS keys. A name is never overwritten.
//
// Credential: STEP1_WRITER_TOKEN, the access token of the one temporary machine identity that may
// create and read under /migration-temp/** in the production environment. Its name is excluded from
// the copy, as is GITHUB_TOKEN.
//
// Destination of a name: /migration-temp/ci/repo-<repository-id>-repo/<NAME> for the repository scope
// and /migration-temp/ci/repo-<repository-id>-env-<environment-id>/<NAME> for an environment scope,
// the folder shape batch-copy/ci-copy-admission.mjs admits for the reviewed copy. The operator
// creates /migration-temp; the exporter creates the folders below it through the shared writer's
// createFolders.
//
// Run: node script/github-secrets-export.mjs  (see main() for the env it reads).

import { appendFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import {
  EXPORT_ROOT,
  SECRET_NAME,
  createFolders,
  exportSecret,
  summarizeOutcomes,
} from './infisical-writer.mjs';

export const SCOPE_ROOT = `${EXPORT_ROOT}/ci`;
export const WRITER_TOKEN_NAME = 'STEP1_WRITER_TOKEN';

// Design 4.1 / M3. Excluded names are skipped and receipted as `excluded` with a fixed reason.
// STS and UTS own their signing, login and bootstrap keys: the STS deploy job's own token lives in
// Infisical /sts-deploy under its own lifecycle, so a copy here would fork it. None of these names
// appears in the three repositories' secret lists today; the operator checks `gh secret list`
// before dispatch. Everything else is copied.
export const PLATFORM_NAMES = Object.freeze(['GITHUB_TOKEN']);
export const STS_UTS_KEY_NAMES = Object.freeze([
  'STS_DEPLOY_TOKEN',
  'STS_LOGIN_KEY',
  'STS_SIGNING_KEY',
  'UTS_DEPLOY_TOKEN',
  'UTS_LOGIN_KEY',
  'UTS_SIGNING_KEY',
]);
export const EXCLUDED_NAMES = Object.freeze([
  ...PLATFORM_NAMES,
  WRITER_TOKEN_NAME,
  ...STS_UTS_KEY_NAMES,
]);

const DECIMAL_ID = /^[1-9][0-9]{0,19}$/;

/** The exclusion reason of a name, or null when the name is copied. */
export function exclusionReason(name) {
  if (PLATFORM_NAMES.includes(name)) return 'platform_injected';
  if (name === WRITER_TOKEN_NAME) return 'writer_token';
  if (STS_UTS_KEY_NAMES.includes(name)) return 'sts_uts_key';
  return null;
}

/**
 * The destination folder of one scope, in the shape batch-copy/ci-copy-admission.mjs admits:
 * /migration-temp/ci/repo-<repositoryId>-repo or .../repo-<repositoryId>-env-<environmentId>.
 */
export function scopePath({ repositoryId, environmentId = null }) {
  if (typeof repositoryId !== 'string' || !DECIMAL_ID.test(repositoryId)) {
    throw new Error('invalid repository id');
  }
  if (environmentId === null) return `${SCOPE_ROOT}/repo-${repositoryId}-repo`;
  if (typeof environmentId !== 'string' || !DECIMAL_ID.test(environmentId)) {
    throw new Error('invalid environment id');
  }
  return `${SCOPE_ROOT}/repo-${repositoryId}-env-${environmentId}`;
}

/**
 * The names this exporter writes for one scope, in order: every listed secret except the excluded
 * names. Nothing is filtered by value.
 */
export function exportNames(secrets) {
  return Object.keys(secrets)
    .filter(name => exclusionReason(name) === null)
    .sort();
}

/** The `::add-mask::` commands that redact every line of every value before anything else runs. */
export function maskCommands(secrets) {
  const commands = [];
  for (const value of Object.values(secrets)) {
    if (typeof value !== 'string') continue;
    for (const raw of value.split('\n')) {
      const line = raw.endsWith('\r') ? raw.slice(0, -1) : raw;
      if (line === '') continue;
      commands.push(`::add-mask::${line.replaceAll('%', '%25').replaceAll('\r', '%0D')}`);
    }
  }
  return commands;
}

/**
 * Writes one scope. Every row is attempted; one row's failure never stops the next. `log` receives
 * names-only lines. `skipNames` are names the repository scope already exported: an environment job
 * passes them so it copies only that environment's own names. Returns
 * { names, receipts, skipped, counts, complete, failed }.
 */
export async function exportScope({
  repositoryId,
  environmentId = null,
  secrets,
  accessToken,
  fetchImpl,
  log = () => {},
  skipNames = [],
}) {
  const names = exportNames(secrets);
  const skip = new Set(skipNames);
  const scope = environmentId === null ? 'repo' : `env-${environmentId}`;
  const base = { source: 'github-actions', scope };
  const secretPath = scopePath({ repositoryId, environmentId });
  const receipts = [];
  const skipped = [];
  const written = {};
  let folderFailed = false;

  // One folder chain per scope; each row then writes into an existing folder. A scope whose chain
  // cannot be created has no writable destination, so every row is failed without a create.
  try {
    await createFolders({
      paths: [secretPath],
      accessToken,
      fetchImpl,
    });
  } catch {
    folderFailed = true;
  }

  for (const name of Object.keys(secrets).sort()) {
    const exclusion = exclusionReason(name);
    if (exclusion !== null) {
      const receipt = { ...base, name, outcome: 'excluded', reason: exclusion };
      receipts.push(receipt);
      log(`RECEIPT ${JSON.stringify(receipt)}`);
      continue;
    }
    if (skip.has(name)) {
      // Copied by the repository-scope job; not this environment's own name.
      skipped.push(name);
      const receipt = { ...base, name, outcome: 'excluded', reason: 'repository_scope' };
      receipts.push(receipt);
      log(`RECEIPT ${JSON.stringify(receipt)}`);
      continue;
    }
    const outcome = folderFailed
      ? 'failed'
      : await exportSecret({
          name,
          secretPath,
          value: secrets[name],
          accessToken,
          fetchImpl,
        });
    written[name] = outcome;
    const receipt = folderFailed
      ? { ...base, name, outcome, reason: 'folder_failed' }
      : { ...base, name, outcome };
    receipts.push(receipt);
    log(`RECEIPT ${JSON.stringify(receipt)}`);
  }

  const { counts, complete } = summarizeOutcomes(written);
  const failed = counts.failed;
  return { names, receipts, skipped, counts, complete, failed };
}

// ---- CLI -------------------------------------------------------------------------------------

function summary(receipts, skipped, scope) {
  const lines = [
    `### Step 1 export: ${scope}`,
    '',
    'Names only. `exists_*` rows were not written by this run.',
    '',
    '| Name | Outcome | Reason |',
    '|---|---|---|',
  ];
  for (const receipt of receipts) {
    lines.push(`| \`${receipt.name}\` | ${receipt.outcome} | ${receipt.reason ?? ''} |`);
  }
  if (skipped.length > 0) {
    lines.push(
      '',
      'Copied by the repository-scope job, not here:',
      '',
      skipped.map(name => `\`${name}\``).join(', ')
    );
  }
  return `${lines.join('\n')}\n`;
}

async function main(env = process.env) {
  const write = line => process.stdout.write(`${line}\n`);
  let secrets;
  try {
    secrets = JSON.parse(env.SECRETS_JSON ?? '');
    if (secrets === null || typeof secrets !== 'object' || Array.isArray(secrets)) throw new Error();
    for (const value of Object.values(secrets)) {
      if (typeof value !== 'string') throw new Error();
    }
  } catch {
    write('::error::SECRETS_JSON is not a JSON object of strings; nothing was sent to Infisical');
    return 1;
  }

  // Redact every value before anything else can print it.
  for (const command of maskCommands(secrets)) write(command);
  if (typeof env[WRITER_TOKEN_NAME] !== 'string' || env[WRITER_TOKEN_NAME] === '') {
    write(`::error::${WRITER_TOKEN_NAME} is missing or empty; nothing was sent to Infisical`);
    return 1;
  }

  const environmentId =
    env.SCOPE_ENVIRONMENT_ID === undefined || env.SCOPE_ENVIRONMENT_ID === ''
      ? null
      : env.SCOPE_ENVIRONMENT_ID;
  let scope;
  try {
    scope = scopePath({ repositoryId: env.SCOPE_REPOSITORY_ID ?? '', environmentId });
  } catch {
    write('::error::SCOPE_REPOSITORY_ID or SCOPE_ENVIRONMENT_ID is not a valid scope; nothing was sent');
    return 1;
  }

  // An environment job receives the repository job's names so it copies only the names that job did
  // not: `secrets` there is the environment's secrets layered over the repository's.
  let skipNames = [];
  if (env.REPOSITORY_NAMES !== undefined && env.REPOSITORY_NAMES !== '') {
    try {
      skipNames = JSON.parse(env.REPOSITORY_NAMES);
      if (
        !Array.isArray(skipNames) ||
        skipNames.some(name => typeof name !== 'string' || !SECRET_NAME.test(name))
      ) {
        throw new Error();
      }
    } catch {
      write('::error::REPOSITORY_NAMES is not a JSON array of secret names; nothing was sent');
      return 1;
    }
  }

  const { names, receipts, skipped, counts, complete, failed } = await exportScope({
    repositoryId: env.SCOPE_REPOSITORY_ID,
    environmentId,
    secrets,
    accessToken: env[WRITER_TOKEN_NAME],
    log: write,
    skipNames,
  });
  if (typeof env.GITHUB_OUTPUT === 'string' && env.GITHUB_OUTPUT !== '') {
    // Names only: the repository job hands its name list to the environment jobs.
    try {
      appendFileSync(env.GITHUB_OUTPUT, `names=${JSON.stringify(names)}\n`);
    } catch {
      write('::error::could not write the names output');
      return 1;
    }
  }
  if (receipts.some(receipt => receipt.name === WRITER_TOKEN_NAME)) {
    write('::error::the writer token name reached the receipt set');
    return 1;
  }
  const excluded = receipts.filter(receipt => receipt.outcome === 'excluded').length;
  write(
    `scope=${scope} rows=${receipts.length - excluded} created_equal=${counts.created_equal}` +
      ` exists_equal=${counts.exists_equal} exists_differs=${counts.exists_differs}` +
      ` failed=${failed} excluded=${excluded} complete=${complete}`
  );

  if (typeof env.GITHUB_STEP_SUMMARY === 'string' && env.GITHUB_STEP_SUMMARY !== '') {
    try {
      appendFileSync(env.GITHUB_STEP_SUMMARY, summary(receipts, skipped, scope));
    } catch {
      write('::warning::could not write the step summary');
    }
  }
  return failed === 0 ? 0 : 1;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  process.exitCode = await main();
}

// kilocode_change - new file

/**
 * Runs mint-ci-inference-token.sh against a stub curl that stands in for the
 * GitHub OIDC endpoint, STS and UTS. Checks the success path, each failure
 * stage, malformed answers, and that no credential ever appears in curl's
 * arguments, the log, or anywhere but GITHUB_OUTPUT.
 *
 * Run: node --test .github/scripts/mint-ci-inference-token.test.mjs
 */

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const sender = fileURLToPath(new URL('./mint-ci-inference-token.sh', import.meta.url));
const fixture = String.raw`
const assert = require('node:assert/strict');
const { appendFileSync, readFileSync } = require('node:fs');
const args = process.argv.slice(2);
const url = args.at(-1);
const fault = process.env.FAULT;
const header = readFileSync(0, 'utf8');
assert.equal(args[0], '-q');
assert.ok(args.includes('--proto') && args[args.indexOf('--proto') + 1] === '=https');
assert.ok(args.includes('--tlsv1.2'));
assert.ok(!args.includes('--location') && !args.includes('-L'));
assert.equal(args[args.indexOf('-H') + 1], '@-');

const issuer = 'https://sts.kilo-sts.dev';
const grant = { audience: 'uts', scope: 'uts:bot-token.mint' };
function record(stage, bearer) {
  appendFileSync(process.env.CALLS, stage + '\n');
  assert.equal(header, 'Authorization: Bearer ' + bearer + '\n');
  assert.ok(!args.some(arg => arg.includes(bearer)), stage + ' sent the credential in argv');
}
function answer(body, status = 200) {
  process.stdout.write((typeof body === 'string' ? body : JSON.stringify(body)) + '\n' + status);
}
if (url === 'https://oidc.example.test/issuer') {
  record('oidc', 'fixture-oidc-request');
  assert.ok(args.includes('-G'));
  assert.ok(args.includes('audience=' + issuer));
  if (fault === 'oidc-down') process.exit(22);
  if (fault === 'oidc-malformed') process.stdout.write('{not json');
  else process.stdout.write(JSON.stringify({
    value: fault === 'oidc-not-a-jwt' ? 'injected\nfixture.oidc.signature' : 'fixture.oidc.signature',
  }));
} else if (url === issuer + '/v1/token') {
  record('sts', 'fixture.oidc.signature');
  assert.deepEqual(JSON.parse(args[args.indexOf('--data') + 1]), { tokens: [grant] });
  if (fault === 'sts-down') answer({ error: 'unavailable' }, 503);
  else if (fault === 'sts-malformed') answer('{"status":"ok",');
  else if (fault === 'sts-denied') answer({ status: 'ok', tokens: [{ status: 'denied', ...grant }] });
  else if (fault === 'sts-wrong-scope') {
    answer({ status: 'ok', tokens: [{ status: 'issued', ...grant, scope: 'uts:ci-bot-account.provision', token: 'fixture.sts.signature' }] });
  } else {
    answer({ status: 'ok', tokens: [{ status: 'issued', ...grant, token: 'fixture.sts.signature' }] });
  }
} else if (url === 'https://uts.kiloapps.io/internal/bot-tokens') {
  record('uts', 'fixture.sts.signature');
  assert.deepEqual(JSON.parse(args[args.indexOf('--data') + 1]), { audience: 'kilo-gateway', scope: 'kilo-gateway:inference' });
  if (fault === 'uts-down') answer({ error: 'invalid_token' }, 401);
  else if (fault === 'uts-malformed') answer('<html>bad gateway</html>');
  else if (fault === 'uts-opaque-token') {
    answer({ access_token: 'opaque-token-value', token_type: 'Bearer', expires_in: 3600, audience: 'kilo-gateway', scope: 'kilo-gateway:inference' });
  } else if (fault === 'uts-wrong-scope') {
    answer({ access_token: 'fixture.gateway.signature', token_type: 'Bearer', expires_in: 3600, audience: 'kilo-gateway', scope: 'kilo-gateway:read' });
  } else {
    answer({
      access_token: fault === 'uts-injected-token' ? 'injected=1\nfixture.gateway.signature' : 'fixture.gateway.signature',
      token_type: 'Bearer',
      expires_in: 3600,
      audience: 'kilo-gateway',
      scope: 'kilo-gateway:inference',
    });
  }
} else {
  process.exit(1);
}
`;

for (const [fault, calls] of [
  ['', ['oidc', 'sts', 'uts']],
  ['oidc-down', ['oidc']],
  ['oidc-malformed', ['oidc']],
  ['oidc-not-a-jwt', ['oidc']],
  ['sts-down', ['oidc', 'sts']],
  ['sts-malformed', ['oidc', 'sts']],
  ['sts-denied', ['oidc', 'sts']],
  ['sts-wrong-scope', ['oidc', 'sts']],
  ['uts-down', ['oidc', 'sts', 'uts']],
  ['uts-malformed', ['oidc', 'sts', 'uts']],
  ['uts-opaque-token', ['oidc', 'sts', 'uts']],
  ['uts-wrong-scope', ['oidc', 'sts', 'uts']],
  ['uts-injected-token', ['oidc', 'sts', 'uts']],
]) {
  test(`mint ${fault || 'success'}`, () => {
    const directory = mkdtempSync(join(tmpdir(), 'ci-inference-mint-'));
    try {
      const output = join(directory, 'output');
      const trace = join(directory, 'calls');
      writeFileSync(output, '');
      writeFileSync(trace, '');
      writeFileSync(join(directory, 'curl'), `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
      const result = spawnSync('bash', [sender], {
        encoding: 'utf8',
        env: {
          PATH: `${directory}:${process.env.PATH}`,
          GITHUB_OUTPUT: output,
          CALLS: trace,
          FAULT: fault,
          ACTIONS_ID_TOKEN_REQUEST_URL: 'https://oidc.example.test/issuer',
          ACTIONS_ID_TOKEN_REQUEST_TOKEN: 'fixture-oidc-request',
        },
      });
      assert.equal(result.status, fault ? 1 : 0);
      assert.equal(readFileSync(trace, 'utf8'), calls.map((stage) => `${stage}\n`).join(''));
      assert.ok(
        !/fixture-oidc-request|fixture\.oidc\.signature|fixture\.sts\.signature|opaque-token-value|injected/.test(
          result.stderr,
        ),
        'a failure must not print a credential or an injected value',
      );
      assert.ok(
        result.stdout.split('\n').every((line) => !line || line.startsWith('::add-mask::')),
        'stdout is the mask list and nothing else',
      );
      assert.equal(
        readFileSync(output, 'utf8'),
        fault ? '' : 'token=fixture.gateway.signature\n',
        'only the final token lands in GITHUB_OUTPUT',
      );
      assert.equal(result.stdout.includes('::add-mask::fixture.oidc.signature'), !fault.startsWith('oidc-'));
      assert.equal(result.stdout.includes('::add-mask::fixture.gateway.signature'), fault === '');
    } finally {
      rmSync(directory, { recursive: true });
    }
  });
}

test('mint needs GitHub OIDC and sends nothing', () => {
  const directory = mkdtempSync(join(tmpdir(), 'ci-inference-mint-'));
  try {
    const output = join(directory, 'output');
    const trace = join(directory, 'calls');
    writeFileSync(output, '');
    writeFileSync(trace, '');
    writeFileSync(join(directory, 'curl'), `#!${process.execPath}\n${fixture}`, { mode: 0o700 });
    const result = spawnSync('bash', [sender], {
      encoding: 'utf8',
      env: { PATH: `${directory}:${process.env.PATH}`, GITHUB_OUTPUT: output, CALLS: trace, FAULT: '' },
    });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /GitHub OIDC/);
    assert.equal(readFileSync(trace, 'utf8'), '');
    assert.equal(readFileSync(output, 'utf8'), '');
  } finally {
    rmSync(directory, { recursive: true });
  }
});

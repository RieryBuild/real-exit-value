// CLI surface: help, argument validation, and graceful RPC failure.
// No live network is touched: the failure case points at a dead local RPC.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const run = promisify(execFile);
const CLI = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'cli.js');

async function cli(args) {
  try {
    const { stdout, stderr } = await run('node', [CLI, ...args]);
    return { code: 0, stdout, stderr };
  } catch (e) {
    return { code: e.code, stdout: e.stdout || '', stderr: e.stderr || '' };
  }
}

test('CLI --help prints usage', async () => {
  const r = await cli(['--help']);
  assert.equal(r.code, 0);
  assert.match(r.stdout, /real-exit-value/);
  assert.match(r.stdout, /--token/);
  assert.match(r.stdout, /--pool/);
});

test('CLI rejects missing --token and bad addresses', async () => {
  const r1 = await cli(['0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa', '--pool', 'auto']);
  assert.equal(r1.code, 2);
  assert.match(r1.stderr, /--token is required/);

  const r2 = await cli(['not-an-address', '--token', '0x1111111111111111111111111111111111111111', '--pool', 'auto']);
  assert.equal(r2.code, 2);
  assert.match(r2.stderr, /not an address/);

  const r3 = await cli(['--amount', '10', '--token', '0x1111111111111111111111111111111111111111', '--pool', 'auto', '--type', 'v4']);
  assert.equal(r3.code, 2);
  assert.match(r3.stderr, /--type must be v2 or v3/);
});

test('CLI fails gracefully when the RPC is unreachable', async () => {
  const r = await cli([
    '--amount', '10',
    '--token', '0x1111111111111111111111111111111111111111',
    '--pool', '0xcccccccccccccccccccccccccccccccccccccccc',
    '--rpc', 'http://127.0.0.1:1',
  ]);
  assert.equal(r.code, 1);
  assert.match(r.stderr, /^error: /);
});

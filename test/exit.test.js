// evaluateExit end-to-end against a mocked BSC V2 pool.
// Pool: TEST/WBNB, reserves 1000/500, wallet holds 10 TEST.

import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateExit, verdictFor, resolvePoolAuto } from '../src/exit.js';
import { getChain } from '../src/chain.js';
import { v2AmountOut } from '../src/v2.js';

const RPC = 'http://mock';
const WALLET = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN = '0x1111111111111111111111111111111111111111';
const WBNB = '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c';
const POOL = '0xcccccccccccccccccccccccccccccccccccccccc';
const E18 = 10n ** 18n;

function word(n) {
  return (n < 0n ? (1n << 256n) + n : n).toString(16).padStart(64, '0');
}
function encStr(s) {
  const hex = Buffer.from(s, 'utf8').toString('hex');
  return '0x' + word(32n) + word(BigInt(s.length)) + hex.padEnd(64, '0');
}
function encAddr(a) {
  return '0x' + '0'.repeat(24) + a.slice(2).toLowerCase();
}

function mockFetch() {
  return async (_url, { body }) => {
    const reqs = JSON.parse(body);
    const list = Array.isArray(reqs) ? reqs : [reqs];
    const results = list.map((req) => {
      if (req.method === 'eth_blockNumber') return { jsonrpc: '2.0', id: req.id, result: '0x64' };
      if (req.method === 'eth_gasPrice') return { jsonrpc: '2.0', id: req.id, result: '0xb2d05e00' }; // 3 gwei
      if (req.method === 'eth_getCode') return { jsonrpc: '2.0', id: req.id, result: '0x1234' };
      const [to, data] = [req.params[0].to, req.params[0].data];
      const sel = data.slice(0, 10);
      let result;
      if (sel === '0x95d89b41') result = to.toLowerCase() === TOKEN.toLowerCase() ? encStr('TEST') : encStr('WBNB');
      else if (sel === '0x313ce567') result = '0x' + word(18n);
      else if (sel === '0x70a08231') result = '0x' + word(10n * E18); // balanceOf
      else if (sel === '0x0902f1ac') result = '0x' + word(1000n * E18) + word(500n * E18) + word(123456n); // getReserves
      else if (sel === '0x0dfe1681') result = encAddr(TOKEN); // token0 = sell token
      else if (sel === '0xd21220a7') result = encAddr(WBNB); // token1 = quote
      else return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'revert' } };
      return { jsonrpc: '2.0', id: req.id, result };
    });
    return { ok: true, json: async () => (Array.isArray(reqs) ? results : results[0]) };
  };
}

test('evaluateExit: V2 full pipeline, paper vs exit vs gas', async () => {
  const r = await evaluateExit({
    chain: 'bsc', token: TOKEN, pool: POOL, wallet: WALLET,
  }, mockFetch());

  assert.equal(r.chain, 'bsc');
  assert.equal(r.block, '100');
  assert.equal(r.token.symbol, 'TEST');
  assert.equal(r.amountIn, '10');
  assert.equal(r.pool.type, 'v2');
  assert.equal(r.quoteToken.symbol, 'WBNB');
  // Paper: 10 TEST x 0.5 WBNB = 5 WBNB.
  assert.equal(r.paperValue, '5');
  // Exit: constant-product with the 25bps BSC fee.
  const expectedOut = v2AmountOut(10n * E18, 1000n * E18, 500n * E18, 25);
  assert.equal(r.exitGrossRaw, expectedOut.toString());
  // Gas: 3 gwei x 180000 = 5.4e14 wei, converted 1:1 (quote is WBNB).
  assert.equal(r.gasCostNativeRaw, (3000000000n * 180000n).toString());
  assert.equal(r.gasCostQuoteRaw, r.gasCostNativeRaw);
  assert.equal(r.exitNetRaw, (expectedOut - 3000000000n * 180000n).toString());
  // Keep ~98.7%: EXITABLE.
  assert.ok(r.keepPct > 98 && r.keepPct < 99, `keep ${r.keepPct}`);
  assert.equal(r.verdict, 'EXITABLE');
  assert.deepEqual(r.warnings, []);
});

test('evaluateExit: --amount path does not need a wallet balance', async () => {
  const r = await evaluateExit({
    chain: 'bsc', token: TOKEN, pool: POOL, amount: '100',
  }, mockFetch());
  assert.equal(r.amountIn, '100');
  assert.equal(r.amountSource, 'amount');
  assert.equal(r.wallet, null);
  // 100 TEST into 1000/500: impact is large, keep drops below 95.
  assert.ok(r.keepPct < 95, `keep ${r.keepPct}`);
  assert.notEqual(r.verdict, 'EXITABLE');
});

test('verdictFor bands', () => {
  assert.equal(verdictFor(100), 'EXITABLE');
  assert.equal(verdictFor(95), 'EXITABLE');
  assert.equal(verdictFor(94.99), 'COSTLY');
  assert.equal(verdictFor(80), 'COSTLY');
  assert.equal(verdictFor(79.99), 'THIN');
  assert.equal(verdictFor(50), 'THIN');
  assert.equal(verdictFor(49.99), 'TRAP');
  assert.equal(verdictFor(0), 'TRAP');
});

test('resolvePoolAuto: V2 miss falls through to the V3 factory', async () => {
  const chain = getChain('ethereum');
  const fetchImpl = async (_url, { body }) => {
    const reqs = JSON.parse(body);
    const list = Array.isArray(reqs) ? reqs : [reqs];
    const results = list.map((req) => {
      const [to, data] = [req.params[0].to, req.params[0].data];
      let result;
      if (data.startsWith('0xe6a43905')) result = '0x' + '0'.repeat(64); // no V2 pair
      else if (data.startsWith('0x1698ee82')) result = '0x' + '0'.repeat(24) + '1d42064fc4beb5f8aaf85f4617ae8b3b5b8bd801'; // V3 pool
      else return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'revert' } };
      return { jsonrpc: '2.0', id: req.id, result };
    });
    return { ok: true, json: async () => (Array.isArray(reqs) ? results : results[0]) };
  };
  const resolved = await resolvePoolAuto(RPC, chain, '0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984',
    '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', 3000, '0x64', fetchImpl);
  assert.equal(resolved.type, 'v3');
  assert.equal(resolved.pool.toLowerCase(), '0x1d42064fc4beb5f8aaf85f4617ae8b3b5b8bd801');
});

test('resolvePoolAuto: no pool anywhere throws a useful error', async () => {
  const chain = getChain('ethereum');
  const fetchImpl = async (_url, { body }) => {
    const reqs = JSON.parse(body);
    const list = Array.isArray(reqs) ? reqs : [reqs];
    const results = list.map((req) => ({ jsonrpc: '2.0', id: req.id, result: '0x' + '0'.repeat(64) }));
    return { ok: true, json: async () => (Array.isArray(reqs) ? results : results[0]) };
  };
  await assert.rejects(
    resolvePoolAuto(RPC, chain, TOKEN, WBNB, 3000, '0x64', fetchImpl),
    /no pool found/,
  );
});

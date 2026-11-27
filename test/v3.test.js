// V3Walker against a mocked RPC: a synthetic pool at tick 0, spacing 60,
// fee 3000, liquidity 1e24, initialized ticks at -120, -60, 0, 60, 120
// with liquidityNets that sum to zero across the range.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readV3Pool, V3Walker } from '../src/v3.js';
import { getSqrtRatioAtTick } from '../src/v3math.js';

const POOL = '0xaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa';
const TOKEN0 = '0x1111111111111111111111111111111111111111';
const TOKEN1 = '0x2222222222222222222222222222222222222222';
const BLOCK = '0x64';

function word(n) {
  return (n < 0n ? (1n << 256n) + n : n).toString(16).padStart(64, '0');
}
function addr(a) {
  return '0'.repeat(24) + a.slice(2).toLowerCase();
}
function enc(...words) {
  return '0x' + words.map(word).join('');
}

// liquidityNet per initialized tick (sums to zero over the range).
const NETS = new Map([
  [-120, 100n * 10n ** 18n],
  [-60, 200n * 10n ** 18n],
  [0, 300n * 10n ** 18n],
  [60, -300n * 10n ** 18n],
  [120, -200n * 10n ** 18n],
  [180, -100n * 10n ** 18n],
]);

// Bitmap word 0: compressed ticks -2,-1,0,1,2 set (bits 254,255,0,1,2).
const BITMAP0 = (1n << 254n) | (1n << 255n) | 1n | (1n << 1n) | (1n << 2n);

function mockFetch(failOn) {
  return async (_url, { body }) => {
    const reqs = JSON.parse(body);
    const list = Array.isArray(reqs) ? reqs : [reqs];
    const results = list.map((req) => {
      const [to, data] = [req.params[0].to, req.params[0].data];
      const sel = data.slice(0, 10);
      let result = null;
      if (failOn && sel === failOn) result = null;
      else if (sel === '0x3850c7bd') result = enc(getSqrtRatioAtTick(0), 0n, 0n, 0n, 0n, 0n, 0n); // slot0
      else if (sel === '0x1a686502') result = enc(10n ** 24n); // liquidity
      else if (sel === '0xddca3f43') result = enc(3000n); // fee
      else if (sel === '0xd0c93a7c') result = enc(60n); // tickSpacing
      else if (sel === '0x0dfe1681') result = enc(0n).slice(0, 2) + addr(TOKEN0); // token0
      else if (sel === '0xd21220a7') result = enc(0n).slice(0, 2) + addr(TOKEN1); // token1
      else if (sel === '0xe4741238') {
        // tickBitmap(int16): word 0 has the ticks, everything else empty.
        const w = Number(BigInt('0x' + data.slice(10)) >= 2n ** 15n
          ? BigInt('0x' + data.slice(10)) - 2n ** 16n : BigInt('0x' + data.slice(10)));
        result = enc(w === 0 ? BITMAP0 : 0n);
      } else if (sel === '0xf30dba93') {
        // ticks(int24): 8 words, liquidityNet is word 1 (signed int128).
        const raw = BigInt('0x' + data.slice(10));
        const t = Number(raw >= 2n ** 23n ? raw - 2n ** 24n : raw);
        const net = NETS.get(t) ?? 0n;
        result = enc(0n, net, 0n, 0n, 0n, 0n, 0n, 0n);
      }
      if (result === null) return { jsonrpc: '2.0', id: req.id, error: { code: -32000, message: 'revert' } };
      return { jsonrpc: '2.0', id: req.id, result };
    });
    return { ok: true, json: async () => (Array.isArray(reqs) ? results : results[0]) };
  };
}

test('readV3Pool decodes slot0/liquidity/fee/spacing/tokens', async () => {
  const pool = await readV3Pool('http://mock', POOL, BLOCK, mockFetch());
  assert.equal(pool.type, 'v3');
  assert.equal(pool.sqrtPriceX96, getSqrtRatioAtTick(0));
  assert.equal(pool.tick, 0);
  assert.equal(pool.liquidity, 10n ** 24n);
  assert.equal(pool.fee, 3000);
  assert.equal(pool.tickSpacing, 60);
  assert.equal(pool.token0, TOKEN0);
  assert.equal(pool.token1, TOKEN1);
});

test('V3Walker: small sell of token0 crosses ticks and keeps ~99.7%', async () => {
  const pool = await readV3Pool('http://mock', POOL, BLOCK, mockFetch());
  const walker = new V3Walker('http://mock', pool, BLOCK, mockFetch());
  const amountIn = 10n ** 18n; // 1 token0
  const sim = await walker.simulate(TOKEN0, amountIn);
  assert.equal(sim.sold, amountIn);
  assert.equal(sim.exhausted, false);
  assert.equal(sim.partial, false);
  // ~0.3% fee + tiny impact: out is within 1% of the input.
  assert.ok(sim.amountOut > (amountIn * 99n) / 100n, `out ${sim.amountOut}`);
  assert.ok(sim.amountOut < amountIn);
  assert.ok(sim.ticksCrossed >= 1, `crossed ${sim.ticksCrossed}`);
  assert.ok(sim.impactBps < 100n, `impact ${sim.impactBps}bps`);
  assert.equal(sim.feePaid, 3000000000000000n); // 0.3% of 1e18
});

test('V3Walker: selling token1 walks upward instead', async () => {
  const pool = await readV3Pool('http://mock', POOL, BLOCK, mockFetch());
  const walker = new V3Walker('http://mock', pool, BLOCK, mockFetch());
  const sim = await walker.simulate(TOKEN1, 10n ** 18n);
  assert.equal(sim.sold, 10n ** 18n);
  assert.equal(sim.exhausted, false);
  assert.ok(sim.ticksCrossed >= 1);
  assert.equal(sim.quoteToken, TOKEN0);
});

test('V3Walker: a bag bigger than the pool exhausts it (partial fill)', async () => {
  const pool = await readV3Pool('http://mock', POOL, BLOCK, mockFetch());
  const walker = new V3Walker('http://mock', pool, BLOCK, mockFetch());
  // Draining to the price limit takes ~1.84e43 token0 at L=1e24; 1e44 is more.
  const sim = await walker.simulate(TOKEN0, 10n ** 44n);
  assert.equal(sim.exhausted, true);
  assert.equal(sim.partial, true);
  assert.ok(sim.sold < 10n ** 44n);
  assert.ok(sim.amountOut > 0n);
});

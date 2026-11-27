// V2 constant-product math. Expected values were computed independently
// with the same formulas in a one-off node run (see the numbers inline).

import test from 'node:test';
import assert from 'node:assert/strict';
import { v2AmountOut, v2SpotPrice, v2PriceImpactBps } from '../src/v2.js';

const E18 = 10n ** 18n;

test('v2AmountOut: 1 token into 1000/500 reserves at 30bps', () => {
  // amountInWithFee = 1e18 * 9970/10000 = 997000000000000000
  // out = 500e18 * 997e15 / (1000e18 + 997e15) = 498003490519951608
  assert.equal(v2AmountOut(E18, 1000n * E18, 500n * E18, 30), 498003490519951608n);
});

test('v2AmountOut: zero in gives zero out; empty reserve throws', () => {
  assert.equal(v2AmountOut(0n, 1000n * E18, 500n * E18, 30), 0n);
  assert.throws(() => v2AmountOut(E18, 0n, 500n * E18, 30), /empty reserve/);
  assert.throws(() => v2AmountOut(E18, 1000n * E18, 0n, 30), /empty reserve/);
});

test('v2AmountOut: fee bps changes the output (25 vs 30)', () => {
  const out30 = v2AmountOut(E18, 1000n * E18, 500n * E18, 30);
  const out25 = v2AmountOut(E18, 1000n * E18, 500n * E18, 25);
  assert.ok(out25 > out30); // lower fee keeps more
  assert.equal(out25, 498252992639841757n);
});

test('v2AmountOut: selling the whole reserve side is bounded', () => {
  // Selling 1000 tokens (== reserveIn) can never take more than reserveOut.
  const out = v2AmountOut(1000n * E18, 1000n * E18, 500n * E18, 30);
  assert.ok(out < 500n * E18);
  assert.ok(out > 249n * E18); // ~half the reserve out
});

test('v2PriceImpactBps: 1 token into 1000/500 is 40bps', () => {
  const out = v2AmountOut(E18, 1000n * E18, 500n * E18, 30);
  assert.equal(v2PriceImpactBps(E18, out, 1000n * E18, 500n * E18), 40n);
});

test('v2PriceImpactBps: tiny trade has ~zero impact, huge trade ~10000', () => {
  const small = v2AmountOut(1n, 1000n * E18, 500n * E18, 30);
  assert.equal(v2PriceImpactBps(1n, small, 1000n * E18, 500n * E18), 0n);
  const huge = v2AmountOut(100000n * E18, 1000n * E18, 500n * E18, 30);
  assert.ok(v2PriceImpactBps(100000n * E18, huge, 1000n * E18, 500n * E18) > 9900n);
});

test('v2SpotPrice: exact rational, no floats', () => {
  const p = v2SpotPrice(1000n * E18, 500n * E18);
  assert.equal(p.num, 500n * E18);
  assert.equal(p.den, 1000n * E18);
});

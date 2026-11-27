// V3 math: TickMath, SwapMath, TickBitmap.
// The tick-ratio vectors below are cross-checked three ways:
//   - tick 0 is exactly 2^96, ticks ±887272 are exactly MIN/MAX_SQRT_RATIO
//   - sqrtP(t) * sqrtP(-t) == 2^192 (reciprocal identity)
//   - float approximation 2^96 * 1.0001^(t/2) agrees to ~1e-12

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  Q96, MIN_SQRT_RATIO, MAX_SQRT_RATIO,
  getSqrtRatioAtTick, computeSwapStep,
  getAmount0Delta, getAmount1Delta, getNextSqrtPriceFromInput,
  nextInitializedTickWithinOneWord, floorDiv,
} from '../src/v3math.js';

test('getSqrtRatioAtTick: tick 0 is exactly 2^96', () => {
  assert.equal(getSqrtRatioAtTick(0), Q96);
});

test('getSqrtRatioAtTick: known vectors', () => {
  assert.equal(getSqrtRatioAtTick(1), 79232123823359799118286999568n);
  assert.equal(getSqrtRatioAtTick(-1), 79224201403219477170569942574n);
  assert.equal(getSqrtRatioAtTick(32), 79355022692464371645785046467n);
  assert.equal(getSqrtRatioAtTick(-32), 79101505139923049997807806615n);
  assert.equal(getSqrtRatioAtTick(60), 79466191966197645195421774833n);
  assert.equal(getSqrtRatioAtTick(-60), 78990846045029531151608375686n);
});

test('getSqrtRatioAtTick: bounds are exactly MIN/MAX_SQRT_RATIO', () => {
  assert.equal(getSqrtRatioAtTick(887272), MAX_SQRT_RATIO);
  assert.equal(getSqrtRatioAtTick(-887272), MIN_SQRT_RATIO);
  assert.throws(() => getSqrtRatioAtTick(887273), /out of range/);
  assert.throws(() => getSqrtRatioAtTick(-887273), /out of range/);
});

test('getSqrtRatioAtTick: reciprocal identity sqrtP(t)*sqrtP(-t) == 2^192', () => {
  for (const t of [1, 60, 1000, 50000, 200000, 887272]) {
    const up = getSqrtRatioAtTick(t);
    const down = getSqrtRatioAtTick(-t);
    const prod = up * down;
    const q192 = 2n ** 192n;
    // Each side rounds up by at most 1 unit, and that unit is amplified
    // by the other side's magnitude — so the product can exceed 2^192
    // by up to ~sqrtP(t) + sqrtP(-t). (At the max tick that is ~1.5e48,
    // i.e. a relative error of ~2e-10 — inherent to the fixed-point
    // algorithm, not a bug: the contract's own values behave the same.)
    const bound = up + down + 100n;
    assert.ok(prod >= q192 - bound && prod <= q192 + bound, `tick ${t}: product ${prod}`);
  }
});

test('computeSwapStep: single-tick swap, fee accounting is exact', () => {
  const L = 10n ** 18n;
  const cur = getSqrtRatioAtTick(0);
  const target = getSqrtRatioAtTick(-60); // zeroForOne, stays in range
  const amountIn = 10n ** 15n;
  const step = computeSwapStep(cur, target, L, amountIn, 3000);
  // Target not reached: the whole input is consumed (in + fee == remaining).
  assert.equal(step.amountIn + step.feeAmount, amountIn);
  assert.equal(step.feeAmount, 3000000000000n); // 0.3% of 1e15
  assert.equal(step.amountIn, 997000000000000n);
  assert.equal(step.amountOut, 996006981039903n);
  // Price moved down (zeroForOne) but not to the target.
  assert.ok(step.sqrtRatioNextX96 < cur);
  assert.ok(step.sqrtRatioNextX96 > target);
});

test('computeSwapStep: symmetric in both directions at price 1.0', () => {
  const L = 10n ** 18n;
  const cur = getSqrtRatioAtTick(0);
  const down = computeSwapStep(cur, getSqrtRatioAtTick(-60), L, 10n ** 15n, 3000);
  const up = computeSwapStep(cur, getSqrtRatioAtTick(60), L, 10n ** 15n, 3000);
  assert.equal(down.amountOut, up.amountOut);
  assert.equal(down.amountIn, up.amountIn);
  assert.equal(down.feeAmount, up.feeAmount);
});

test('computeSwapStep: reaching the target consumes exactly the needed input', () => {
  const L = 10n ** 18n;
  const cur = getSqrtRatioAtTick(0);
  const target = getSqrtRatioAtTick(-60);
  // Amount needed to reach the target, from getAmount0Delta (round up).
  const needed = getAmount0Delta(target, cur, L, true);
  const feeGrossed = (needed * 1000000n) / (1000000n - 3000n) + 1n;
  const step = computeSwapStep(cur, target, L, feeGrossed, 3000);
  assert.equal(step.sqrtRatioNextX96, target);
  assert.ok(step.amountIn <= needed + 1n);
});

test('getAmount0Delta/getAmount1Delta: rounding directions', () => {
  const L = 10n ** 18n;
  const a = getSqrtRatioAtTick(0);
  const b = getSqrtRatioAtTick(60);
  // Round-up >= round-down, and both are within 1 wei of each other
  // for these magnitudes (the deltas are exact to < 1 unit here).
  assert.ok(getAmount0Delta(a, b, L, true) >= getAmount0Delta(a, b, L, false));
  assert.ok(getAmount1Delta(a, b, L, true) >= getAmount1Delta(a, b, L, false));
  // Selling token1 for token0 across one tick at price ~1: the two
  // deltas are close (within the ~0.3% price move across the tick)
  // but not equal — amount0 is measured at the higher price.
  const d0 = getAmount0Delta(a, b, L, true);
  const d1 = getAmount1Delta(a, b, L, true);
  assert.ok(d1 > d0);
  assert.ok((d1 - d0) * 100n < d1); // within 1% (the tick spans a 0.6% price move)
});

test('getNextSqrtPriceFromInput: zero input is a no-op', () => {
  const cur = getSqrtRatioAtTick(0);
  assert.equal(getNextSqrtPriceFromInput(cur, 10n ** 18n, 0n, true), cur);
  assert.equal(getNextSqrtPriceFromInput(cur, 10n ** 18n, 0n, false), cur);
});

test('nextInitializedTickWithinOneWord: lte finds the current tick itself', () => {
  // Word 0, ticks 0..255 compressed (spacing 1): bits 5 and 60 set.
  const bitmap = (1n << 5n) | (1n << 60n);
  const r = nextInitializedTickWithinOneWord(60, 1, true, bitmap);
  assert.equal(r.initialized, true);
  assert.equal(r.tickNext, 60);
  const r2 = nextInitializedTickWithinOneWord(61, 1, true, bitmap);
  assert.equal(r2.tickNext, 60);
  const r3 = nextInitializedTickWithinOneWord(6, 1, true, bitmap);
  assert.equal(r3.tickNext, 5);
  const r4 = nextInitializedTickWithinOneWord(4, 1, true, bitmap);
  assert.equal(r4.initialized, false);
});

test('nextInitializedTickWithinOneWord: gt finds the next tick above', () => {
  const bitmap = (1n << 5n) | (1n << 60n);
  const r = nextInitializedTickWithinOneWord(5, 1, false, bitmap);
  assert.equal(r.tickNext, 60); // strictly above: skips 5 itself
  const r2 = nextInitializedTickWithinOneWord(60, 1, false, bitmap);
  assert.equal(r2.initialized, false);
  const r3 = nextInitializedTickWithinOneWord(4, 1, false, bitmap);
  assert.equal(r3.tickNext, 5);
});

test('nextInitializedTickWithinOneWord: negative ticks floor correctly', () => {
  // Spacing 60, tick -120 is compressed -2 (word 0, bit 254).
  const bitmap = 1n << 254n;
  const r = nextInitializedTickWithinOneWord(-120, 60, true, bitmap);
  assert.equal(r.initialized, true);
  assert.equal(r.tickNext, -120);
  // floorDiv: -121 / 60 floors to -3, not -2.
  assert.equal(floorDiv(-121n, 60n), -3n);
  assert.equal(floorDiv(121n, 60n), 2n);
});

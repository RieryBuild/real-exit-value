// Token unit helpers: no floats anywhere near money.

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseUnits, formatUnits, rationalToDecimal } from '../src/tokens.js';

test('parseUnits/formatUnits round-trip', () => {
  assert.equal(parseUnits('1', 18), 10n ** 18n);
  assert.equal(parseUnits('12.5', 6), 12500000n);
  assert.equal(parseUnits('0.000001', 6), 1n);
  assert.equal(formatUnits(12500000n, 6), '12.5');
  assert.equal(formatUnits(10n ** 18n, 18), '1');
  assert.equal(formatUnits(1000000000000000001n, 18), '1.000000000000000001');
  assert.equal(formatUnits(0n, 18), '0');
});

test('parseUnits rejects bad input', () => {
  assert.throws(() => parseUnits('1.5.2', 18), /bad amount/);
  assert.throws(() => parseUnits('-5', 18), /bad amount/);
  assert.throws(() => parseUnits('0.0000001', 6), /more decimals/);
  assert.throws(() => parseUnits('abc', 18), /bad amount/);
});

test('formatUnits caps fraction digits', () => {
  assert.equal(formatUnits(123456789n, 8, 4), '1.2345');
  assert.equal(formatUnits(100000000n, 8, 4), '1');
});

test('rationalToDecimal truncates, never rounds up', () => {
  assert.equal(rationalToDecimal(1n, 3n, 8), '0.33333333');
  assert.equal(rationalToDecimal(2n, 1n, 8), '2');
  assert.equal(rationalToDecimal(10n ** 18n, 3n, 4), '333333333333333333.3333');
  assert.equal(rationalToDecimal(0n, 5n), '0');
  assert.throws(() => rationalToDecimal(1n, 0n), /division by zero/);
});

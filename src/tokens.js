// ERC-20 reads: symbol, decimals, balanceOf. All read-only, batched.

import { ethCallBatch, addressAt, uintAt, wordAt } from './rpc.js';

const SYMBOL = '0x95d89b41'; // symbol()
const DECIMALS = '0x313ce567'; // decimals()
const BALANCE_OF = '0x70a08231'; // balanceOf(address)

function decodeString(hex) {
  if (!hex) return null;
  // Standard ABI string: offset word, length word, data.
  try {
    const len = Number(uintAt(hex, 1));
    if (len <= 0 || len > 64) return null;
    const dataWord = wordAt(hex, 2).slice(2);
    const bytes = Buffer.from(dataWord.slice(0, len * 2), 'hex');
    return bytes.toString('utf8').replace(/\0+$/, '');
  } catch {
    return null;
  }
}

export async function readToken(rpcUrl, token, wallet, block, fetchImpl = fetch) {
  const [symbolRaw, decimalsRaw, balanceRaw] = await ethCallBatch(rpcUrl, [
    { to: token, data: SYMBOL },
    { to: token, data: DECIMALS },
    { to: token, data: BALANCE_OF + wallet.slice(2).padStart(64, '0') },
  ], block, fetchImpl);

  let symbol = symbolRaw ? decodeString(symbolRaw) : null;
  if (!symbol && symbolRaw) {
    // bytes32 symbol (old tokens like MKR): first word, zero-trimmed.
    try {
      const bytes = Buffer.from(wordAt(symbolRaw, 0).slice(2), 'hex');
      symbol = bytes.toString('utf8').replace(/\0+$/, '') || null;
    } catch { /* leave null */ }
  }
  if (!symbol) throw new Error(`could not read symbol() for ${token} — is it an ERC-20?`);
  if (decimalsRaw == null) throw new Error(`could not read decimals() for ${token}`);
  const decimals = Number(uintAt(decimalsRaw, 0));
  if (!Number.isInteger(decimals) || decimals < 0 || decimals > 36) {
    throw new Error(`implausible decimals()=${decimals} for ${token}`);
  }
  return {
    address: token,
    symbol,
    decimals,
    balanceRaw: balanceRaw == null ? 0n : uintAt(balanceRaw, 0),
  };
}

// Human-readable amount <-> raw units, without floating point.
export function parseUnits(human, decimals) {
  const s = String(human).trim();
  if (!/^\d+(\.\d+)?$/.test(s)) throw new Error(`bad amount "${human}" — use a plain number like 1000 or 12.5`);
  const [whole, frac = ''] = s.split('.');
  if (frac.length > decimals) throw new Error(`amount ${human} has more decimals than the token supports (${decimals})`);
  return BigInt(whole) * 10n ** BigInt(decimals) + BigInt(frac.padEnd(decimals, '0') || '0');
}

// Format raw units as a human string, trimming trailing zeros.
// `maxFrac` caps the displayed fraction digits (default: all of them).
export function formatUnits(raw, decimals, maxFrac = null) {
  const neg = raw < 0n;
  const abs = neg ? -raw : raw;
  const base = 10n ** BigInt(decimals);
  const whole = abs / base;
  let frac = (abs % base).toString().padStart(decimals, '0').replace(/0+$/, '');
  if (maxFrac != null) frac = frac.slice(0, maxFrac);
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
}

// Exact rational num/den as a decimal string with up to `digits`
// fractional digits (truncated, never rounded up — money out is
// always shown conservatively).
export function rationalToDecimal(num, den, digits = 8) {
  if (den === 0n) throw new Error('rationalToDecimal: division by zero');
  const neg = (num < 0n) !== (den < 0n);
  const a = num < 0n ? -num : num;
  const b = den < 0n ? -den : den;
  const whole = a / b;
  let rem = a % b;
  let frac = '';
  for (let i = 0; i < digits && rem !== 0n; i++) {
    rem *= 10n;
    frac += (rem / b).toString();
    rem %= b;
  }
  frac = frac.replace(/0+$/, '');
  return (neg ? '-' : '') + whole.toString() + (frac ? '.' + frac : '');
}

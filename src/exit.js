// Orchestration: read the token + pool, simulate the full-bag exit,
// price the gas, and turn it into one verdict.
//
// Everything on-chain is read at a single pinned block so the paper
// value, the exit value and the gas estimate describe the same state.

import { ethBlockNumber, ethCall, ethCallBatch, ethGasPrice, ethGetCode, addressAt } from './rpc.js';
import { getChain, V2_GET_PAIR, V3_GET_POOL } from './chain.js';
import { readToken, parseUnits, formatUnits, rationalToDecimal } from './tokens.js';
import { GET_RESERVES, readV2Pool, simulateV2 } from './v2.js';
import { SLOT0, readV3Pool, V3Walker } from './v3.js';
import { padAddress } from './rpc.js';

export const VERDICTS = {
  EXITABLE: { minKeepPct: 95, label: 'EXITABLE', emoji: '✅' },
  COSTLY: { minKeepPct: 80, label: 'COSTLY', emoji: '⚠️' },
  THIN: { minKeepPct: 50, label: 'THIN', emoji: '🔴' },
  TRAP: { minKeepPct: -Infinity, label: 'TRAP', emoji: '⛔' },
};

export function verdictFor(keepPct) {
  if (keepPct >= 95) return 'EXITABLE';
  if (keepPct >= 80) return 'COSTLY';
  if (keepPct >= 50) return 'THIN';
  return 'TRAP';
}

async function detectPoolType(rpcUrl, pool, block, fetchImpl) {
  // V2 first: getReserves() returns 96 bytes on a V2 pair and reverts
  // (or returns empty) on a V3 pool.
  try {
    const res = await ethCall(rpcUrl, pool, GET_RESERVES, block, fetchImpl);
    if (res && res.length >= 2 + 64 * 3) return 'v2';
  } catch { /* not V2 — try V3 */ }
  try {
    const res = await ethCall(rpcUrl, pool, SLOT0, block, fetchImpl);
    if (res && res.length >= 2 + 64) return 'v3';
  } catch { /* not V3 either */ }
  throw new Error(
    `${pool} looks like neither a V2 pair (getReserves) nor a V3 pool (slot0) — check the address and chain`,
  );
}

export async function resolvePoolAuto(rpcUrl, chain, token, quote, feeTier, block, fetchImpl) {
  // V2 first (cheapest, most common for long-tail tokens), then V3.
  if (chain.v2Factory) {
    const data = V2_GET_PAIR + padAddress(token).slice(2) + padAddress(quote).slice(2);
    const raw = await ethCall(rpcUrl, chain.v2Factory, data, block, fetchImpl);
    const pair = raw ? addressAt(raw, 0) : '0x0000000000000000000000000000000000000000';
    if (pair !== '0x0000000000000000000000000000000000000000') {
      return { pool: pair, type: 'v2' };
    }
  }
  if (chain.v3Factory && feeTier) {
    const data = V3_GET_POOL
      + padAddress(token).slice(2)
      + padAddress(quote).slice(2)
      + Number(feeTier).toString(16).padStart(64, '0');
    const raw = await ethCall(rpcUrl, chain.v3Factory, data, block, fetchImpl);
    const pool = raw ? addressAt(raw, 0) : '0x0000000000000000000000000000000000000000';
    if (pool !== '0x0000000000000000000000000000000000000000') {
      return { pool, type: 'v3' };
    }
  }
  throw new Error(
    `no pool found for ${token} vs ${quote} (tried V2 pair${chain.v3Factory ? ' and V3 pool' : ''}) — pass --pool explicitly`,
  );
}

export async function evaluateExit(opts, fetchImpl = fetch) {
  const chain = getChain(opts.chain);
  const rpcUrl = opts.rpc || chain.rpc;
  const block = await ethBlockNumber(rpcUrl, fetchImpl);
  const blockHex = '0x' + block.toString(16);

  // The pool must be a contract.
  const poolAddress = opts.pool === 'auto' ? null : opts.pool;
  if (poolAddress) {
    const code = await ethGetCode(rpcUrl, poolAddress, blockHex, fetchImpl);
    if (!code || code === '0x') throw new Error(`${poolAddress} has no code on ${chain.name} — not a pool`);
  }

  const token = await readToken(rpcUrl, opts.token, opts.wallet || '0x0000000000000000000000000000000000000000', blockHex, fetchImpl);

  let amountIn;
  let amountSource;
  if (opts.amount != null) {
    amountIn = parseUnits(opts.amount, token.decimals);
    amountSource = 'amount';
  } else if (opts.wallet) {
    amountIn = token.balanceRaw;
    amountSource = 'wallet';
  } else {
    throw new Error('pass --wallet <address> or --amount <human units>');
  }

  const quote = opts.quote || chain.wrappedNative;
  let poolAddr = poolAddress;
  let poolType = opts.type || null;
  if (opts.pool === 'auto') {
    const feeTier = opts.feeTier ?? (chain.id === 1 ? 3000 : 500);
    const resolved = await resolvePoolAuto(rpcUrl, chain, opts.token, quote, feeTier, blockHex, fetchImpl);
    poolAddr = resolved.pool;
    poolType = resolved.type;
  }
  if (!poolType) poolType = await detectPoolType(rpcUrl, poolAddr, blockHex, fetchImpl);

  // Quote token metadata (for display + gas conversion).
  const quoteToken = await readToken(rpcUrl, quote, '0x0000000000000000000000000000000000000000', blockHex, fetchImpl)
    .catch(() => ({ address: quote, symbol: quote.slice(0, 8) + '…', decimals: 18, balanceRaw: 0n }));

  let sim;
  let pool;
  if (poolType === 'v2') {
    pool = await readV2Pool(rpcUrl, poolAddr, blockHex, fetchImpl);
    const feeBps = opts.feeBps ?? chain.v2FeeBps;
    sim = simulateV2(pool, opts.token, amountIn, feeBps);
    sim.ticksCrossed = 0;
    sim.feePaid = (amountIn * BigInt(feeBps)) / 10000n;
    sim.sold = amountIn;
    sim.remaining = 0n;
    sim.exhausted = false;
    sim.partial = false;
    sim.wordsFetched = 0;
    sim.ticksFetched = 0;
  } else {
    pool = await readV3Pool(rpcUrl, poolAddr, blockHex, fetchImpl);
    const walker = new V3Walker(rpcUrl, pool, blockHex, fetchImpl);
    sim = await walker.simulate(opts.token, amountIn);
    pool.ticksCrossed = sim.ticksCrossed;
  }

  // Paper value at the current spot price (exact rational, floor).
  const paperRaw = amountIn === 0n ? 0n
    : (amountIn * sim.spotPrice.num) / sim.spotPrice.den;

  // Gas for one swap, priced at the current gas price.
  const gasPrice = await ethGasPrice(rpcUrl, fetchImpl);
  const gasUnits = poolType === 'v2' ? chain.gasUnitsV2 : chain.gasUnitsV3;
  const gasCostNativeRaw = gasPrice * gasUnits;

  // Convert gas to quote units when the quote IS the wrapped native
  // (1 native == 1 wrapped). Otherwise gas is reported in native only.
  const quoteIsWrappedNative = quote.toLowerCase() === chain.wrappedNative.toLowerCase();
  const gasCostQuoteRaw = quoteIsWrappedNative ? gasCostNativeRaw : null;
  const exitGrossRaw = sim.amountOut;
  const exitNetRaw = gasCostQuoteRaw != null
    ? (exitGrossRaw > gasCostQuoteRaw ? exitGrossRaw - gasCostQuoteRaw : 0n)
    : exitGrossRaw;

  const keepPct = paperRaw === 0n ? 100
    : Number((exitNetRaw * 10000n) / paperRaw) / 100;
  const verdict = amountIn === 0n ? 'EMPTY' : verdictFor(keepPct);

  const warnings = [];
  if (amountIn === 0n) warnings.push('bag is empty — nothing to exit');
  if (sim.partial) {
    warnings.push(`POOL EXHAUSTED — only ${formatUnits(sim.sold, token.decimals)} of ${formatUnits(amountIn, token.decimals)} ${token.symbol} could be sold before the price hit its limit`);
  }
  if (gasCostQuoteRaw != null && exitGrossRaw <= gasCostQuoteRaw && amountIn > 0n) {
    warnings.push('EXIT WORTH LESS THAN GAS — the swap costs more than the bag returns');
  }
  if (sim.impactBps >= 5000n) warnings.push('price impact over 50% — this bag IS the market for this pool');

  return {
    chain: opts.chain,
    chainName: chain.name,
    native: chain.native,
    block: block.toString(),
    wallet: opts.wallet || null,
    amountSource,
    token: {
      address: token.address,
      symbol: token.symbol,
      decimals: token.decimals,
      balanceRaw: token.balanceRaw.toString(),
      balance: formatUnits(token.balanceRaw, token.decimals),
    },
    amountInRaw: amountIn.toString(),
    amountIn: formatUnits(amountIn, token.decimals),
    pool: {
      address: poolAddr,
      type: poolType,
      token0: pool.token0,
      token1: pool.token1,
      ...(poolType === 'v2'
        ? { reserve0: pool.reserve0.toString(), reserve1: pool.reserve1.toString(), feeBps: opts.feeBps ?? chain.v2FeeBps }
        : { feePips: pool.fee, feePct: pool.fee / 10000, tickSpacing: pool.tickSpacing, tick: pool.tick, liquidity: pool.liquidity.toString(), ticksCrossed: sim.ticksCrossed }),
    },
    quoteToken: {
      address: quoteToken.address,
      symbol: quoteToken.symbol,
      decimals: quoteToken.decimals,
    },
    spotPrice: {
      // Quote per 1 sell-token, in human units (exact rational, 8 decimals):
      //   (num / den) * 10^(sellDecimals - quoteDecimals)
      human: rationalToDecimal(
        sim.spotPrice.num * 10n ** BigInt(token.decimals),
        sim.spotPrice.den * 10n ** BigInt(quoteToken.decimals),
        8,
      ),
      rational: `${sim.spotPrice.num}/${sim.spotPrice.den}`,
    },
    effectivePriceHuman: sim.sold === 0n ? '0' : rationalToDecimal(
      sim.amountOut * 10n ** BigInt(token.decimals),
      sim.sold * 10n ** BigInt(quoteToken.decimals),
      8,
    ),
    paperValueRaw: paperRaw.toString(),
    paperValue: formatUnits(paperRaw, quoteToken.decimals),
    exitGrossRaw: exitGrossRaw.toString(),
    exitGross: formatUnits(exitGrossRaw, quoteToken.decimals),
    gasPriceWei: gasPrice.toString(),
    gasUnits: gasUnits.toString(),
    gasCostNativeRaw: gasCostNativeRaw.toString(),
    gasCostNative: formatUnits(gasCostNativeRaw, 18),
    gasCostQuoteRaw: gasCostQuoteRaw?.toString() ?? null,
    gasCostQuote: gasCostQuoteRaw != null ? formatUnits(gasCostQuoteRaw, quoteToken.decimals) : null,
    exitNetRaw: exitNetRaw.toString(),
    exitNet: formatUnits(exitNetRaw, quoteToken.decimals),
    keepPct: Math.round(keepPct * 100) / 100,
    priceImpactBps: Number(sim.impactBps),
    priceImpactPct: Math.round(Number(sim.impactBps) / 100 * 100) / 100,
    effectivePriceRaw: sim.sold === 0n ? '0' : ((sim.amountOut * 10n ** BigInt(token.decimals)) / sim.sold).toString(),
    soldRaw: sim.sold.toString(),
    sold: formatUnits(sim.sold, token.decimals),
    feePaidRaw: sim.feePaid.toString(),
    feePaid: formatUnits(sim.feePaid, token.decimals),
    ticksCrossed: sim.ticksCrossed,
    wordsFetched: sim.wordsFetched,
    ticksFetched: sim.ticksFetched,
    exhausted: sim.exhausted,
    verdict,
    warnings,
  };
}

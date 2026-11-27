// Uniswap V3 pool reads + exact tick-walk exit simulation.
// The walk mirrors UniswapV3Pool.swap (exact-input): cross initialized
// ticks one at a time, apply each tick's liquidityNet, stop when the bag
// is sold or the price limit is hit (pool exhausted).

import { ethCallBatch, uintAt, intAt, addressAt, padAddress } from './rpc.js';
import {
  Q96, MIN_SQRT_RATIO, MAX_SQRT_RATIO, MIN_TICK, MAX_TICK,
  getSqrtRatioAtTick, computeSwapStep,
  nextInitializedTickWithinOneWord, tickWordPos, floorDiv,
} from './v3math.js';

export const SLOT0 = '0x3850c7bd'; // slot0()
export const LIQUIDITY = '0x1a686502'; // liquidity()
export const V3_FEE = '0xddca3f43'; // fee()
export const TICK_SPACING = '0xd0c93a7c'; // tickSpacing()
export const V3_TOKEN0 = '0x0dfe1681'; // token0()
export const V3_TOKEN1 = '0xd21220a7'; // token1()
export const TICK_BITMAP = '0xe4741238'; // tickBitmap(int16)
export const TICKS = '0xf30dba93'; // ticks(int24)

function encodeInt16(n) {
  const v = BigInt(n) & ((1n << 16n) - 1n);
  return v.toString(16).padStart(64, '0');
}

function encodeInt24(n) {
  const v = BigInt(n) & ((1n << 24n) - 1n);
  return v.toString(16).padStart(64, '0');
}

export async function readV3Pool(rpcUrl, pool, block, fetchImpl = fetch) {
  const [slot0Raw, liquidityRaw, feeRaw, spacingRaw, token0Raw, token1Raw] =
    await ethCallBatch(rpcUrl, [
      { to: pool, data: SLOT0 },
      { to: pool, data: LIQUIDITY },
      { to: pool, data: V3_FEE },
      { to: pool, data: TICK_SPACING },
      { to: pool, data: V3_TOKEN0 },
      { to: pool, data: V3_TOKEN1 },
    ], block, fetchImpl);
  if (!slot0Raw || !liquidityRaw || !feeRaw || !spacingRaw || !token0Raw || !token1Raw) {
    throw new Error(`could not read V3 pool ${pool} (slot0/liquidity/fee/tickSpacing/token0/token1)`);
  }
  return {
    address: pool,
    type: 'v3',
    sqrtPriceX96: uintAt(slot0Raw, 0),
    tick: Number(intAt(slot0Raw, 1, 24)),
    liquidity: uintAt(liquidityRaw, 0),
    fee: Number(uintAt(feeRaw, 0)),
    tickSpacing: Number(uintAt(spacingRaw, 0)),
    token0: addressAt(token0Raw, 0),
    token1: addressAt(token1Raw, 0),
  };
}

// Spot price as an exact rational { num, den }: quote-token raw units per
// 1 sell-token raw unit, at the current sqrt price.
// price(token1 per token0) = sqrtPriceX96^2 / 2^192.
export function v3SpotPrice(sqrtPriceX96, sellIsToken0) {
  const p2 = sqrtPriceX96 * sqrtPriceX96;
  const q192 = Q96 * Q96;
  return sellIsToken0 ? { num: p2, den: q192 } : { num: q192, den: p2 };
}

export function priceImpactBps(amountIn, amountOut, spotPrice) {
  if (amountIn <= 0n || amountOut <= 0n) return 0n;
  // idealOut = amountIn * num / den
  // impactBps = 10000 - 10000 * amountOut * den / (amountIn * num)
  return 10000n - (10000n * amountOut * spotPrice.den) / (amountIn * spotPrice.num);
}

// A tick-walk over a live pool. Bitmap words and tick data are fetched in
// batches and cached; the walk only ever reads words/ticks it actually
// crosses, so a small swap costs a handful of RPC calls.
export class V3Walker {
  constructor(rpcUrl, pool, block, fetchImpl = fetch) {
    this.rpcUrl = rpcUrl;
    this.pool = pool;
    this.block = block;
    this.fetchImpl = fetchImpl;
    this.bitmap = new Map(); // wordPos -> BigInt
    this.ticks = new Map(); // tick -> liquidityNet (BigInt, signed)
    this.wordsFetched = 0;
    this.ticksFetched = 0;
  }

  async fetchBitmapWords(wordPositions) {
    const missing = wordPositions.filter((w) => !this.bitmap.has(w));
    if (missing.length === 0) return;
    const calls = missing.map((w) => ({ to: this.pool.address, data: TICK_BITMAP + encodeInt16(w) }));
    const results = await ethCallBatch(this.rpcUrl, calls, this.block, this.fetchImpl);
    results.forEach((raw, i) => {
      this.bitmap.set(missing[i], raw == null ? 0n : uintAt(raw, 0));
    });
    this.wordsFetched += missing.length;
  }

  async fetchTicks(tickList) {
    const missing = tickList.filter((t) => !this.ticks.has(t));
    if (missing.length === 0) return;
    const calls = missing.map((t) => ({ to: this.pool.address, data: TICKS + encodeInt24(t) }));
    const results = await ethCallBatch(this.rpcUrl, calls, this.block, this.fetchImpl);
    results.forEach((raw, i) => {
      this.ticks.set(missing[i], raw == null ? 0n : intAt(raw, 1, 128));
    });
    this.ticksFetched += missing.length;
  }

  // All initialized ticks inside one bitmap word, from its cached value.
  initializedTicksInWord(wordPos) {
    const word = this.bitmap.get(wordPos) ?? 0n;
    const out = [];
    let w = word;
    let bit = 0;
    while (w !== 0n) {
      if ((w & 1n) === 1n) out.push((wordPos * 256 + bit) * this.pool.tickSpacing);
      w >>= 1n;
      bit += 1;
    }
    return out;
  }

  // Find the next initialized tick from `tick` in the swap direction.
  // Returns { tickNext, initialized } or null when the walk ran past the
  // fetched words (caller prefetches more) / the tick bounds.
  nextTick(tick, zeroForOne) {
    const spacing = this.pool.tickSpacing;
    const compressed = floorDiv(BigInt(tick), BigInt(spacing));
    const wordPos = Number(compressed >> 8n);
    if (!this.bitmap.has(wordPos)) return null;
    const word = this.bitmap.get(wordPos);
    const found = nextInitializedTickWithinOneWord(tick, spacing, zeroForOne, word);
    if (found.initialized) return { tickNext: found.tickNext, initialized: true };
    // No initialized tick left in this word: the boundary tick of the
    // neighbouring word, uninitialized — the walk crosses it for free.
    // (Matches TickBitmap: lte returns the lowest tick of this word,
    // gt returns the first tick of the next word.)
    const boundary = zeroForOne
      ? wordPos * 256 * spacing
      : (wordPos + 1) * 256 * spacing;
    if (boundary < MIN_TICK || boundary > MAX_TICK) return { tickNext: zeroForOne ? MIN_TICK : MAX_TICK, initialized: false, atBound: true };
    return { tickNext: boundary, initialized: false };
  }

  // Simulate selling `amountIn` of `sellToken` through this pool.
  // Returns { amountOut, quoteToken, spotPrice, impactBps, feePaid,
  //   ticksCrossed, exhausted, partial, wordsFetched, ticksFetched }.
  // `exhausted` means the price hit its limit before the bag was sold
  // (the pool ran out of liquidity in this direction); `partial` means
  // amountOut only covers part of amountIn.
  // Note on ticksCrossed: this counts initialized ticks the walk
  // stepped through and applied. The on-chain Quoter counts one more
  // when a swap ends exactly on an initialized tick — the amountOut is
  // identical either way (verified to the wei against QuoterV2).
  async simulate(sellToken, amountIn) {
    const pool = this.pool;
    const sellIs0 = pool.token0.toLowerCase() === sellToken.toLowerCase();
    const zeroForOne = sellIs0;
    const quoteToken = sellIs0 ? pool.token1 : pool.token0;
    const spotPrice = v3SpotPrice(pool.sqrtPriceX96, sellIs0);
    const feePips = pool.fee;

    let sqrtPriceX96 = pool.sqrtPriceX96;
    let tick = pool.tick;
    let liquidity = pool.liquidity;
    let amountRemaining = amountIn;
    let amountOut = 0n;
    let feePaid = 0n;
    let ticksCrossed = 0;
    const limit = zeroForOne ? MIN_SQRT_RATIO + 1n : MAX_SQRT_RATIO - 1n;

    // Prefetch a window of bitmap words around the current tick so the
    // first steps need no extra round-trips. The walk moves toward
    // lower words when selling token0 (zeroForOne) and higher words
    // when selling token1.
    const startWord = tickWordPos(tick, pool.tickSpacing);
    const window = [];
    for (let d = zeroForOne ? -4 : 0; d <= (zeroForOne ? 0 : 4); d++) window.push(startWord + d);
    await this.fetchBitmapWords(window);

    let steps = 0;
    const MAX_STEPS = 1000;
    while (amountRemaining > 0n && sqrtPriceX96 !== limit) {
      if (++steps > MAX_STEPS) {
        throw new Error(`V3 walk crossed ${MAX_STEPS} ticks without finishing — bag too big for this pool's fetched range`);
      }
      let next = this.nextTick(tick, zeroForOne);
      if (next === null) {
        // Ran out of fetched bitmap: fetch the current word plus the
        // next 4 words in the direction of travel.
        const wordPos = tickWordPos(tick, pool.tickSpacing);
        const more = [wordPos];
        for (let i = 1; i <= 4; i++) more.push(zeroForOne ? wordPos - i : wordPos + i);
        await this.fetchBitmapWords(more);
        if (this.wordsFetched > 64) {
          throw new Error('V3 walk fetched 64 bitmap words without finishing — aborting');
        }
        next = this.nextTick(tick, zeroForOne);
        if (next === null) throw new Error('V3 walk could not find the next tick after prefetching');
      }
      const tickNext = Math.max(MIN_TICK, Math.min(MAX_TICK, next.tickNext));
      let sqrtPriceTarget = getSqrtRatioAtTick(tickNext);
      // Never walk past the price limit — the pool stops there.
      if (zeroForOne && sqrtPriceTarget < limit) sqrtPriceTarget = limit;
      if (!zeroForOne && sqrtPriceTarget > limit) sqrtPriceTarget = limit;

      if (next.initialized) {
        await this.fetchTicks([tickNext]);
        ticksCrossed += 1;
      }

      const step = computeSwapStep(sqrtPriceX96, sqrtPriceTarget, liquidity, amountRemaining, feePips);
      sqrtPriceX96 = step.sqrtRatioNextX96;
      amountRemaining -= step.amountIn + step.feeAmount;
      amountOut += step.amountOut;
      feePaid += step.feeAmount;

      if (sqrtPriceX96 === sqrtPriceTarget) {
        if (next.initialized) {
          let liquidityNet = this.ticks.get(tickNext) ?? 0n;
          if (zeroForOne) liquidityNet = -liquidityNet;
          liquidity = liquidity + liquidityNet;
          if (liquidity < 0n) throw new Error('V3 math: liquidity went negative — tick data mismatch');
        }
        tick = zeroForOne ? tickNext - 1 : tickNext;
      }
    }

    const sold = amountIn - amountRemaining;
    return {
      amountOut,
      quoteToken,
      spotPrice,
      impactBps: priceImpactBps(sold, amountOut, spotPrice),
      feePaid,
      feePct: feePips / 10000, // fee tier in percent (e.g. 0.05)
      feePips,
      ticksCrossed,
      sold,
      remaining: amountRemaining,
      exhausted: amountRemaining > 0n,
      partial: amountRemaining > 0n,
      wordsFetched: this.wordsFetched,
      ticksFetched: this.ticksFetched,
    };
  }
}

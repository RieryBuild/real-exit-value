// Uniswap V2 / PancakeSwap V2 constant-product exit math.
// Pure functions (testable without a network) + the pool reads.

import { ethCallBatch, uintAt, addressAt } from './rpc.js';

export const GET_RESERVES = '0x0902f1ac'; // getReserves()
export const V2_TOKEN0 = '0x0dfe1681'; // token0()
export const V2_TOKEN1 = '0xd21220a7'; // token1()

// Exact amount out for selling `amountIn` of the input token into the
// output token, constant-product with a fee taken from the input:
//   amountInWithFee = amountIn * (10000 - feeBps) / 10000
//   amountOut = reserveOut * amountInWithFee / (reserveIn + amountInWithFee)
export function v2AmountOut(amountIn, reserveIn, reserveOut, feeBps) {
  if (amountIn <= 0n) return 0n;
  if (reserveIn <= 0n || reserveOut <= 0n) throw new Error('V2 pool has an empty reserve — no price exists');
  const amountInWithFee = (amountIn * BigInt(10000 - feeBps)) / 10000n;
  return (reserveOut * amountInWithFee) / (reserveIn + amountInWithFee);
}

// Spot price as a rational: quote units (raw) per 1 sell-token unit (raw),
// i.e. reserveOut / reserveIn, kept exact as { num, den }.
export function v2SpotPrice(reserveIn, reserveOut) {
  if (reserveIn <= 0n || reserveOut <= 0n) throw new Error('V2 pool has an empty reserve — no price exists');
  return { num: reserveOut, den: reserveIn };
}

// Price impact of the swap vs the spot price, in basis points:
//   10000 * (1 - amountOut / (amountIn * spotPrice))
export function v2PriceImpactBps(amountIn, amountOut, reserveIn, reserveOut) {
  if (amountIn <= 0n || amountOut <= 0n) return 0n;
  // idealOut = amountIn * reserveOut / reserveIn  (exact rational)
  // impactBps = 10000 - 10000 * amountOut / idealOut
  //           = 10000 - 10000 * amountOut * reserveIn / (amountIn * reserveOut)
  const numerator = 10000n * amountOut * reserveIn;
  const denominator = amountIn * reserveOut;
  return 10000n - numerator / denominator;
}

export async function readV2Pool(rpcUrl, pool, block, fetchImpl = fetch) {
  const [reservesRaw, token0Raw, token1Raw] = await ethCallBatch(rpcUrl, [
    { to: pool, data: GET_RESERVES },
    { to: pool, data: V2_TOKEN0 },
    { to: pool, data: V2_TOKEN1 },
  ], block, fetchImpl);
  if (reservesRaw == null || token0Raw == null || token1Raw == null) {
    throw new Error(`could not read V2 pool ${pool} (getReserves/token0/token1)`);
  }
  return {
    address: pool,
    type: 'v2',
    token0: addressAt(token0Raw, 0),
    token1: addressAt(token1Raw, 0),
    reserve0: uintAt(reservesRaw, 0),
    reserve1: uintAt(reservesRaw, 1),
    blockTimestampLast: uintAt(reservesRaw, 2),
  };
}

// Simulate selling `amountIn` of `sellToken` through this V2 pool.
// Returns { amountOut, quoteToken, spotPrice, impactBps, feeBps }.
export function simulateV2(pool, sellToken, amountIn, feeBps) {
  const sellIs0 = pool.token0.toLowerCase() === sellToken.toLowerCase();
  const reserveIn = sellIs0 ? pool.reserve0 : pool.reserve1;
  const reserveOut = sellIs0 ? pool.reserve1 : pool.reserve0;
  const quoteToken = sellIs0 ? pool.token1 : pool.token0;
  const amountOut = v2AmountOut(amountIn, reserveIn, reserveOut, feeBps);
  return {
    amountOut,
    quoteToken,
    reserveIn,
    reserveOut,
    spotPrice: v2SpotPrice(reserveIn, reserveOut),
    impactBps: v2PriceImpactBps(amountIn, amountOut, reserveIn, reserveOut),
    feeBps,
  };
}

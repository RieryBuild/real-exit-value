// Uniswap V3 swap math, ported 1:1 from the V3 core contracts
// (TickMath, SqrtPriceMath, SwapMath — exact-input branch only) into
// pure BigInt. No network, no floats: every rounding rule matches the
// on-chain code, so a simulated swap can be checked against the on-chain
// Quoter and must agree to the wei (up to the Quoter's own rounding).
//
// References: v3-core contracts TickMath.sol, SqrtPriceMath.sol,
// SwapMath.sol, TickBitmap.sol. Only the exact-input path is implemented
// — this tool always sells a fixed input amount.

export const Q96 = 1n << 96n;
export const MAX_UINT160 = (1n << 160n) - 1n;
export const MAX_UINT256 = (1n << 256n) - 1n;
export const MIN_SQRT_RATIO = 4295128739n;
export const MAX_SQRT_RATIO = 1461446703485210103287273052203988822378723970342n;
export const MIN_TICK = -887272;
export const MAX_TICK = 887272;

export function mulDiv(a, b, denominator) {
  return (a * b) / denominator;
}

export function mulDivRoundingUp(a, b, denominator) {
  const prod = a * b;
  return (prod + denominator - 1n) / denominator;
}

// --- TickMath.getSqrtRatioAtTick ---

const TICK_RATIO = [
  [0x1, 0xfffcb933bd6fad37aa2d162d1a594001n],
  [0x2, 0xfff97272373d413259a46990580e213an],
  [0x4, 0xfff2e50f5f656932ef12357cf3c7fdccn],
  [0x8, 0xffe5caca7e10e4e61c3624eaa0941cd0n],
  [0x10, 0xffcb9843d60f6159c9db58835c926644n],
  [0x20, 0xff973b41fa98c081472e6896dfb254c0n],
  [0x40, 0xff2ea16466c96a3843ec78b326b52861n],
  [0x80, 0xfe5dee046a99a2a811c461f1969c3053n],
  [0x100, 0xfcbe86c7900a88aedcffc83b479aa3a4n],
  [0x200, 0xf987a7253ac413176f2b074cf7815e54n],
  [0x400, 0xf3392b0822b70005940c7a398e4b70f3n],
  [0x800, 0xe7159475a2c29b7443b29c7fa6e889d9n],
  [0x1000, 0xd097f3bdfd2022b8845ad8f792aa5826n],
  [0x2000, 0xa9f746462d870fdf8a65dc1f90e061e5n],
  [0x4000, 0x70d869a156d2a1b890bb3df62baf32f7n],
  [0x8000, 0x31be135f97d08fd981231505542fcfa6n],
  [0x10000, 0x9aa508b5b7a84e1c677de54f3e99bc9n],
  [0x20000, 0x5d6af8dedb81196699c329225ee605n],
  [0x40000, 0x2216e584f5fa1ea926041bedfe98n],
  [0x80000, 0x48a170391f7dc42444e8fa3n],
];

export function getSqrtRatioAtTick(tick) {
  if (!Number.isInteger(tick) || tick < MIN_TICK || tick > MAX_TICK) {
    throw new Error(`tick ${tick} out of range [${MIN_TICK}, ${MAX_TICK}]`);
  }
  const absTick = tick < 0 ? -tick : tick;
  let ratio = (absTick & 0x1) !== 0
    ? 0xfffcb933bd6fad37aa2d162d1a594001n
    : 0x100000000000000000000000000000000n;
  for (const [bit, magic] of TICK_RATIO.slice(1)) {
    if ((absTick & bit) !== 0) ratio = (ratio * magic) >> 128n;
  }
  if (tick > 0) ratio = MAX_UINT256 / ratio;
  // sqrtPriceX96 = ratio >> 32, rounded up when there is a remainder.
  const remainder = ratio % (1n << 32n);
  return (ratio >> 32n) + (remainder === 0n ? 0n : 1n);
}

// --- SqrtPriceMath ---

export function getAmount0Delta(sqrtRatioAX96, sqrtRatioBX96, liquidity, roundUp) {
  let a = sqrtRatioAX96;
  let b = sqrtRatioBX96;
  if (a > b) [a, b] = [b, a];
  const numerator1 = liquidity << 96n;
  const numerator2 = b - a;
  if (roundUp) {
    return mulDivRoundingUp(mulDivRoundingUp(numerator1, numerator2, b), 1n, a);
  }
  return mulDiv(numerator1, numerator2, b) / a;
}

export function getAmount1Delta(sqrtRatioAX96, sqrtRatioBX96, liquidity, roundUp) {
  let a = sqrtRatioAX96;
  let b = sqrtRatioBX96;
  if (a > b) [a, b] = [b, a];
  const delta = b - a;
  return roundUp
    ? mulDivRoundingUp(liquidity, delta, Q96)
    : mulDiv(liquidity, delta, Q96);
}

function getNextSqrtPriceFromAmount0RoundingUp(sqrtPX96, liquidity, amount, add) {
  if (amount === 0n) return sqrtPX96;
  const numerator1 = liquidity << 96n;
  if (add) {
    return mulDivRoundingUp(numerator1, sqrtPX96, numerator1 + amount * sqrtPX96);
  }
  const denominator = numerator1 - amount * sqrtPX96;
  if (denominator <= 0n) throw new Error('V3 math: amount0 exceeds available liquidity');
  return mulDivRoundingUp(numerator1, sqrtPX96, denominator);
}

function getNextSqrtPriceFromAmount1RoundingDown(sqrtPX96, liquidity, amount, add) {
  if (add) {
    const delta = amount <= MAX_UINT160
      ? (amount << 96n) / liquidity
      : mulDiv(amount, Q96, liquidity);
    return sqrtPX96 + delta;
  }
  const quotient = amount <= MAX_UINT160
    ? (amount << 96n) / liquidity
    : mulDiv(amount, Q96, liquidity);
  if (sqrtPX96 <= quotient) throw new Error('V3 math: amount1 exceeds available liquidity');
  return sqrtPX96 - quotient;
}

export function getNextSqrtPriceFromInput(sqrtPX96, liquidity, amountIn, zeroForOne) {
  if (sqrtPX96 <= 0n) throw new Error('V3 math: sqrt price must be positive');
  if (liquidity <= 0n) throw new Error('V3 math: liquidity must be positive');
  return zeroForOne
    ? getNextSqrtPriceFromAmount0RoundingUp(sqrtPX96, liquidity, amountIn, true)
    : getNextSqrtPriceFromAmount1RoundingDown(sqrtPX96, liquidity, amountIn, true);
}

// --- SwapMath.computeSwapStep (exact input only) ---

export function computeSwapStep(sqrtRatioCurrentX96, sqrtRatioTargetX96, liquidity, amountRemaining, feePips) {
  const zeroForOne = sqrtRatioCurrentX96 >= sqrtRatioTargetX96;
  const fee = BigInt(feePips);
  const amountRemainingLessFee = mulDiv(amountRemaining, 1000000n - fee, 1000000n);

  let amountIn = zeroForOne
    ? getAmount0Delta(sqrtRatioTargetX96, sqrtRatioCurrentX96, liquidity, true)
    : getAmount1Delta(sqrtRatioCurrentX96, sqrtRatioTargetX96, liquidity, true);

  let sqrtRatioNextX96;
  if (amountRemainingLessFee >= amountIn) {
    sqrtRatioNextX96 = sqrtRatioTargetX96;
  } else {
    sqrtRatioNextX96 = getNextSqrtPriceFromInput(
      sqrtRatioCurrentX96, liquidity, amountRemainingLessFee, zeroForOne,
    );
  }

  const max = sqrtRatioTargetX96 === sqrtRatioNextX96;

  let amountOut;
  if (zeroForOne) {
    amountIn = (max) ? amountIn : getAmount0Delta(sqrtRatioNextX96, sqrtRatioCurrentX96, liquidity, true);
    amountOut = getAmount1Delta(sqrtRatioNextX96, sqrtRatioCurrentX96, liquidity, false);
  } else {
    amountIn = (max) ? amountIn : getAmount1Delta(sqrtRatioCurrentX96, sqrtRatioNextX96, liquidity, true);
    amountOut = getAmount0Delta(sqrtRatioCurrentX96, sqrtRatioNextX96, liquidity, false);
  }

  let feeAmount;
  if (sqrtRatioNextX96 !== sqrtRatioTargetX96) {
    // Did not reach the target: the unspent remainder is all fee.
    feeAmount = amountRemaining - amountIn;
  } else {
    feeAmount = mulDivRoundingUp(amountIn, fee, 1000000n - fee);
  }

  return { sqrtRatioNextX96, amountIn, amountOut, feeAmount };
}

// --- TickBitmap.nextInitializedTickWithinOneWord ---
// Pure version: the caller supplies the 256-bit bitmap word for `wordPos`.
// Returns { tickNext, initialized } for the direction, or null when the
// word holds no initialized tick in that direction.

export function floorDiv(a, b) {
  // BigInt division truncates toward zero; floor it for negative a.
  const q = a / b;
  return (a % b !== 0n && ((a < 0n) !== (b < 0n))) ? q - 1n : q;
}

export function nextInitializedTickWithinOneWord(tick, tickSpacing, zeroForOne, bitmapWord) {
  const compressed = floorDiv(BigInt(tick), BigInt(tickSpacing));
  const wordPos = compressed >> 8n; // arithmetic shift: floors for negatives
  const bitPos = Number(((compressed % 256n) + 256n) % 256n);
  let masked;
  if (zeroForOne) {
    // Bits at or below bitPos.
    const mask = (1n << BigInt(bitPos + 1)) - 1n;
    masked = bitmapWord & mask;
    if (masked === 0n) return { tickNext: null, initialized: false, wordPos: Number(wordPos) };
    // Highest set bit.
    let bit = -1;
    let m = masked;
    while (m !== 0n) { bit += 1; m >>= 1n; }
    const tickNext = (Number(wordPos) * 256 + bit) * tickSpacing;
    return { tickNext, initialized: true, wordPos: Number(wordPos) };
  }
  // Bits strictly above bitPos.
  const mask = ~((1n << BigInt(bitPos + 1)) - 1n) & ((1n << 256n) - 1n);
  masked = bitmapWord & mask;
  if (masked === 0n) return { tickNext: null, initialized: false, wordPos: Number(wordPos) };
  // Lowest set bit.
  let bit = 0;
  let m = masked;
  while ((m & 1n) === 0n) { bit += 1; m >>= 1n; }
  const tickNext = (Number(wordPos) * 256 + bit) * tickSpacing;
  return { tickNext, initialized: true, wordPos: Number(wordPos) };
}

// Word position of a tick in the bitmap (floor division, tickSpacing units).
export function tickWordPos(tick, tickSpacing) {
  return Number(floorDiv(floorDiv(BigInt(tick), BigInt(tickSpacing)), 256n));
}

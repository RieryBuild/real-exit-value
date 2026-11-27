# real-exit-value

Your portfolio tracker says the bag is worth $X. What do you actually get
when you sell all of it, in one swap, right now?

Usually less — sometimes catastrophically less. A token can show a $50k
paper value while the only pool holding it has $200 of liquidity, so the
first 10% of your bag eats the whole pool and the rest sells for dust.
This CLI simulates selling the **full bag** before you touch the swap
button, and tells you what survives: paper value vs real exit, price
impact, pool fee, gas — and a verdict.

```text
$ real-exit-value --amount 10000 --token 0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82 --pool auto --chain bsc

✅ EXITABLE — you keep 99.55% of the paper value
  bag      10000 Cake (--amount)
  pool     V2 0x0ed7e52944161450477ee417de9cd3a859b14fd0 (BNB Smart Chain, block 135964274)
           fee 0.25% · reserves 514833941825… / 145857821007… (raw)
  spot     1 Cake = 0.0028331 WBNB
  paper    28.331042139596459454 WBNB  (bag × spot — what the portfolio tracker shows)
  exit     28.205565744522339642 WBNB  (full-bag swap, before gas)
  gas      ~0.000009 WBNB  (0.000009 BNB @ 50000000 wei, ~180000 gas)
  net exit 28.205556744522339642 WBNB
  impact   0.45%  (effective price 1 Cake = 0.00282055 WBNB)
  pool fee 25 Cake

you keep almost all of it — sell whenever
```

That one is fine. This is what the tool is for — the one that isn't
(illustrative output, not a real token — the shape of a bad exit):

```text
$ real-exit-value 0x…wallet… --token 0x…thin-token… --pool 0x…thin-pair… --chain bsc

⛔ TRAP — you keep 31% of the paper value
  paper    52,400 USDT
  exit     16,300 USDT
  impact   68%
the paper value is a mirage — selling the full bag destroys most of it
```

## How it works

- **V2 pools** (Uniswap V2 / PancakeSwap V2): exact constant-product math
  with the pool fee taken from the input. No approximations.
- **V3 pools** (Uniswap V3 / PancakeSwap V3): an exact tick-walk. The
  simulator reads `slot0`, `liquidity`, `fee` and `tickSpacing`, then
  walks the `tickBitmap` tick by tick, applying each tick's `liquidityNet`
  exactly the way the pool's own `swap` does — same `TickMath`,
  `SqrtPriceMath` and `SwapMath`, same rounding rules, all in BigInt.
  Nothing is priced off an API; every number comes from the chain at one
  pinned block.
- **Gas** is priced from the live `eth_gasPrice` and deducted when the
  exit token is the wrapped native (1:1 with the gas token). When it
  isn't, gas is reported separately and never silently subtracted.
- **Verdict bands** (share of paper value that survives, after gas):
  `≥95%` EXITABLE · `80–95%` COSTLY · `50–80%` THIN · `<50%` TRAP.
  A pool that runs out of liquidity mid-swap reports a partial fill
  instead of a number.

## Install & use

Node 18+, zero dependencies.

```sh
git clone https://github.com/RieryBuild/real-exit-value
cd real-exit-value
node src/cli.js --help
```

```text
real-exit-value <wallet> --token <token> --pool <pool|auto> [options]
real-exit-value --amount <human> --token <token> --pool <pool|auto> [options]

  <wallet>        address holding the bag (balance is read on-chain)
  --amount <n>    instead of a wallet: simulate selling n tokens
  --token <addr>  token to sell (ERC-20)
  --pool <addr>   V2 pair or V3 pool to sell through (type auto-detected)
  --pool auto     find the pool via the factory (needs --quote; V2 first, then V3)
  --quote <addr>  token you exit into (default: WBNB on BSC, WETH on Ethereum)
  --fee-tier <n>  V3 fee tier for --pool auto (default 3000 on Ethereum, 500 on BSC)
  --fee-bps <n>   V2 swap fee in bps (default 25 on BSC, 30 on Ethereum)
  --type v2|v3    skip pool-type detection
  --chain <name>  bsc (default) or ethereum
  --rpc <url>     override the default public RPC
  --json          print the full result as JSON
```

Read-only: the only chain calls are `eth_call`, `eth_blockNumber`,
`eth_gasPrice` and `eth_getCode`. Nothing is signed, nothing is sent.

## Examples

All three are real, run live, and pinned to a block — the JSON files
carry every input and output so you can re-run them yourself.

**1. CAKE → WBNB, PancakeSwap V2, BSC** ([`examples/cake-wbnb-v2.json`](examples/cake-wbnb-v2.json),
block 135964274): 10,000 CAKE, paper 28.331 WBNB, exit 28.206 WBNB,
impact 0.45%, keep 99.55% — EXITABLE.

```sh
node src/cli.js --amount 10000 \
  --token 0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82 \
  --pool auto --chain bsc
```

**2. WETH → USDC, Uniswap V3 0.05%, Ethereum** ([`examples/weth-usdc-v3.json`](examples/weth-usdc-v3.json),
block 26503769): 10 WETH, paper 17,285.20 USDC, exit 17,274.73 USDC,
impact 0.07%, keep 99.93% — EXITABLE.

```sh
node src/cli.js --amount 10 \
  --token 0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2 \
  --pool 0x88e6A0c2dDD26FEEb64F039a2c41296FcB3f5640 \
  --quote 0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48 \
  --chain ethereum
```

**3. UNI → WETH, Uniswap V3 0.3%, Ethereum** ([`examples/uni-weth-v3.json`](examples/uni-weth-v3.json),
block 26503770): 1,000 UNI, paper 2.8066 WETH, exit 2.7974 WETH,
impact 0.33%, keep 99.67% — EXITABLE.

```sh
node src/cli.js --amount 1000 \
  --token 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984 \
  --pool 0x1d42064Fc4Beb5F8aAF85f4617ae8B3b5B8bd801 \
  --chain ethereum
```

## Is the V3 math right?

The tick-walk was checked against the on-chain QuoterV2
(`0x61fFE014bA17989E743c5F6cB21bF9697530B21e`, `quoteExactInputSingle`)
at the same blocks as examples 2 and 3:

| swap | this tool | QuoterV2 | difference |
|---|---|---|---|
| 10 WETH → USDC | 17,274,726,803 | 17,274,726,803 | **0 wei** |
| 1000 UNI → WETH | 2,797,411,436,233,455,180 | 2,797,411,436,233,455,180 | **0 wei** |

Exact to the wei, both directions of the walk. (The quoter's
"initialized ticks crossed" count can differ by one from this tool's —
it counts a tick the swap ends exactly on; the amounts are what matter
and they agree exactly.)

The unit tests cover the rest: `TickMath` vectors (tick 0 is exactly
2^96; ticks ±887272 are exactly `MIN/MAX_SQRT_RATIO`; the reciprocal
identity), `SwapMath` fee accounting (input + fee == amount spent, to
the wei), V2 constant-product vectors, and a full mocked V3 walk
including the pool-exhaustion case. Run them with `npm test` (33 tests).

## When to use it

- Before aping a low-cap token: is the paper value real or is the pool
  $200 deep?
- Before claiming an airdrop: will the full claim survive the only pool?
- After a big unlock or listing: how much of the bag can leave in one
  transaction, and is it worth splitting?

## Limits

- One pool per run — no multi-hop routing. If the real exit is a
  two-hop route, this understates it; check the deepest single pool.
- The simulation assumes nobody else trades in the same block and the
  pool state doesn't change between the read and your swap.
- Public RPCs rate-limit: reads retry a few times with backoff, but a
  heavily throttled endpoint will still be slow. Pass `--rpc` to use
  your own node.
- V3 fee tiers for `--pool auto` default to 3000 (Ethereum) / 500 (BSC);
  pass `--fee-tier` when the pool you want is a different tier.

## License

MIT — see [LICENSE](LICENSE).

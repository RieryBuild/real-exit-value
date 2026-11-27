#!/usr/bin/env node
// real-exit-value — sell the whole bag in simulation first.
//
//   real-exit-value <wallet> --token <addr> --pool <addr|auto> [--chain bsc|ethereum]
//   real-exit-value --amount 10000 --token <addr> --pool <addr> [--chain ...]
//
// Read-only: every chain call is eth_call / eth_blockNumber / eth_gasPrice.
// Nothing is signed, nothing is sent.

import { evaluateExit } from './exit.js';
import { formatReport, formatJson } from './report.js';

const ADDR = /^0x[0-9a-fA-F]{40}$/;

function usage() {
  return `real-exit-value — what is your full bag actually worth if you sell it all now?

USAGE
  real-exit-value <wallet> --token <token> --pool <pool|auto> [options]
  real-exit-value --amount <human> --token <token> --pool <pool|auto> [options]

  <wallet>        address holding the bag (balance is read on-chain)
  --amount <n>    instead of a wallet: simulate selling n tokens
  --token <addr>  token to sell (ERC-20)
  --pool <addr>   V2 pair or V3 pool to sell through (auto-detected type)
  --pool auto     find the pool via the factory (needs --quote; V2 first, then V3)
  --quote <addr>  token you exit into (default: WBNB on BSC, WETH on Ethereum)
  --fee-tier <n>  V3 fee tier for --pool auto (default 3000 on Ethereum, 500 on BSC)
  --fee-bps <n>   V2 swap fee in bps (default 25 on BSC, 30 on Ethereum)
  --type v2|v3    skip pool-type detection
  --chain <name>  bsc (default) or ethereum
  --rpc <url>     override the default public RPC
  --json          print the full result as JSON

EXAMPLES
  real-exit-value 0xd8dA6BF26964aF9D7eEd9e03E53415D37aA96045 --token 0x1f9840a85d5aF5bf1D1762F925BDADdC4201F984 --pool auto --chain ethereum
  real-exit-value --amount 10000 --token 0x0E09FaBB73Bd3Ade0a17ECC321fD13a19e81cE82 --pool auto --chain bsc`;
}

function parseArgs(argv) {
  const opts = { chain: 'bsc', pool: null, token: null, quote: null, wallet: null, amount: null };
  const positional = [];
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') return { help: true };
    if (a === '--json') { opts.json = true; continue; }
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const val = argv[++i];
      if (val == null || val.startsWith('--')) throw new Error(`missing value for ${a}`);
      if (key === 'token' || key === 'pool' || key === 'quote' || key === 'rpc') opts[key] = val;
      else if (key === 'amount') opts.amount = val;
      else if (key === 'chain') opts.chain = val.toLowerCase();
      else if (key === 'type') opts.type = val.toLowerCase();
      else if (key === 'fee-tier') opts.feeTier = Number(val);
      else if (key === 'fee-bps') opts.feeBps = Number(val);
      else throw new Error(`unknown flag ${a}`);
      continue;
    }
    positional.push(a);
  }
  if (positional.length > 1) throw new Error('expected at most one positional argument (the wallet)');
  if (positional.length === 1) opts.wallet = positional[0];
  return opts;
}

function fail(message) {
  console.error(`error: ${message}\n\n${usage()}`);
  process.exit(2);
}

async function main() {
  let opts;
  try {
    opts = parseArgs(process.argv.slice(2));
  } catch (e) {
    fail(e.message);
  }
  if (opts.help) {
    console.log(usage());
    return;
  }
  if (!opts.token) fail('--token is required');
  if (!ADDR.test(opts.token)) fail(`--token "${opts.token}" is not an address`);
  if (!opts.pool) fail('--pool is required (an address, or "auto")');
  if (opts.pool !== 'auto' && !ADDR.test(opts.pool)) fail(`--pool "${opts.pool}" is not an address or "auto"`);
  if (opts.wallet && !ADDR.test(opts.wallet)) fail(`wallet "${opts.wallet}" is not an address`);
  if (opts.wallet && opts.amount != null) fail('pass either a wallet or --amount, not both');
  if (!opts.wallet && opts.amount == null) fail('pass a wallet address or --amount');
  if (opts.quote && !ADDR.test(opts.quote)) fail(`--quote "${opts.quote}" is not an address`);
  if (opts.type && opts.type !== 'v2' && opts.type !== 'v3') fail('--type must be v2 or v3');
  if (opts.feeTier != null && ![100, 500, 2500, 3000, 10000].includes(opts.feeTier)) {
    fail(`--fee-tier ${opts.feeTier} is not a standard V3 tier (100/500/2500/3000/10000)`);
  }
  if (opts.feeBps != null && (!Number.isInteger(opts.feeBps) || opts.feeBps < 0 || opts.feeBps >= 10000)) {
    fail('--fee-bps must be an integer in [0, 10000)');
  }

  try {
    const result = await evaluateExit(opts);
    console.log(opts.json ? formatJson(result) : formatReport(result));
  } catch (e) {
    console.error(`error: ${e.message}`);
    process.exit(1);
  }
}

main();

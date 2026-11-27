// Chain configuration. Public RPCs only — no API key needed.
// The defaults below were verified reachable from a plain host on
// 2026-11-27; override with --rpc if your network blocks one of them.

export const CHAINS = {
  bsc: {
    id: 56,
    name: 'BNB Smart Chain',
    native: 'BNB',
    rpc: 'https://bsc-rpc.publicnode.com',
    wrappedNative: '0xbb4CdB9CBd36B01bD1cBaEBF2De08d9173bc095c', // WBNB
    v2Factory: '0xcA143Ce32Fe78f1f7019d7d551a6402fC5350c73', // PancakeSwap V2 (verified 2026-11-27: factory ends ...c73, not ...c6)
    v2FeeBps: 25,
    v2FactoryInitCodeHash: null, // use getPair(), not CREATE2
    v3Factory: '0x0BFbCF9fa4f9C56B0F40a671Ad40E0805A091865', // PancakeSwap V3
    v3FeeTiers: [100, 500, 2500, 10000],
    quoterV2: null,
    gasUnitsV2: 180000n,
    gasUnitsV3: 250000n,
  },
  ethereum: {
    id: 1,
    name: 'Ethereum',
    native: 'ETH',
    rpc: 'https://ethereum-rpc.publicnode.com',
    wrappedNative: '0xC02aaA39b223FE8D0A0e5C4F27eAD9083C756Cc2', // WETH
    v2Factory: '0x5c69bee701ef814a2b6a3edd4b1652cb9cc5aa6f', // Uniswap V2 (verified 2026-11-27: ends ...cb9cc5aa6f; the often-misremembered ...cb7eb5aa16 has no code)
    v2FeeBps: 30,
    v3Factory: '0x1F98431c8aD98523631AE4a59f267346ea31F984', // Uniswap V3 (verified 2026-11-27 — ends ...346ea31F984, not ...22b5b2aA4eDc)
    v3FeeTiers: [100, 500, 3000, 10000],
    quoterV2: '0x61fFE014bA17989E743c5F6cB21bF9697530B21e', // QuoterV2 (verified 2026-11-27)
    gasUnitsV2: 180000n,
    gasUnitsV3: 250000n,
  },
};

export function getChain(name) {
  const chain = CHAINS[name?.toLowerCase()];
  if (!chain) {
    throw new Error(`unknown chain "${name}" — supported: ${Object.keys(CHAINS).join(', ')}`);
  }
  return chain;
}

// Uniswap V3 factory getPool(address,address,uint24) — 0x1698ee82
export const V3_GET_POOL = '0x1698ee82';
// Uniswap/Pancake V2 factory getPair(address,address) — 0xe6a43905
export const V2_GET_PAIR = '0xe6a43905';

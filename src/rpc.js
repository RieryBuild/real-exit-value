// Minimal JSON-RPC client over fetch. No dependencies.
//
// Reads are done as one batched POST wherever possible: a V3 tick-walk can
// need dozens of tick reads, and sequential round-trips would make the CLI
// unusable on a slow public RPC. Batches are chunked so a single request
// stays small enough for public RPCs to accept.

export class RpcError extends Error {
  constructor(message) {
    super(message);
    this.name = 'RpcError';
  }
}

export function toHexQuantity(value) {
  return '0x' + BigInt(value).toString(16);
}

export function padAddress(address) {
  return '0x' + '000000000000000000000000' + address.toLowerCase().replace(/^0x/, '');
}

export function encodeCall(selector, ...args) {
  return selector + args.map((a) => a.replace(/^0x/, '')).join('');
}

async function postJson(rpcUrl, body, fetchImpl) {
  // Public RPCs rate-limit bursts (HTTP 429) and occasionally 5xx.
  // Retry those a few times with backoff; anything else fails fast.
  let lastError;
  for (let attempt = 0; attempt < 4; attempt++) {
    try {
      const res = await fetchImpl(rpcUrl, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      });
      if (res.status === 429 || (res.status >= 500 && res.status < 600)) {
        lastError = new RpcError(`RPC HTTP ${res.status} from ${rpcUrl}`);
      } else if (!res.ok) {
        throw new RpcError(`RPC HTTP ${res.status} from ${rpcUrl}`);
      } else {
        return res.json();
      }
    } catch (e) {
      if (e instanceof RpcError && !/HTTP (429|5\d\d)/.test(e.message)) throw e;
      lastError = e;
    }
    await new Promise((r) => setTimeout(r, 1000 * 2 ** attempt));
  }
  throw lastError;
}

// One eth_call, returned as raw hex (or null on an empty response).
export async function ethCall(rpcUrl, to, data, block = 'latest', fetchImpl = fetch) {
  const json = await postJson(rpcUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'eth_call',
    params: [{ to, data }, block],
  }, fetchImpl);
  if (json.error) throw new RpcError(`eth_call to ${to} failed: ${json.error.message}`);
  if (json.result === '0x' || json.result == null) return null;
  return json.result;
}

// Batch of eth_calls in a single POST. `calls` is [{ to, data }].
// Returns an array of raw hex results (null per call that returned empty).
// A call that reverts comes back as null too — callers that need to tell
// "empty" apart from "reverted" should probe with a single ethCall first.
export async function ethCallBatch(rpcUrl, calls, block = 'latest', fetchImpl = fetch, chunkSize = 50) {
  const results = [];
  for (let i = 0; i < calls.length; i += chunkSize) {
    const chunk = calls.slice(i, i + chunkSize);
    const payload = chunk.map((c, j) => ({
      jsonrpc: '2.0',
      id: j + 1,
      method: 'eth_call',
      params: [{ to: c.to, data: c.data }, block],
    }));
    const json = await postJson(rpcUrl, payload, fetchImpl);
    const list = Array.isArray(json) ? json : [json];
    for (const item of list) {
      if (item.error) {
        // A reverted call inside a batch must not kill the whole batch:
        // V2/V3 pool-type detection relies on one of the two probes failing.
        results.push(null);
      } else if (item.result === '0x' || item.result == null) {
        results.push(null);
      } else {
        results.push(item.result);
      }
    }
  }
  return results;
}

export async function ethBlockNumber(rpcUrl, fetchImpl = fetch) {
  const json = await postJson(rpcUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'eth_blockNumber',
    params: [],
  }, fetchImpl);
  if (json.error) throw new RpcError(`eth_blockNumber failed: ${json.error.message}`);
  return BigInt(json.result);
}

export async function ethGasPrice(rpcUrl, fetchImpl = fetch) {
  const json = await postJson(rpcUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'eth_gasPrice',
    params: [],
  }, fetchImpl);
  if (json.error) throw new RpcError(`eth_gasPrice failed: ${json.error.message}`);
  return BigInt(json.result);
}

export async function ethGetCode(rpcUrl, address, block = 'latest', fetchImpl = fetch) {
  const json = await postJson(rpcUrl, {
    jsonrpc: '2.0',
    id: 1,
    method: 'eth_getCode',
    params: [address, block],
  }, fetchImpl);
  if (json.error) throw new RpcError(`eth_getCode failed: ${json.error.message}`);
  return json.result;
}

// --- ABI decoding helpers (all values are big-endian 32-byte words) ---

export function wordAt(hex, index) {
  const body = hex.slice(2);
  return '0x' + body.slice(index * 64, index * 64 + 64);
}

export function uintAt(hex, index) {
  return BigInt(wordAt(hex, index));
}

// Signed int128/int256 stored in a 32-byte word.
export function intAt(hex, index, bits = 256) {
  const v = BigInt(wordAt(hex, index));
  const mod = 1n << BigInt(bits);
  return v >= (1n << BigInt(bits - 1)) ? v - mod : v;
}

export function addressAt(hex, index) {
  return '0x' + wordAt(hex, index).slice(-40);
}

export function boolAt(hex, index) {
  return uintAt(hex, index) !== 0n;
}

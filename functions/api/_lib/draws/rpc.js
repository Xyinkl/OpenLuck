import { CHAIN_ID } from './config.js';
import { ApiError } from './errors.js';
import { parseQuantity, toQuantity } from './util.js';

const RPC_TIMEOUT_MS = 8000;

export class RpcError extends Error {
  constructor(code, message, options = {}) {
    super(message);
    this.name = 'RpcError';
    this.code = code;
    this.retryable = options.retryable !== false;
  }
}

async function rpcCall(config, method, params) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), RPC_TIMEOUT_MS);
  let response;
  try {
    response = await fetch(config.rpcUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
      signal: controller.signal,
    });
  } catch (error) {
    throw new RpcError('RPC_UNAVAILABLE', `RPC request failed (${error && error.name === 'AbortError' ? 'timeout' : 'network'}).`);
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    throw new RpcError('RPC_HTTP_ERROR', `RPC returned HTTP ${response.status}.`);
  }

  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new RpcError('RPC_BAD_RESPONSE', 'RPC returned a non-JSON response.', { retryable: false });
  }

  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new RpcError('RPC_BAD_RESPONSE', 'RPC returned an invalid JSON-RPC envelope.', { retryable: false });
  }
  if (payload.error) {
    // Never surface provider text: it can contain a private endpoint, API key,
    // or other operator detail. The public contract only exposes a stable code.
    throw new RpcError('RPC_PROVIDER_ERROR', 'RPC provider returned an error.');
  }
  if (payload.id !== 1) {
    throw new RpcError('RPC_BAD_RESPONSE', 'RPC response id mismatch.', { retryable: false });
  }
  return payload.result;
}

export function rpcErrorToApiError(error) {
  if (error instanceof ApiError) return error;
  if (error instanceof RpcError) {
    return new ApiError(error.retryable ? 503 : 502, error.code, error.message, { retryable: error.retryable });
  }
  return error;
}

/** Verify the trusted RPC is Ethereum mainnet and return the current head. */
export async function getChainContext(config) {
  const chainId = parseQuantity(await rpcCall(config, 'eth_chainId', []));
  if (chainId !== CHAIN_ID) {
    throw new RpcError('RPC_WRONG_CHAIN', `RPC is not Ethereum mainnet (chainId=${chainId}).`, { retryable: false });
  }
  const head = parseQuantity(await rpcCall(config, 'eth_blockNumber', []));
  if (head === null) {
    throw new RpcError('RPC_BAD_RESPONSE', 'RPC returned an invalid block height.', { retryable: false });
  }
  return { chainId, head };
}

/**
 * Fetch a block by number. Returns null when the block is unknown yet.
 * Rejects responses whose number/hash/timestamp are inconsistent with the
 * requested height instead of trusting the provider.
 */
export async function getBlockByNumber(config, number) {
  const raw = await rpcCall(config, 'eth_getBlockByNumber', [toQuantity(number), false]);
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RpcError('RPC_BAD_BLOCK', 'RPC returned an invalid block payload.', { retryable: false });
  }
  const returnedNumber = parseQuantity(raw.number);
  if (returnedNumber !== number) {
    throw new RpcError('RPC_BAD_BLOCK', 'RPC returned a different block number than requested.', { retryable: false });
  }
  if (typeof raw.hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(raw.hash)) {
    throw new RpcError('RPC_BAD_BLOCK', 'RPC returned an invalid block hash.', { retryable: false });
  }
  const timestamp = parseQuantity(raw.timestamp);
  if (timestamp === null) {
    throw new RpcError('RPC_BAD_BLOCK', 'RPC returned an invalid block timestamp.', { retryable: false });
  }
  return { number, hash: raw.hash.toLowerCase(), timestamp };
}

/**
 * Fetch the finalized block. Returns null when the provider has no finalized
 * tag yet. A malformed response is an error, never silently treated as finality:
 * settlement must not complete on an unverified height or hash.
 */
export async function getFinalizedBlock(config) {
  const raw = await rpcCall(config, 'eth_getBlockByNumber', ['finalized', false]);
  if (raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new RpcError('RPC_BAD_RESPONSE', 'RPC returned an invalid finalized block payload.');
  }
  const number = parseQuantity(raw.number);
  if (number === null) {
    throw new RpcError('RPC_BAD_RESPONSE', 'RPC returned an invalid finalized block number.');
  }
  if (typeof raw.hash !== 'string' || !/^0x[0-9a-fA-F]{64}$/.test(raw.hash)) {
    throw new RpcError('RPC_BAD_RESPONSE', 'RPC returned an invalid finalized block hash.');
  }
  return { number, hash: raw.hash.toLowerCase() };
}

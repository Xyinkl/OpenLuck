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
    const detail = typeof payload.error.message === 'string' ? payload.error.message.slice(0, 200) : 'unknown error';
    throw new RpcError('RPC_PROVIDER_ERROR', `RPC provider error: ${detail}`);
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

/** Finalized head is a best-effort signal; null means "unknown, use confirmations". */
export async function getFinalizedBlockNumber(config) {
  try {
    const raw = await rpcCall(config, 'eth_getBlockByNumber', ['finalized', false]);
    if (!raw || typeof raw !== 'object') return null;
    return parseQuantity(raw.number);
  } catch {
    return null;
  }
}
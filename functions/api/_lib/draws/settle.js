import { ascendingCopy, buildAssignments, computeResultDigest, selectWinnerOrder } from './algorithm.js';
import {
  getBlockByNumber,
  getChainContext,
  getFinalizedBlockNumber,
  RpcError,
  rpcErrorToApiError,
} from './rpc.js';
import { markFailed, persistSettlement, recordAttempt, getDraw } from './store.js';

function nowIso() {
  return new Date().toISOString();
}

/**
 * Idempotent settlement step. Called only by the authenticated settle endpoint
 * (Snowball polling). A browser being closed does not matter: the draw row is
 * durable and every call re-derives the same result.
 *
 * Status policy:
 *   pending     — target block not yet confirmed enough (or RPC is retryably down)
 *   provisional — block hash verified, confirmations >= minimum, not finalized
 *   completed   — target block finalized (or confirmations >= finality fallback)
 *   failed      — terminal protocol error (e.g. pre-finality reorg); never redrawn
 */
export async function settleDraw(db, config, draw) {
  if (draw.status === 'completed' || draw.status === 'failed') {
    return { draw, updated: false };
  }

  let head;
  try {
    ({ head } = await getChainContext(config));
  } catch (error) {
    if (error instanceof RpcError && error.retryable) {
      await recordAttempt(db, { id: draw.id, error: error.code, updatedAt: nowIso() });
      return { draw: await reload(db, draw.id), updated: false, rpcError: error.code };
    }
    throw rpcErrorToApiError(error);
  }

  const confirmations = head >= draw.targetBlock ? head - draw.targetBlock + 1 : 0;
  if (confirmations < config.minConfirmations) {
    await recordAttempt(db, { id: draw.id, error: 'AWAITING_CONFIRMATIONS', updatedAt: nowIso() });
    return { draw: await reload(db, draw.id), updated: false };
  }

  let block;
  try {
    block = await getBlockByNumber(config, draw.targetBlock);
  } catch (error) {
    if (error instanceof RpcError && error.retryable) {
      await recordAttempt(db, { id: draw.id, error: error.code, updatedAt: nowIso() });
      return { draw: await reload(db, draw.id), updated: false, rpcError: error.code };
    }
    throw rpcErrorToApiError(error);
  }
  if (!block) {
    await recordAttempt(db, { id: draw.id, error: 'BLOCK_NOT_AVAILABLE', updatedAt: nowIso() });
    return { draw: await reload(db, draw.id), updated: false };
  }

  // A stored hash never changes to a different block. This forbids re-drawing
  // after a pre-finality reorg; the draw becomes terminal instead.
  if (draw.blockHash && draw.blockHash !== block.hash) {
    await markFailed(db, { id: draw.id, error: 'CHAIN_REORG', updatedAt: nowIso() });
    return { draw: await reload(db, draw.id), updated: true };
  }

  const prizeSlots = JSON.parse(draw.prizeSlotsJson);
  const winnerOrder = await selectWinnerOrder(block.hash.slice(2), draw.total, draw.count);
  const winners = ascendingCopy(winnerOrder);
  const assignments = buildAssignments(winnerOrder, prizeSlots);
  const resultDigest = await computeResultDigest({
    targetBlock: draw.targetBlock,
    blockHash: block.hash,
    total: draw.total,
    count: draw.count,
    prizeDigest: draw.prizeDigest,
    rosterDigest: draw.rosterDigest,
    winnerOrder,
    assignments,
  });

  const finalizedHead = await getFinalizedBlockNumber(config);
  const finalized =
    finalizedHead !== null ? finalizedHead >= draw.targetBlock : confirmations >= config.finalityConfirmations;
  const status = finalized ? 'completed' : 'provisional';
  const timestamp = nowIso();

  // Nothing changed (same hash, same status, result already stored): this poll
  // is a true no-op and must not bump attempts or timestamps.
  if (draw.status === status && draw.blockHash === block.hash && draw.winnerOrderJson) {
    return { draw, updated: false };
  }

  const changes = await persistSettlement(db, {
    id: draw.id,
    status,
    blockHash: block.hash,
    blockNumber: block.number,
    blockTimestamp: block.timestamp,
    winnerOrder,
    winners,
    assignments,
    resultDigest,
    verifiedAt: draw.verifiedAt || timestamp,
    finalizedAt: draw.finalizedAt || (finalized ? timestamp : null),
    verifiedHead: head,
    confirmations,
    finalized,
    lastError: null,
    updatedAt: timestamp,
  });

  let fresh = await reload(db, draw.id);
  // Lost a race against a different block hash written by another request.
  if (!changes && fresh && fresh.status !== 'completed' && fresh.blockHash && fresh.blockHash !== block.hash) {
    await markFailed(db, { id: draw.id, error: 'CHAIN_REORG', updatedAt: nowIso() });
    fresh = await reload(db, draw.id);
  }
  return { draw: fresh, updated: changes > 0 };
}

async function reload(db, id) {
  return getDraw(db, id);
}
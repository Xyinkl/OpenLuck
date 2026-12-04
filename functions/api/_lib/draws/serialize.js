import { ALGORITHM, CHAIN_ID, RULES_VERSION } from './config.js';

function parseJson(value, fallback) {
  if (!value) return fallback;
  try {
    return JSON.parse(value);
  } catch {
    return fallback;
  }
}

/**
 * Public projection. Deliberately whitelists fields so clientId, idempotency
 * key, payload hash, RPC configuration and secrets can never leak. Player
 * identities (Agent IDs / TG / WeChat) are never stored or returned here.
 */
export function publicDraw(row) {
  const winnerOrder = parseJson(row.winnerOrderJson, null);
  const winners = parseJson(row.winnersJson, null);
  const assignments = parseJson(row.assignmentsJson, null);
  const prizeSlots = parseJson(row.prizeSlotsJson, []);

  return {
    id: row.id,
    title: row.title,
    status: row.status,
    rulesVersion: RULES_VERSION,
    algorithm: ALGORITHM,
    chainId: CHAIN_ID,
    targetBlock: row.targetBlock,
    total: row.total,
    count: row.count,
    prizeSlots,
    prizeDigest: row.prizeDigest,
    rosterDigest: row.rosterDigest,
    createdAt: row.createdAt,
    createdChainHeight: row.createdChainHeight,
    block: row.blockHash
      ? {
          number: row.blockNumber,
          hash: row.blockHash,
          timestamp: row.blockTimestamp,
          confirmations: row.confirmations,
          finalized: row.finalized === 1 || row.finalized === true,
        }
      : null,
    winnerOrder,
    winners,
    assignments,
    resultDigest: row.resultDigest || null,
    settlement: {
      attempts: row.attempts,
      lastError: row.lastError || null,
      retryable: row.status === 'pending' || row.status === 'provisional',
      verifiedAt: row.verifiedAt || null,
      finalizedAt: row.finalizedAt || null,
      verifiedHead: row.verifiedHead === null || row.verifiedHead === undefined ? null : row.verifiedHead,
    },
  };
}
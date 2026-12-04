import { ALGORITHM, CHAIN_ID, RULES_VERSION } from './config.js';
import { sha256Hex, toHex } from './util.js';

/**
 * Frozen upstream algorithm (OpenLuck commit 1cdbd64, selectWinners):
 * SHA-256 over blockHash(no 0x) + round as 4 lowercase hex digits, take the
 * first 16 hex chars as a big-endian integer, modulo total, +1. Duplicates are
 * skipped and drawing continues until `count` distinct numbers exist.
 *
 * This returns the raw discovery order. Callers must keep it as winnerOrder;
 * the public `winners` array is an ascending copy.
 */
export async function selectWinnerOrder(blockHash, total, count) {
  const hash = String(blockHash).replace(/^0x/i, '').toLowerCase();
  const encoder = new TextEncoder();
  const order = [];
  const selected = new Set();
  let round = 0;

  while (order.length < count) {
    const input = hash + round.toString(16).padStart(4, '0');
    const digest = await crypto.subtle.digest('SHA-256', encoder.encode(input));
    const hex = toHex(digest);
    const number = Number(BigInt('0x' + hex.slice(0, 16)) % BigInt(total)) + 1;
    if (!selected.has(number)) {
      selected.add(number);
      order.push(number);
    }
    round++;
  }

  return order;
}

export function buildAssignments(winnerOrder, prizeSlots) {
  if (winnerOrder.length !== prizeSlots.length) {
    throw new Error('winnerOrder and prizeSlots length mismatch');
  }
  return winnerOrder.map((number, index) => ({
    number,
    slotId: prizeSlots[index].slotId,
    name: prizeSlots[index].name,
  }));
}

export function ascendingCopy(order) {
  return [...order].sort((a, b) => a - b);
}

/**
 * Canonical result digest. Key order below is part of the public contract:
 * JSON.stringify({rulesVersion, algorithm, chainId, targetBlock, blockHash,
 * total, count, prizeDigest, rosterDigest, winnerOrder, assignments}) where
 * each assignment has keys number, slotId, name in that order.
 */
export async function computeResultDigest({
  targetBlock,
  blockHash,
  total,
  count,
  prizeDigest,
  rosterDigest,
  winnerOrder,
  assignments,
}) {
  const canonical = {
    rulesVersion: RULES_VERSION,
    algorithm: ALGORITHM,
    chainId: CHAIN_ID,
    targetBlock,
    blockHash,
    total,
    count,
    prizeDigest,
    rosterDigest,
    winnerOrder,
    assignments: assignments.map((item) => ({
      number: item.number,
      slotId: item.slotId,
      name: item.name,
    })),
  };
  return sha256Hex(JSON.stringify(canonical));
}
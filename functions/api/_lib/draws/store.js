import { ApiError } from './errors.js';

const DRAW_SELECT = `
  SELECT id, client_id AS clientId, idempotency_key AS idempotencyKey,
         payload_hash AS payloadHash, title, total, count,
         target_block AS targetBlock, prize_slots_json AS prizeSlotsJson,
         prize_digest AS prizeDigest, roster_digest AS rosterDigest,
         rules_version AS rulesVersion, status, chain_id AS chainId,
         block_hash AS blockHash, block_number AS blockNumber,
         block_timestamp AS blockTimestamp, winner_order_json AS winnerOrderJson,
         winners_json AS winnersJson, assignments_json AS assignmentsJson,
         result_digest AS resultDigest, verified_at AS verifiedAt,
         finalized_at AS finalizedAt, created_at AS createdAt,
         created_chain_height AS createdChainHeight, updated_at AS updatedAt,
         attempts, last_error AS lastError, verified_head AS verifiedHead,
         confirmations, finalized
  FROM draws`;

async function runDb(operation) {
  try {
    return await operation();
  } catch (error) {
    if (error instanceof ApiError) throw error;
    console.error('openluck-draws: D1 error', error && error.name, error && error.message);
    throw new ApiError(503, 'DB_UNAVAILABLE', 'Draw database is unavailable.', { retryable: true });
  }
}

export async function getDraw(db, id) {
  return runDb(() => db.prepare(`${DRAW_SELECT} WHERE id = ?`).bind(id).first());
}

export async function findByIdempotency(db, clientId, idempotencyKey) {
  return runDb(() =>
    db
      .prepare(`${DRAW_SELECT} WHERE client_id = ? AND idempotency_key = ?`)
      .bind(clientId, idempotencyKey)
      .first(),
  );
}

/**
 * Insert a new draw. The unique index on (client_id, idempotency_key) is the
 * source of truth for idempotency: a conflicting concurrent insert is a no-op
 * and the existing row is returned instead.
 */
export async function insertDraw(db, record) {
  return runDb(async () => {
    const inserted = await db
      .prepare(
        `INSERT INTO draws (
           id, client_id, idempotency_key, payload_hash, title, total, count,
           target_block, prize_slots_json, prize_digest, roster_digest,
           rules_version, status, chain_id, created_at, created_chain_height, updated_at
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', 1, ?, ?, ?)
         ON CONFLICT(client_id, idempotency_key) DO NOTHING
         RETURNING id`,
      )
      .bind(
        record.id,
        record.clientId,
        record.idempotencyKey,
        record.payloadHash,
        record.title,
        record.total,
        record.count,
        record.targetBlock,
        JSON.stringify(record.prizeSlots),
        record.prizeDigest,
        record.rosterDigest,
        record.rulesVersion,
        record.createdAt,
        record.createdChainHeight,
        record.createdAt,
      )
      .first();

    if (inserted && inserted.id) {
      return { inserted: true, row: await db.prepare(`${DRAW_SELECT} WHERE id = ?`).bind(inserted.id).first() };
    }

    const existing = await db
      .prepare(`${DRAW_SELECT} WHERE client_id = ? AND idempotency_key = ?`)
      .bind(record.clientId, record.idempotencyKey)
      .first();
    if (!existing) {
      throw new ApiError(503, 'DB_UNAVAILABLE', 'Draw could not be stored or read back.', { retryable: true });
    }
    return { inserted: false, row: existing };
  });
}

export async function consumeRateLimit(db, key, windowStart) {
  return runDb(async () => {
    const row = await db
      .prepare(
        `INSERT INTO rate_limits (key, window_start, count) VALUES (?, ?, 1)
         ON CONFLICT(key) DO UPDATE SET count = count + 1
         RETURNING count`,
      )
      .bind(key, windowStart)
      .first();
    return row ? row.count : 1;
  });
}

export async function pruneRateLimits(db, olderThanMs) {
  return runDb(() => db.prepare('DELETE FROM rate_limits WHERE window_start < ?').bind(olderThanMs).run());
}

/**
 * Persist a verified settlement. The guard `block_hash IS NULL OR block_hash = ?`
 * plus the status guard make a second concurrent writer a no-op instead of an
 * overwrite, and completed rows are never touched. The immutable snapshot
 * columns (target/total/count/digests) must still match the row that was read,
 * so a result can never be written against different frozen parameters.
 */
export async function persistSettlement(db, settlement) {
  return runDb(async () => {
    const result = await db
      .prepare(
        `UPDATE draws SET
           status = ?, block_hash = ?, block_number = ?, block_timestamp = ?,
           winner_order_json = ?, winners_json = ?, assignments_json = ?,
           result_digest = ?, verified_at = ?, finalized_at = ?, verified_head = ?,
           confirmations = ?, finalized = ?, attempts = attempts + 1,
           last_error = ?, updated_at = ?
         WHERE id = ? AND status IN ('pending', 'provisional')
           AND (block_hash IS NULL OR block_hash = ?)
           AND target_block = ? AND total = ? AND count = ?
           AND prize_digest = ? AND roster_digest = ?`,
      )
      .bind(
        settlement.status,
        settlement.blockHash,
        settlement.blockNumber,
        settlement.blockTimestamp,
        JSON.stringify(settlement.winnerOrder),
        JSON.stringify(settlement.winners),
        JSON.stringify(settlement.assignments),
        settlement.resultDigest,
        settlement.verifiedAt,
        settlement.finalizedAt,
        settlement.verifiedHead,
        settlement.confirmations,
        settlement.finalized ? 1 : 0,
        settlement.lastError,
        settlement.updatedAt,
        settlement.id,
        settlement.blockHash,
        settlement.targetBlock,
        settlement.total,
        settlement.count,
        settlement.prizeDigest,
        settlement.rosterDigest,
      )
      .run();
    return result.meta ? result.meta.changes : 0;
  });
}

export async function recordAttempt(db, { id, error, updatedAt }) {
  return runDb(() =>
    db
      .prepare(
        `UPDATE draws SET attempts = attempts + 1, last_error = ?, updated_at = ?
         WHERE id = ? AND status IN ('pending', 'provisional')`,
      )
      .bind(error, updatedAt, id)
      .run(),
  );
}

export async function markFailed(db, { id, error, updatedAt }) {
  return runDb(() =>
    db
      .prepare(
        `UPDATE draws SET status = 'failed', last_error = ?, updated_at = ?
         WHERE id = ? AND status <> 'completed'`,
      )
      .bind(error, updatedAt, id)
      .run(),
  );
}
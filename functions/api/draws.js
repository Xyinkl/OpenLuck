import { readConfig, RULES_VERSION } from './_lib/draws/config.js';
import { ApiError } from './_lib/draws/errors.js';
import {
  clientIp,
  errorResponse,
  jsonResponse,
  optionsResponse,
  methodNotAllowed,
  originCorsHeaders,
  readJsonBody,
  rejectDisallowedOrigin,
  requireSecret,
} from './_lib/draws/http.js';
import { getChainContext, rpcErrorToApiError } from './_lib/draws/rpc.js';
import { consumeRateLimit, findByIdempotency, insertDraw, pruneRateLimits } from './_lib/draws/store.js';
import { validateCreatePayload, validateIdempotencyKey } from './_lib/draws/validate.js';

const HOUR_MS = 60 * 60 * 1000;

function createBody(row) {
  return {
    id: row.id,
    status: row.status,
    targetBlock: row.targetBlock,
    rulesVersion: row.rulesVersion || RULES_VERSION,
    prizeDigest: row.prizeDigest,
    rosterDigest: row.rosterDigest,
    createdAt: row.createdAt,
    createdChainHeight: row.createdChainHeight,
    url: `/draw.html?id=${row.id}`,
  };
}

function replayResponse(row, payload, request, config) {
  if (row.payloadHash !== payload.payloadHash) {
    throw new ApiError(409, 'IDEMPOTENCY_CONFLICT', 'Idempotency-Key was already used with a different payload.');
  }
  return jsonResponse(createBody(row), {
    status: 200,
    headers: { ...originCorsHeaders(request, config), 'Idempotent-Replayed': 'true' },
  });
}

/**
 * POST /api/draws — create an immutable, future-block draw order.
 * Snowball-only: Bearer secret + Idempotency-Key. See docs/draw-api.md.
 */
export async function onRequest(context) {
  const { request, env, waitUntil } = context;

  let config;
  try {
    config = readConfig(env);
  } catch (error) {
    return errorResponse(error);
  }

  try {
    if (request.method === 'OPTIONS') {
      return optionsResponse(request, config, {
        methods: 'POST, OPTIONS',
        headers: 'Authorization, Content-Type, Idempotency-Key',
      });
    }
    if (request.method !== 'POST') return methodNotAllowed('POST, OPTIONS');

    if (!config.db) throw new ApiError(503, 'NOT_CONFIGURED', 'Draw database binding DRAW_DB is not configured.');
    if (!config.secret) {
      throw new ApiError(503, 'NOT_CONFIGURED', 'Draw API secret DRAW_ADMIN_SECRET is not configured.');
    }

    rejectDisallowedOrigin(request, config);
    await requireSecret(request, config);
    const idempotencyKey = validateIdempotencyKey(request.headers.get('Idempotency-Key'));
    const body = await readJsonBody(request, config.maxBodyBytes);
    const payload = await validateCreatePayload(body);

    // Fast idempotent replay: no RPC call and no quota consumption.
    const existing = await findByIdempotency(config.db, payload.clientId, idempotencyKey);
    if (existing) return replayResponse(existing, payload, request, config);

    const now = Date.now();
    const windowStart = Math.floor(now / HOUR_MS) * HOUR_MS;
    const rateKey = `post:${payload.clientId}:${clientIp(request)}:${windowStart}`;
    const used = await consumeRateLimit(config.db, rateKey, windowStart);
    if (used > config.rateLimitPerHour) {
      throw new ApiError(429, 'RATE_LIMITED', 'Too many draw creations for this client/IP in the current hour.', {
        retryable: true,
        headers: { 'Retry-After': String(Math.max(1, Math.ceil((windowStart + HOUR_MS - now) / 1000))) },
      });
    }
    if (used === 1 && typeof waitUntil === 'function') {
      waitUntil(pruneRateLimits(config.db, now - 24 * HOUR_MS).catch(() => {}));
    }

    const { head } = await getChainContext(config);
    const minimumTargetBlock = head + config.minBlockMargin + 1;
    if (payload.targetBlock < minimumTargetBlock) {
      throw new ApiError(
        400,
        'TARGET_BLOCK_NOT_FUTURE',
        `targetBlock must be at least ${minimumTargetBlock} (chain head ${head} + margin ${config.minBlockMargin} + 1).`,
        { details: { latestBlock: head, minBlockMargin: config.minBlockMargin, minimumTargetBlock } },
      );
    }

    const createdAt = new Date().toISOString();
    const { inserted, row } = await insertDraw(config.db, {
      id: crypto.randomUUID(),
      ...payload,
      idempotencyKey,
      createdAt,
      createdChainHeight: head,
    });

    if (!inserted) return replayResponse(row, payload, request, config);

    return jsonResponse(createBody(row), {
      status: 201,
      headers: originCorsHeaders(request, config),
    });
  } catch (error) {
    return errorResponse(rpcErrorToApiError(error), { headers: originCorsHeaders(request, config) });
  }
}
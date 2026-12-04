import { ApiError } from './errors.js';

/** Public, immutable identifiers for the draw protocol. */
export const RULES_VERSION = 'openluck-sha256-v1-order';
export const ALGORITHM = 'sha256-blockhash-v1';
export const CHAIN_ID = 1;
export const DEFAULT_RPC_URL = 'https://ethereum-rpc.publicnode.com';

/** Hard request cap. 1000 prize slots (~64 + 100 chars each) need ~210 KiB. */
export const MAX_BODY_BYTES = 256 * 1024;

export const SECRET_MIN_LENGTH = 24;

const DEFAULTS = {
  minBlockMargin: 20,
  minConfirmations: 12,
  finalityConfirmations: 64,
  rateLimitPerHour: 60,
};

function intFromEnv(env, name, fallback, min, max) {
  const raw = env[name];
  if (raw === undefined || raw === null || raw === '') return fallback;
  const value = typeof raw === 'number' ? raw : Number(String(raw).trim());
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new ApiError(503, 'CONFIG_INVALID', `${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

function rpcUrlFromEnv(env) {
  const raw = (env.DRAW_RPC_URL || DEFAULT_RPC_URL).trim();
  let url;
  try {
    url = new URL(raw);
  } catch {
    throw new ApiError(503, 'CONFIG_INVALID', 'DRAW_RPC_URL must be a valid URL.');
  }
  const loopback = url.hostname === '127.0.0.1' || url.hostname === 'localhost' || url.hostname === '::1' || url.hostname === '[::1]';
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && loopback)) {
    throw new ApiError(503, 'CONFIG_INVALID', 'DRAW_RPC_URL must use https (http is only allowed for loopback tests).');
  }
  if (url.username || url.password) {
    throw new ApiError(503, 'CONFIG_INVALID', 'DRAW_RPC_URL must not contain credentials.');
  }
  return url.toString();
}

function originsFromEnv(env) {
  const raw = env.DRAW_ALLOWED_ORIGINS;
  if (raw === undefined || raw === null || String(raw).trim() === '') return [];
  const origins = String(raw)
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
  const normalized = [];
  for (const origin of origins) {
    let url;
    try {
      url = new URL(origin);
    } catch {
      throw new ApiError(503, 'CONFIG_INVALID', 'DRAW_ALLOWED_ORIGINS contains an invalid origin.');
    }
    if ((url.protocol !== 'https:' && url.protocol !== 'http:') || url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
      throw new ApiError(503, 'CONFIG_INVALID', 'DRAW_ALLOWED_ORIGINS entries must be bare http(s) origins, e.g. https://snowball.example.');
    }
    normalized.push(url.origin);
  }
  return normalized;
}

/**
 * Read runtime configuration. Missing bindings are represented as null so the
 * handlers can return a controlled 503 (fail closed) while the legacy site
 * keeps working untouched.
 */
export function readConfig(env = {}) {
  const rawSecret = typeof env.DRAW_ADMIN_SECRET === 'string' ? env.DRAW_ADMIN_SECRET.trim() : '';
  const secret = rawSecret.length >= SECRET_MIN_LENGTH ? rawSecret : null;

  return {
    db: env.DRAW_DB || null,
    secret,
    rpcUrl: rpcUrlFromEnv(env),
    allowedOrigins: originsFromEnv(env),
    minBlockMargin: intFromEnv(env, 'DRAW_MIN_BLOCK_MARGIN', DEFAULTS.minBlockMargin, 1, 10000),
    minConfirmations: intFromEnv(env, 'DRAW_MIN_CONFIRMATIONS', DEFAULTS.minConfirmations, 1, 10000),
    finalityConfirmations: intFromEnv(env, 'DRAW_FINALITY_CONFIRMATIONS', DEFAULTS.finalityConfirmations, 1, 100000),
    rateLimitPerHour: intFromEnv(env, 'DRAW_RATE_LIMIT_PER_HOUR', DEFAULTS.rateLimitPerHour, 1, 1000000),
    maxBodyBytes: MAX_BODY_BYTES,
  };
}
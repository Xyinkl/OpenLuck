import { ApiError } from './errors.js';
import { isPlainObject } from './util.js';

const BASE_HEADERS = {
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'no-referrer',
};

export const PUBLIC_CORS = { 'Access-Control-Allow-Origin': '*' };

export function clientIp(request) {
  const cf = request.headers.get('CF-Connecting-IP');
  if (cf) return cf.slice(0, 64);
  return 'unknown';
}

export function jsonResponse(data, options = {}) {
  const headers = new Headers(BASE_HEADERS);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  for (const [name, value] of Object.entries(options.headers || {})) headers.set(name, value);
  return new Response(JSON.stringify(data), { status: options.status || 200, headers });
}

export function errorResponse(error, options = {}) {
  const isApiError = error instanceof ApiError;
  if (!isApiError) {
    console.error('openluck-draws: unexpected error', error && error.name, error && error.message);
  }
  const status = isApiError ? error.status : 500;
  const payload = {
    error: isApiError ? error.code : 'INTERNAL_ERROR',
    message: isApiError ? error.message : 'Internal server error.',
    retryable: isApiError ? error.retryable : false,
  };
  if (isApiError && error.details !== undefined) payload.details = error.details;

  const headers = new Headers(BASE_HEADERS);
  headers.set('Content-Type', 'application/json; charset=utf-8');
  headers.set('Cache-Control', 'no-store');
  if (isApiError && error.headers) {
    for (const [name, value] of Object.entries(error.headers)) headers.set(name, value);
  }
  for (const [name, value] of Object.entries(options.headers || {})) headers.set(name, value);
  return new Response(JSON.stringify(payload), { status, headers });
}

/** CORS headers used on authenticated write responses (echo only allowlisted origins). */
export function originCorsHeaders(request, config) {
  const origin = request.headers.get('Origin');
  if (origin && config.allowedOrigins.includes(origin)) {
    return { 'Access-Control-Allow-Origin': origin, Vary: 'Origin' };
  }
  return {};
}

export function rejectDisallowedOrigin(request, config) {
  const origin = request.headers.get('Origin');
  if (origin && !config.allowedOrigins.includes(origin)) {
    throw new ApiError(403, 'ORIGIN_NOT_ALLOWED', 'Request origin is not allowed.');
  }
}

export function optionsResponse(request, config, { methods, headers }) {
  rejectDisallowedOrigin(request, config);
  const origin = request.headers.get('Origin');
  const responseHeaders = new Headers({ Allow: methods });
  if (origin) {
    responseHeaders.set('Access-Control-Allow-Origin', origin);
    responseHeaders.set('Vary', 'Origin');
    responseHeaders.set('Access-Control-Allow-Methods', methods);
    responseHeaders.set('Access-Control-Allow-Headers', headers);
    responseHeaders.set('Access-Control-Max-Age', '600');
  }
  return new Response(null, { status: 204, headers: responseHeaders });
}

export function methodNotAllowed(allow) {
  return errorResponse(
    new ApiError(405, 'METHOD_NOT_ALLOWED', 'Method not allowed.', { headers: { Allow: allow } }),
  );
}

async function digestBytes(value) {
  return crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
}

/** Constant-time comparison of two strings (length is hidden by hashing first). */
export async function secureEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string') return false;
  const [a, b] = await Promise.all([digestBytes(left), digestBytes(right)]);
  const x = new Uint8Array(a);
  const y = new Uint8Array(b);
  let diff = 0;
  for (let i = 0; i < x.length; i++) diff |= x[i] ^ y[i];
  return diff === 0;
}

/** Fail-closed bearer authentication for the Snowball server. */
export async function requireSecret(request, config) {
  if (!config.secret) {
    throw new ApiError(503, 'NOT_CONFIGURED', 'Draw API secret is not configured.');
  }
  const header = request.headers.get('Authorization') || '';
  const match = /^Bearer\s+(\S+)$/.exec(header.trim());
  if (!match) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Missing or malformed Authorization header.');
  }
  if (!(await secureEqual(match[1], config.secret))) {
    throw new ApiError(401, 'UNAUTHORIZED', 'Invalid credentials.');
  }
}

/** Read a JSON object body while enforcing a hard byte cap. */
export async function readJsonBody(request, maxBytes) {
  const contentType = (request.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
  if (contentType !== 'application/json') {
    throw new ApiError(415, 'UNSUPPORTED_MEDIA_TYPE', 'Content-Type must be application/json.');
  }

  const declared = Number.parseInt(request.headers.get('Content-Length') || '', 10);
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new ApiError(413, 'BODY_TOO_LARGE', `Request body must not exceed ${maxBytes} bytes.`);
  }
  if (!request.body) {
    throw new ApiError(400, 'INVALID_JSON', 'Request body is required.');
  }

  const reader = request.body.getReader();
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel().catch(() => {});
        throw new ApiError(413, 'BODY_TOO_LARGE', `Request body must not exceed ${maxBytes} bytes.`);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // The stream may already be closed/cancelled.
    }
  }

  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }

  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid UTF-8 JSON.');
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be valid JSON.');
  }
  if (!isPlainObject(parsed)) {
    throw new ApiError(400, 'INVALID_JSON', 'Request body must be a JSON object.');
  }
  return parsed;
}
import { readConfig } from '../_lib/draws/config.js';
import { ApiError } from '../_lib/draws/errors.js';
import {
  errorResponse,
  jsonResponse,
  methodNotAllowed,
  optionsResponse,
  PUBLIC_CORS,
} from '../_lib/draws/http.js';
import { publicDraw } from '../_lib/draws/serialize.js';
import { getDraw } from '../_lib/draws/store.js';
import { validateDrawId } from '../_lib/draws/validate.js';

/**
 * GET /api/draws/:id — public, read-only verification view.
 * Never triggers settlement or any chain write, and never returns clientId,
 * idempotency keys, roster contents, or player contact identities.
 */
export async function onRequest(context) {
  const { request, env } = context;

  let config;
  try {
    config = readConfig(env);
  } catch (error) {
    return errorResponse(error, { headers: PUBLIC_CORS });
  }

  try {
    if (request.method === 'OPTIONS') {
      return optionsResponse(request, config, { methods: 'GET, HEAD, OPTIONS', headers: 'Content-Type' });
    }
    if (request.method !== 'GET' && request.method !== 'HEAD') {
      return methodNotAllowed('GET, HEAD, OPTIONS');
    }
    if (!config.db) throw new ApiError(503, 'NOT_CONFIGURED', 'Draw database binding DRAW_DB is not configured.');

    const id = validateDrawId(context.params && context.params.id);
    const row = await getDraw(config.db, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Draw not found.');

    if (request.method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: { ...PUBLIC_CORS, 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' },
      });
    }
    return jsonResponse(publicDraw(row), { headers: PUBLIC_CORS });
  } catch (error) {
    return errorResponse(error, { headers: PUBLIC_CORS });
  }
}
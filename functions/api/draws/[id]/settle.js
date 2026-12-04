import { readConfig } from '../../_lib/draws/config.js';
import { ApiError } from '../../_lib/draws/errors.js';
import {
  errorResponse,
  jsonResponse,
  methodNotAllowed,
  optionsResponse,
  originCorsHeaders,
  rejectDisallowedOrigin,
  requireSecret,
} from '../../_lib/draws/http.js';
import { rpcErrorToApiError } from '../../_lib/draws/rpc.js';
import { publicDraw } from '../../_lib/draws/serialize.js';
import { settleDraw } from '../../_lib/draws/settle.js';
import { getDraw } from '../../_lib/draws/store.js';
import { validateDrawId } from '../../_lib/draws/validate.js';

/**
 * POST /api/draws/:id/settle — idempotent settlement trigger for Snowball.
 * Reads are public; this write path requires the same Bearer secret as create.
 */
export async function onRequest(context) {
  const { request, env } = context;

  let config;
  try {
    config = readConfig(env);
  } catch (error) {
    return errorResponse(error);
  }

  try {
    if (request.method === 'OPTIONS') {
      return optionsResponse(request, config, { methods: 'POST, OPTIONS', headers: 'Authorization, Content-Type' });
    }
    if (request.method !== 'POST') return methodNotAllowed('POST, OPTIONS');

    if (!config.db) throw new ApiError(503, 'NOT_CONFIGURED', 'Draw database binding DRAW_DB is not configured.');
    if (!config.secret) {
      throw new ApiError(503, 'NOT_CONFIGURED', 'Draw API secret DRAW_ADMIN_SECRET is not configured.');
    }

    rejectDisallowedOrigin(request, config);
    await requireSecret(request, config);

    const id = validateDrawId(context.params && context.params.id);
    const row = await getDraw(config.db, id);
    if (!row) throw new ApiError(404, 'NOT_FOUND', 'Draw not found.');

    const result = await settleDraw(config.db, config, row);
    return jsonResponse(publicDraw(result.draw), {
      headers: {
        ...originCorsHeaders(request, config),
        'X-OpenLuck-Updated': result.updated ? '1' : '0',
      },
    });
  } catch (error) {
    return errorResponse(rpcErrorToApiError(error), { headers: originCorsHeaders(request, config) });
  }
}
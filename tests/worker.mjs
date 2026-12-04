import { onRequest as onCreate } from '../functions/api/draws.js';
import { onRequest as onGet } from '../functions/api/draws/[id].js';
import { onRequest as onSettle } from '../functions/api/draws/[id]/settle.js';

/**
 * Test-only adapter that mimics Cloudflare Pages file-based routing and calls
 * the exact exported onRequest handlers used in production.
 */
function contextFor(request, env, params = {}) {
  return {
    request,
    env,
    params,
    data: {},
    functionPath: new URL(request.url).pathname,
    waitUntil(promise) {
      Promise.resolve(promise).catch(() => {});
    },
    next: async () => new Response('Not found', { status: 404 }),
  };
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname;

    if (path === '/api/draws') return onCreate(contextFor(request, env));

    let match = /^\/api\/draws\/([^/]+)\/settle$/.exec(path);
    if (match) return onSettle(contextFor(request, env, { id: decodeURIComponent(match[1]) }));

    match = /^\/api\/draws\/([^/]+)$/.exec(path);
    if (match) return onGet(contextFor(request, env, { id: decodeURIComponent(match[1]) }));

    return new Response('Not found', { status: 404 });
  },
};
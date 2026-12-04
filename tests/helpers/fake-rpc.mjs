import http from 'node:http';
import crypto from 'node:crypto';

export function testBlockHash(number, salt = 'openluck-test') {
  return '0x' + crypto.createHash('sha256').update(`${salt}:${number}`).digest('hex');
}

/**
 * Minimal controllable Ethereum JSON-RPC endpoint used by the handler tests.
 * It deliberately supports exactly the methods the draw API is allowed to call.
 */
export async function startFakeRpc(options = {}) {
  const state = {
    chainId: options.chainId ?? 1,
    head: options.head ?? 1000,
    finalizedHead: options.finalizedHead ?? null,
    blocks: new Map(),
    overrides: new Map(),
    mode: 'ok', // ok | http500 | network | badjson | provider-error
    providerErrorMessage: 'private upstream https://rpc.internal.example/?key=SUPERSECRET',
    calls: [],
    delayMs: 0,
  };

  function setBlock(number, { hash = testBlockHash(number), timestamp = 1700000000 + number * 12 } = {}) {
    state.blocks.set(number, { number, hash, timestamp });
    return state.blocks.get(number);
  }

  function rawBlock(number) {
    if (state.overrides.has(number)) return state.overrides.get(number);
    const block = state.blocks.get(number);
    if (!block) return null;
    return {
      number: '0x' + number.toString(16),
      hash: block.hash,
      timestamp: '0x' + block.timestamp.toString(16),
      parentHash: testBlockHash(number - 1),
    };
  }

  function callCount(method) {
    return state.calls.filter((call) => !method || call.method === method).length;
  }

  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', async () => {
      const body = Buffer.concat(chunks).toString('utf8');
      let payload;
      try {
        payload = JSON.parse(body);
      } catch {
        res.writeHead(400, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ error: 'bad request' }));
        return;
      }
      state.calls.push({ method: payload.method, params: payload.params });

      if (state.delayMs) await new Promise((resolve) => setTimeout(resolve, state.delayMs));
      if (state.mode === 'network') {
        req.socket.destroy();
        return;
      }
      if (state.mode === 'http500') {
        res.writeHead(500, { 'Content-Type': 'text/plain' });
        res.end('upstream failure');
        return;
      }
      if (state.mode === 'badjson') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end('<html>not json</html>');
        return;
      }
      if (state.mode === 'provider-error') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, error: { code: -32000, message: state.providerErrorMessage } }));
        return;
      }

      let result;
      if (payload.method === 'eth_chainId') {
        result = '0x' + state.chainId.toString(16);
      } else if (payload.method === 'eth_blockNumber') {
        result = '0x' + state.head.toString(16);
      } else if (payload.method === 'eth_getBlockByNumber') {
        const tag = payload.params && payload.params[0];
        if (tag === 'finalized') {
          result = state.finalizedHead === null ? null : rawBlock(state.finalizedHead);
        } else {
          const number = typeof tag === 'string' ? Number.parseInt(tag, 16) : NaN;
          result = Number.isSafeInteger(number) ? rawBlock(number) : null;
        }
      } else {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, error: { code: -32601, message: 'method not found' } }));
        return;
      }

      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ jsonrpc: '2.0', id: payload.id, result }));
    });
  });

  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const { port } = server.address();

  return {
    url: `http://127.0.0.1:${port}/`,
    state,
    setBlock,
    rawBlock,
    callCount,
    async close() {
      await new Promise((resolve) => server.close(resolve));
    },
  };
}
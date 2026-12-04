import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { Miniflare } from 'miniflare';
import { startFakeRpc, testBlockHash } from './helpers/fake-rpc.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SECRET = 'test-draw-secret-0123456789abcdef0123456789abcdef';
const MIGRATION_STATEMENTS = fs
  .readFileSync(path.join(ROOT, 'migrations', '0001_draws.sql'), 'utf8')
  .replace(/^\s*--.*$/gm, '')
  .split(';')
  .map((statement) => statement.trim())
  .filter(Boolean);

const ZERO_HASH = '0x' + '0'.repeat(64);
const DEFAULT_SLOTS = [
  { slotId: 'gold', name: 'Gold prize' },
  { slotId: 'silver', name: 'Silver prize' },
  { slotId: 'bronze', name: 'Bronze prize' },
];

const sha256Hex = (value) => crypto.createHash('sha256').update(value).digest('hex');
const prizeDigestFor = (slots) =>
  sha256Hex(JSON.stringify(slots.map((slot) => ({ slotId: slot.slotId, name: slot.name }))));

async function setup(t, options = {}) {
  const rpc = await startFakeRpc({ head: 1000 });
  const { dbEnabled = true, bindings = {}, rateLimit = '1000' } = options;
  const config = {
    modules: true,
    scriptPath: path.join(ROOT, 'tests', 'worker.mjs'),
    compatibilityDate: '2024-01-01',
    d1Persist: false,
    // The repository root is CommonJS for the legacy browser scripts; force
    // the Worker module graph (functions/**/*.js) to be parsed as ES modules.
    modulesRules: [{ type: 'ESModule', include: ['**/*.js', '**/*.mjs'], fallthrough: true }],
    bindings: {
      DRAW_ADMIN_SECRET: SECRET,
      DRAW_RPC_URL: rpc.url,
      DRAW_MIN_BLOCK_MARGIN: '20',
      DRAW_MIN_CONFIRMATIONS: '12',
      DRAW_RATE_LIMIT_PER_HOUR: rateLimit,
      DRAW_ALLOWED_ORIGINS: 'https://snowball.example',
      ...bindings,
    },
  };
  if (dbEnabled) config.d1Databases = { DRAW_DB: 'draws-test' };

  const mf = new Miniflare(config);
  let db = null;
  if (dbEnabled) {
    db = await mf.getD1Database('DRAW_DB');
    for (const statement of MIGRATION_STATEMENTS) await db.prepare(statement).run();
  }
  t.after(async () => {
    await mf.dispose();
    await rpc.close();
  });
  return { mf, db, rpc };
}

let keySeq = 0;
function nextKey() {
  keySeq += 1;
  return `it-key-${String(keySeq).padStart(8, '0')}`;
}

async function payload(overrides = {}) {
  const slots = overrides.prizeSlots ?? DEFAULT_SLOTS;
  const base = {
    clientId: 'snowball-it',
    title: 'Snowball integration draw',
    total: 100,
    count: slots.length,
    targetBlock: 1100,
    prizeSlots: slots,
    prizeDigest: prizeDigestFor(slots),
    rosterDigest: 'c'.repeat(64),
    rulesVersion: 'openluck-sha256-v1-order',
  };
  const merged = { ...base, ...overrides, prizeSlots: slots };
  if (overrides.prizeDigest === undefined) merged.prizeDigest = prizeDigestFor(slots);
  return merged;
}

async function requestCreate(mf, body, options = {}) {
  const headers = {
    'content-type': 'application/json',
    'cf-connecting-ip': options.ip || '203.0.113.7',
    'idempotency-key': options.key || nextKey(),
    ...(options.headers || {}),
  };
  if (options.secret !== null) headers.authorization = `Bearer ${options.secret ?? SECRET}`;
  if (options.origin) headers.origin = options.origin;

  const res = await mf.dispatchFetch('https://openluck.test/api/draws', {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
  });
  return { res, json: await res.json() };
}

async function requestGet(mf, id) {
  const res = await mf.dispatchFetch(`https://openluck.test/api/draws/${id}`, { method: 'GET' });
  return { res, json: await res.json() };
}

async function requestSettle(mf, id, options = {}) {
  const headers = {};
  if (options.secret !== null) headers.authorization = `Bearer ${options.secret ?? SECRET}`;
  if (options.origin) headers.origin = options.origin;
  const res = await mf.dispatchFetch(`https://openluck.test/api/draws/${id}/settle`, {
    method: 'POST',
    headers,
  });
  return { res, json: await res.json() };
}

function expectedResultDigest({ targetBlock, blockHash, total, count, prizeDigest, rosterDigest, winnerOrder, slots }) {
  const assignments = winnerOrder.map((number, index) => ({
    number,
    slotId: slots[index].slotId,
    name: slots[index].name,
  }));
  return sha256Hex(
    JSON.stringify({
      rulesVersion: 'openluck-sha256-v1-order',
      algorithm: 'sha256-blockhash-v1',
      chainId: 1,
      targetBlock,
      blockHash,
      total,
      count,
      prizeDigest,
      rosterDigest,
      winnerOrder,
      assignments,
    }),
  );
}

async function createOk(mf, overrides = {}) {
  const body = await payload(overrides);
  const { res, json } = await requestCreate(mf, body);
  assert.equal(res.status, 201, JSON.stringify(json));
  return { body, draw: json };
}

// ── Create ────────────────────────────────────────────────────────────────────

test('create stores a pending immutable order with the creation chain height', async (t) => {
  const { mf, db, rpc } = await setup(t);
  const key = nextKey();
  const body = await payload({ clientId: 'tenant-alpha', title: '  Snowball weekly  ' });

  const { res, json } = await requestCreate(mf, body, { key });

  assert.equal(res.status, 201);
  assert.match(json.id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.equal(json.status, 'pending');
  assert.equal(json.targetBlock, 1100);
  assert.equal(json.createdChainHeight, 1000);
  assert.equal(json.rulesVersion, 'openluck-sha256-v1-order');
  assert.equal(json.url, `/draw.html?id=${json.id}`);
  assert.equal(res.headers.get('cache-control'), 'no-store');

  const row = await db.prepare('SELECT * FROM draws WHERE id = ?').bind(json.id).first();
  assert.equal(row.client_id, 'tenant-alpha');
  assert.equal(row.title, 'Snowball weekly');
  assert.equal(row.status, 'pending');
  assert.equal(row.created_chain_height, 1000);
  assert.equal(row.chain_id, 1);
  assert.equal(row.attempts, 0);

  const serialized = JSON.stringify(json);
  assert.ok(!serialized.includes('tenant-alpha'), 'clientId must not be echoed');
  assert.ok(!serialized.includes(key), 'idempotency key must not be echoed');
  assert.ok(!serialized.includes(SECRET), 'secret must never be echoed');
  assert.ok(rpc.callCount('eth_blockNumber') >= 1);
});

test('public GET exposes verification data but no private identifiers', async (t) => {
  const { mf } = await setup(t);
  const { draw } = await createOk(mf, { clientId: 'tenant-private' });

  const { res, json } = await requestGet(mf, draw.id);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('access-control-allow-origin'), '*');
  assert.equal(json.id, draw.id);
  assert.equal(json.status, 'pending');
  assert.equal(json.block, null);
  assert.equal(json.winnerOrder, null);
  assert.equal(json.winners, null);
  assert.equal(json.assignments, null);
  assert.equal(json.resultDigest, null);
  assert.equal(json.settlement.retryable, true);
  assert.deepEqual(json.prizeSlots, DEFAULT_SLOTS);
  assert.equal(json.prizeDigest, prizeDigestFor(DEFAULT_SLOTS));

  assert.deepEqual(Object.keys(json).sort(), [
    'algorithm',
    'assignments',
    'block',
    'chainId',
    'count',
    'createdAt',
    'createdChainHeight',
    'id',
    'prizeDigest',
    'prizeSlots',
    'resultDigest',
    'rosterDigest',
    'rulesVersion',
    'settlement',
    'status',
    'targetBlock',
    'title',
    'total',
    'winnerOrder',
    'winners',
  ]);
  const serialized = JSON.stringify(json);
  assert.ok(!serialized.includes('clientId'));
  assert.ok(!serialized.includes('tenant-private'));
  assert.ok(!serialized.includes('idempotency'));
});

test('unknown and malformed draw ids are a plain 404', async (t) => {
  const { mf } = await setup(t);
  for (const id of ['00000000-0000-4000-8000-000000000000', 'not-a-uuid']) {
    const { res, json } = await requestGet(mf, id);
    assert.equal(res.status, 404);
    assert.equal(json.error, 'NOT_FOUND');
  }
});

// ── Authentication / configuration ───────────────────────────────────────────

test('create is fail-closed without credentials', async (t) => {
  const { mf, db } = await setup(t);
  const body = await payload();

  let result = await requestCreate(mf, body, { secret: null });
  assert.equal(result.res.status, 401);
  assert.equal(result.json.error, 'UNAUTHORIZED');

  result = await requestCreate(mf, body, { secret: 'wrong-secret-value-0123456789abcdef' });
  assert.equal(result.res.status, 401);

  const count = await db.prepare('SELECT COUNT(*) AS n FROM draws').first();
  assert.equal(count.n, 0);
});

test('missing secret binding returns 503 while public reads stay available', async (t) => {
  const { mf, db } = await setup(t, { bindings: { DRAW_ADMIN_SECRET: '' } });
  const body = await payload();

  const create = await requestCreate(mf, body);
  assert.equal(create.res.status, 503);
  assert.equal(create.json.error, 'NOT_CONFIGURED');

  const read = await requestGet(mf, '00000000-0000-4000-8000-000000000000');
  assert.equal(read.res.status, 404);

  const count = await db.prepare('SELECT COUNT(*) AS n FROM draws').first();
  assert.equal(count.n, 0);
});

test('missing D1 binding returns 503 for the new API only', async (t) => {
  const { mf } = await setup(t, { dbEnabled: false });
  const body = await payload();

  const create = await requestCreate(mf, body);
  assert.equal(create.res.status, 503);
  assert.equal(create.json.error, 'NOT_CONFIGURED');

  const read = await requestGet(mf, '00000000-0000-4000-8000-000000000000');
  assert.equal(read.res.status, 503);
  assert.equal(read.json.error, 'NOT_CONFIGURED');
});

// ── Validation ───────────────────────────────────────────────────────────────

test('rejects unknown fields and non-integer/out-of-range numbers', async (t) => {
  const { mf, db } = await setup(t);
  const cases = [
    [{ agentId: 'agent-123' }, 'UNKNOWN_FIELD'],
    [{ total: 10.5 }, 'INVALID_FIELD'],
    [{ total: '10' }, 'INVALID_FIELD'],
    [{ count: '3' }, 'INVALID_FIELD'],
    [{ total: 1 }, 'INVALID_FIELD'],
    [{ total: 1001 }, 'INVALID_FIELD'],
    [{ count: 6 }, 'PRIZE_SLOTS_LENGTH_MISMATCH'],
    [{ targetBlock: 0 }, 'INVALID_FIELD'],
    [{ title: 'x'.repeat(101) }, 'INVALID_FIELD'],
    [{ title: 'bad\u0000title' }, 'INVALID_FIELD'],
    [{ rosterDigest: 'abc' }, 'INVALID_FIELD'],
    [{ rosterDigest: 'z'.repeat(64) }, 'INVALID_FIELD'],
    [{ rulesVersion: 'openluck-sha256-v0' }, 'UNSUPPORTED_RULES_VERSION'],
  ];

  for (const [overrides, code] of cases) {
    const { res, json } = await requestCreate(mf, await payload(overrides));
    assert.equal(res.status, 400, `${JSON.stringify(overrides)} -> ${JSON.stringify(json)}`);
    assert.equal(json.error, code, JSON.stringify(overrides));
  }

  const count = await db.prepare('SELECT COUNT(*) AS n FROM draws').first();
  assert.equal(count.n, 0);
});

test('rejects malformed prize slots and digest mismatches', async (t) => {
  const { mf } = await setup(t);
  const twoSlots = [
    { slotId: 'gold', name: 'Gold prize' },
    { slotId: 'silver', name: 'Silver prize' },
  ];

  const cases = [
    [await payload({ prizeSlots: twoSlots, count: 3 }), 'PRIZE_SLOTS_LENGTH_MISMATCH'],
    [await payload({ prizeSlots: [twoSlots[0], { ...twoSlots[0], name: 'Duplicate' }] }), 'DUPLICATE_SLOT_ID'],
    [await payload({ prizeSlots: [{ slotId: 'gold', name: 'Gold', extra: true }] }), 'INVALID_FIELD'],
    [await payload({ prizeSlots: [{ slotId: 'bad slot id', name: 'Gold' }] }), 'INVALID_FIELD'],
    [await payload({ prizeSlots: [{ slotId: 'gold', name: '' }] }), 'INVALID_FIELD'],
    [await payload({ prizeDigest: '0'.repeat(64) }), 'PRIZE_DIGEST_MISMATCH'],
  ];

  for (const [body, code] of cases) {
    const { res, json } = await requestCreate(mf, body);
    assert.equal(res.status, 400, JSON.stringify(json));
    assert.equal(json.error, code);
  }
});

test('accepts count up to total (the old 80% cap does not apply to new orders)', async (t) => {
  const { mf } = await setup(t);
  const nineSlots = Array.from({ length: 9 }, (_, i) => ({ slotId: `slot-${i}`, name: `Prize ${i}` }));
  const { res, json } = await requestCreate(mf, await payload({ total: 10, prizeSlots: nineSlots }));
  assert.equal(res.status, 201, JSON.stringify(json));
});

test('accepts 1000 participants and 1000 prizes within the body cap', async (t) => {
  const { mf } = await setup(t);
  const slots = Array.from({ length: 1000 }, (_, i) => ({
    slotId: `slot-${i}`,
    name: `Prize number ${i}`,
  }));
  const body = await payload({ clientId: 'tenant-big', total: 1000, prizeSlots: slots });
  const raw = JSON.stringify(body);
  assert.ok(Buffer.byteLength(raw) < 256 * 1024);

  const { res, json } = await requestCreate(mf, body);
  assert.equal(res.status, 201, JSON.stringify(json));
});

test('enforces JSON content type and the request body cap', async (t) => {
  const { mf } = await setup(t);
  const body = await payload();

  const plain = await mf.dispatchFetch('https://openluck.test/api/draws', {
    method: 'POST',
    headers: {
      'content-type': 'text/plain',
      authorization: `Bearer ${SECRET}`,
      'idempotency-key': nextKey(),
    },
    body: JSON.stringify(body),
  });
  assert.equal(plain.status, 415);

  const huge = JSON.stringify({ ...body, title: 'x'.repeat(300 * 1024) });
  const tooBig = await mf.dispatchFetch('https://openluck.test/api/draws', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      authorization: `Bearer ${SECRET}`,
      'idempotency-key': nextKey(),
    },
    body: huge,
  });
  assert.equal(tooBig.status, 413);
  assert.equal((await tooBig.json()).error, 'BODY_TOO_LARGE');
});

test('requires a future target block with the configured safety margin', async (t) => {
  const { mf } = await setup(t);

  const tooSoon = await requestCreate(mf, await payload({ targetBlock: 1020 }));
  assert.equal(tooSoon.res.status, 400);
  assert.equal(tooSoon.json.error, 'TARGET_BLOCK_NOT_FUTURE');
  assert.equal(tooSoon.json.details.latestBlock, 1000);
  assert.equal(tooSoon.json.details.minimumTargetBlock, 1021);

  const boundary = await requestCreate(mf, await payload({ targetBlock: 1021 }));
  assert.equal(boundary.res.status, 201);
});

// ── Idempotency ──────────────────────────────────────────────────────────────

test('same key + same payload returns the same order without another RPC call', async (t) => {
  const { mf, db, rpc } = await setup(t);
  const body = await payload({ clientId: 'tenant-idem' });
  const key = nextKey();

  const first = await requestCreate(mf, body, { key });
  assert.equal(first.res.status, 201);
  const callsAfterFirst = rpc.state.calls.length;

  const second = await requestCreate(mf, body, { key });
  assert.equal(second.res.status, 200);
  assert.equal(second.res.headers.get('idempotent-replayed'), 'true');
  assert.equal(second.json.id, first.json.id);
  assert.equal(rpc.state.calls.length, callsAfterFirst, 'replay must not touch the RPC');

  const rows = await db.prepare('SELECT COUNT(*) AS n FROM draws WHERE client_id = ?').bind('tenant-idem').first();
  assert.equal(rows.n, 1);
});

test('replay still works while the RPC is down', async (t) => {
  const { mf, rpc } = await setup(t);
  const body = await payload({ clientId: 'tenant-replay' });
  const key = nextKey();
  const first = await requestCreate(mf, body, { key });
  assert.equal(first.res.status, 201);

  rpc.state.mode = 'http500';
  const replay = await requestCreate(mf, body, { key });
  assert.equal(replay.res.status, 200);
  assert.equal(replay.json.id, first.json.id);
});

test('same key with a different payload is a 409, other clients may reuse the key', async (t) => {
  const { mf } = await setup(t);
  const key = nextKey();
  const body = await payload({ clientId: 'tenant-conflict' });

  const first = await requestCreate(mf, body, { key });
  assert.equal(first.res.status, 201);

  const changed = await requestCreate(mf, { ...body, title: 'Changed title' }, { key });
  assert.equal(changed.res.status, 409);
  assert.equal(changed.json.error, 'IDEMPOTENCY_CONFLICT');

  const otherClient = await requestCreate(mf, { ...body, clientId: 'tenant-other' }, { key });
  assert.equal(otherClient.res.status, 201);
  assert.notEqual(otherClient.json.id, first.json.id);
});

test('concurrent identical creates collapse onto one row', async (t) => {
  const { mf, db } = await setup(t);
  const body = await payload({ clientId: 'tenant-concurrent' });
  const key = nextKey();

  const results = await Promise.all(Array.from({ length: 8 }, () => requestCreate(mf, body, { key })));

  for (const result of results) {
    assert.ok([200, 201].includes(result.res.status), JSON.stringify(result.json));
  }
  const ids = new Set(results.map((result) => result.json.id));
  assert.equal(ids.size, 1);

  const row = await db.prepare('SELECT COUNT(*) AS n FROM draws WHERE client_id = ?').bind('tenant-concurrent').first();
  assert.equal(row.n, 1);
});

test('the unique (client_id, idempotency_key) index rejects duplicate inserts at the database', async (t) => {
  const { db } = await setup(t);
  const insert = db.prepare(
    `INSERT INTO draws (
       id, client_id, idempotency_key, payload_hash, title, total, count, target_block,
       prize_slots_json, prize_digest, roster_digest, rules_version, status, chain_id,
       created_at, created_chain_height, updated_at
     ) VALUES (?, 'c', 'k', 'p', 't', 2, 1, 1, '[]', ?, ?, 'openluck-sha256-v1-order',
       'pending', 1, '2026-01-01T00:00:00Z', 1, '2026-01-01T00:00:00Z')`,
  );
  const digest = 'a'.repeat(64);
  await insert.bind('id-1', digest, digest).run();
  await assert.rejects(() => insert.bind('id-2', digest, digest).run(), /UNIQUE/i);
});

test('rate limiting applies to non-idempotent creates', async (t) => {
  const { mf, db } = await setup(t, { rateLimit: '2' });
  const body = await payload({ clientId: 'tenant-rate' });

  const first = await requestCreate(mf, body);
  assert.equal(first.res.status, 201);
  const second = await requestCreate(mf, { ...body, title: 'Second' });
  assert.equal(second.res.status, 201);
  const third = await requestCreate(mf, { ...body, title: 'Third' });
  assert.equal(third.res.status, 429);
  assert.equal(third.json.error, 'RATE_LIMITED');
  assert.ok(Number(third.res.headers.get('retry-after')) >= 1);

  const row = await db.prepare('SELECT COUNT(*) AS n FROM draws WHERE client_id = ?').bind('tenant-rate').first();
  assert.equal(row.n, 2);
});

// ── CORS / origin boundary ────────────────────────────────────────────────────

test('authenticated writes only accept allowlisted browser origins', async (t) => {
  const { mf } = await setup(t);
  const body = await payload();

  const denied = await requestCreate(mf, body, { origin: 'https://evil.example' });
  assert.equal(denied.res.status, 403);
  assert.equal(denied.json.error, 'ORIGIN_NOT_ALLOWED');

  const allowed = await requestCreate(mf, body, { origin: 'https://snowball.example' });
  assert.equal(allowed.res.status, 201);
  assert.equal(allowed.res.headers.get('access-control-allow-origin'), 'https://snowball.example');

  const preflight = await mf.dispatchFetch('https://openluck.test/api/draws', {
    method: 'OPTIONS',
    headers: {
      origin: 'https://snowball.example',
      'access-control-request-method': 'POST',
      'access-control-request-headers': 'authorization, content-type, idempotency-key',
    },
  });
  assert.equal(preflight.status, 204);
  assert.equal(preflight.headers.get('access-control-allow-origin'), 'https://snowball.example');
  assert.equal(preflight.headers.get('access-control-allow-methods'), 'POST, OPTIONS');

  const badPreflight = await mf.dispatchFetch('https://openluck.test/api/draws', {
    method: 'OPTIONS',
    headers: { origin: 'https://evil.example' },
  });
  assert.equal(badPreflight.status, 403);
});

// ── RPC trust boundary at creation ───────────────────────────────────────────

test('creation refuses a non-mainnet RPC and a malformed RPC response', async (t) => {
  const { mf, db, rpc } = await setup(t);
  const body = await payload({ clientId: 'tenant-chain' });

  rpc.state.chainId = 137;
  const wrongChain = await requestCreate(mf, body);
  assert.equal(wrongChain.res.status, 502);
  assert.equal(wrongChain.json.error, 'RPC_WRONG_CHAIN');

  rpc.state.chainId = 1;
  rpc.state.mode = 'badjson';
  const badJson = await requestCreate(mf, body);
  assert.equal(badJson.res.status, 502);
  assert.equal(badJson.json.error, 'RPC_BAD_RESPONSE');

  const row = await db.prepare('SELECT COUNT(*) AS n FROM draws WHERE client_id = ?').bind('tenant-chain').first();
  assert.equal(row.n, 0);
});

test('retryable RPC failures do not create a row, and the same key can retry later', async (t) => {
  const { mf, db, rpc } = await setup(t);
  const body = await payload({ clientId: 'tenant-retry' });
  const key = nextKey();

  rpc.state.mode = 'network';
  const failed = await requestCreate(mf, body, { key });
  assert.equal(failed.res.status, 503);
  assert.equal(failed.json.error, 'RPC_UNAVAILABLE');
  assert.equal(failed.json.retryable, true);
  assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM draws').first()).n, 0);

  rpc.state.mode = 'ok';
  const retried = await requestCreate(mf, body, { key });
  assert.equal(retried.res.status, 201);
});

// ── Settlement ───────────────────────────────────────────────────────────────

test('GET never settles or writes on its own', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.setBlock(1100);
  rpc.state.head = 1120;
  const calls = rpc.state.calls.length;

  const { json } = await requestGet(mf, draw.id);
  assert.equal(json.status, 'pending');
  assert.equal(rpc.state.calls.length, calls);
});

test('settle requires the write secret', async (t) => {
  const { mf } = await setup(t);
  const { draw } = await createOk(mf);

  const { res, json } = await requestSettle(mf, draw.id, { secret: null });
  assert.equal(res.status, 401);
  assert.equal(json.error, 'UNAUTHORIZED');
});

test('settle stays pending before the confirmation policy is met', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.setBlock(1100);
  rpc.state.head = 1105; // 6 confirmations, policy needs 12

  const { res, json } = await requestSettle(mf, draw.id);
  assert.equal(res.status, 200);
  assert.equal(json.status, 'pending');
  assert.equal(json.block, null);
  assert.equal(json.settlement.attempts, 1);
  assert.equal(json.settlement.lastError, 'AWAITING_CONFIRMATIONS');
  assert.equal(json.settlement.retryable, true);
});

test('verified block matches the frozen algorithm and raw winner order drives prize slots', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw, body } = await createOk(mf);
  rpc.setBlock(1100, { hash: ZERO_HASH });
  rpc.state.head = 1111; // 12 confirmations
  rpc.state.finalizedHead = null;

  const { res, json } = await requestSettle(mf, draw.id);
  assert.equal(res.status, 200, JSON.stringify(json));
  assert.equal(json.status, 'provisional');
  assert.deepEqual(json.block, {
    number: 1100,
    hash: ZERO_HASH,
    timestamp: 1700000000 + 1100 * 12,
    confirmations: 12,
    finalized: false,
  });

  // Upstream 1cdbd64 vector: first-seen order, not the sorted list.
  assert.deepEqual(json.winnerOrder, [81, 40, 50]);
  assert.deepEqual(json.winners, [40, 50, 81]);
  assert.deepEqual(json.assignments, [
    { number: 81, slotId: 'gold', name: 'Gold prize' },
    { number: 40, slotId: 'silver', name: 'Silver prize' },
    { number: 50, slotId: 'bronze', name: 'Bronze prize' },
  ]);
  assert.equal(
    json.resultDigest,
    expectedResultDigest({
      targetBlock: 1100,
      blockHash: ZERO_HASH,
      total: 100,
      count: 3,
      prizeDigest: body.prizeDigest,
      rosterDigest: body.rosterDigest,
      winnerOrder: [81, 40, 50],
      slots: DEFAULT_SLOTS,
    }),
  );
  assert.equal(json.settlement.retryable, true);
  assert.ok(json.settlement.verifiedAt);

  // Re-settling is a no-op with the same result.
  const again = await requestSettle(mf, draw.id);
  assert.equal(again.res.status, 200);
  assert.equal(again.res.headers.get('x-openluck-updated'), '0');
  assert.deepEqual(again.json.winnerOrder, [81, 40, 50]);
});

test('finalized blocks complete the draw and results are never overwritten', async (t) => {
  const { mf, db, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.setBlock(1100, { hash: ZERO_HASH });
  rpc.state.head = 1111;
  rpc.state.finalizedHead = null;

  const provisional = await requestSettle(mf, draw.id);
  assert.equal(provisional.json.status, 'provisional');

  rpc.state.finalizedHead = 1100;
  const completed = await requestSettle(mf, draw.id);
  assert.equal(completed.json.status, 'completed');
  assert.equal(completed.json.block.finalized, true);
  assert.equal(completed.json.settlement.retryable, false);
  assert.ok(completed.json.settlement.finalizedAt);
  assert.deepEqual(completed.json.winnerOrder, [81, 40, 50]);
  assert.equal(completed.json.resultDigest, provisional.json.resultDigest);

  const callsAfterComplete = rpc.state.calls.length;
  rpc.setBlock(1100, { hash: '0x' + 'f'.repeat(64) });
  rpc.state.mode = 'network';

  const immutable = await requestSettle(mf, draw.id);
  assert.equal(immutable.res.status, 200);
  assert.equal(immutable.json.status, 'completed');
  assert.deepEqual(immutable.json.winnerOrder, [81, 40, 50]);
  assert.equal(immutable.json.resultDigest, provisional.json.resultDigest);
  assert.equal(rpc.state.calls.length, callsAfterComplete, 'completed draws must not re-query the chain');

  const row = await db.prepare('SELECT status, winner_order_json FROM draws WHERE id = ?').bind(draw.id).first();
  assert.equal(row.status, 'completed');
  assert.equal(row.winner_order_json, '[81,40,50]');
});

test('confirmations alone never complete a draw without a valid finalized block', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.setBlock(1100, { hash: ZERO_HASH });
  rpc.state.head = 2000; // 900 confirmations, well past any depth heuristic
  rpc.state.finalizedHead = null;

  const { json } = await requestSettle(mf, draw.id);
  assert.equal(json.status, 'provisional');
  assert.equal(json.block.finalized, false);
  assert.equal(json.settlement.finalizedAt, null);
  assert.equal(json.settlement.retryable, true);

  // Malformed finality data must not be trusted either.
  rpc.state.finalizedHead = 1099;
  rpc.state.overrides.set(1099, { number: '0x44b', hash: '0xnothex', timestamp: '0x1' });
  const malformed = await requestSettle(mf, draw.id);
  assert.equal(malformed.json.status, 'provisional');
  assert.equal(malformed.json.block.finalized, false);
  assert.equal(malformed.json.settlement.lastError, 'RPC_BAD_RESPONSE');

  // A finalized height below the target is not finality for this draw.
  rpc.state.overrides.delete(1099);
  const below = await requestSettle(mf, draw.id);
  assert.equal(below.json.status, 'provisional');
  assert.equal(below.json.settlement.lastError, null);
});

test('concurrent different-hash writers cannot overwrite the stored block', async (t) => {
  const { mf, db } = await setup(t);
  const { draw } = await createOk(mf);
  const row = await db.prepare('SELECT * FROM draws WHERE id = ?').bind(draw.id).first();
  const { persistSettlement } = await import('../functions/api/_lib/draws/store.js');

  const base = {
    id: draw.id,
    status: 'provisional',
    targetBlock: row.target_block,
    total: row.total,
    count: row.count,
    prizeDigest: row.prize_digest,
    rosterDigest: row.roster_digest,
    blockNumber: row.target_block,
    blockTimestamp: 1,
    winnerOrder: [81, 40, 50],
    winners: [40, 50, 81],
    assignments: [
      { number: 81, slotId: 'gold', name: 'Gold prize' },
      { number: 40, slotId: 'silver', name: 'Silver prize' },
      { number: 50, slotId: 'bronze', name: 'Bronze prize' },
    ],
    resultDigest: 'a'.repeat(64),
    verifiedAt: new Date().toISOString(),
    finalizedAt: null,
    verifiedHead: 1111,
    confirmations: 12,
    finalized: false,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
  const hashA = '0x' + 'a'.repeat(64);
  const hashB = '0x' + 'b'.repeat(64);
  const [changesA, changesB] = await Promise.all([
    persistSettlement(db, { ...base, blockHash: hashA }),
    persistSettlement(db, { ...base, blockHash: hashB }),
  ]);
  assert.equal(changesA + changesB, 1, 'only one concurrent writer may store a block hash');

  const after = await db.prepare('SELECT block_hash, winner_order_json FROM draws WHERE id = ?').bind(draw.id).first();
  assert.ok(after.block_hash === hashA || after.block_hash === hashB);
  assert.equal(after.winner_order_json, '[81,40,50]');
});

test('completed rows reject late writers with a different block or result', async (t) => {
  const { mf, db, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.setBlock(1100, { hash: ZERO_HASH });
  rpc.state.head = 1111;
  rpc.state.finalizedHead = 1100;
  const completed = await requestSettle(mf, draw.id);
  assert.equal(completed.json.status, 'completed');

  const row = await db.prepare('SELECT * FROM draws WHERE id = ?').bind(draw.id).first();
  const { persistSettlement, markFailed } = await import('../functions/api/_lib/draws/store.js');
  const hostile = {
    id: draw.id,
    status: 'completed',
    targetBlock: row.target_block,
    total: row.total,
    count: row.count,
    prizeDigest: row.prize_digest,
    rosterDigest: row.roster_digest,
    blockHash: '0x' + 'f'.repeat(64),
    blockNumber: 1100,
    blockTimestamp: 1,
    winnerOrder: [1],
    winners: [1],
    assignments: [{ number: 1, slotId: 'gold', name: 'Gold prize' }],
    resultDigest: 'f'.repeat(64),
    verifiedAt: row.verified_at,
    finalizedAt: row.finalized_at,
    verifiedHead: 2000,
    confirmations: 900,
    finalized: true,
    lastError: null,
    updatedAt: new Date().toISOString(),
  };
  assert.equal(await persistSettlement(db, hostile), 0);
  assert.equal(await persistSettlement(db, { ...hostile, blockHash: ZERO_HASH, status: 'provisional' }), 0);
  await markFailed(db, { id: draw.id, error: 'CHAIN_REORG', updatedAt: new Date().toISOString() });

  const after = await db.prepare('SELECT status, block_hash, winner_order_json, result_digest FROM draws WHERE id = ?').bind(draw.id).first();
  assert.equal(after.status, 'completed');
  assert.equal(after.block_hash, ZERO_HASH);
  assert.equal(after.winner_order_json, '[81,40,50]');
  assert.equal(after.result_digest, row.result_digest);
});

test('provider RPC error text is never exposed to callers', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.setBlock(1100, { hash: ZERO_HASH });
  rpc.state.head = 1111;
  rpc.state.mode = 'provider-error';

  const settle = await requestSettle(mf, draw.id);
  assert.equal(settle.res.status, 200);
  assert.equal(settle.json.status, 'pending');
  assert.equal(settle.json.settlement.lastError, 'RPC_PROVIDER_ERROR');
  assert.equal(settle.json.settlement.retryable, true);

  const create = await requestCreate(mf, await payload({ title: 'provider error draw' }));
  assert.equal(create.res.status, 503);
  assert.equal(create.json.error, 'RPC_PROVIDER_ERROR');
  assert.equal(create.json.retryable, true);

  for (const raw of [JSON.stringify(settle.json), JSON.stringify(create.json)]) {
    assert.ok(!raw.includes('SUPERSECRET'));
    assert.ok(!raw.includes('rpc.internal.example'));
    assert.ok(!raw.includes('private upstream'));
  }
});

test('a pre-finality reorg fails the draw and never re-draws with a new hash', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.setBlock(1100, { hash: ZERO_HASH });
  rpc.state.head = 1111;
  rpc.state.finalizedHead = null;

  const provisional = await requestSettle(mf, draw.id);
  assert.equal(provisional.json.status, 'provisional');
  const originalOrder = provisional.json.winnerOrder;

  const otherHash = '0x' + 'e'.repeat(64);
  rpc.setBlock(1100, { hash: otherHash });
  const failed = await requestSettle(mf, draw.id);
  assert.equal(failed.res.status, 200);
  assert.equal(failed.json.status, 'failed');
  assert.equal(failed.json.settlement.lastError, 'CHAIN_REORG');
  assert.equal(failed.json.settlement.retryable, false);
  assert.deepEqual(failed.json.winnerOrder, originalOrder);

  const calls = rpc.state.calls.length;
  const retry = await requestSettle(mf, draw.id);
  assert.equal(retry.json.status, 'failed');
  assert.equal(rpc.state.calls.length, calls, 'failed draws are terminal');
});

test('retryable settlement failures stay pending and recover on the next poll', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.setBlock(1100, { hash: ZERO_HASH });
  rpc.state.head = 1111;

  rpc.state.mode = 'http500';
  const failed = await requestSettle(mf, draw.id);
  assert.equal(failed.res.status, 200);
  assert.equal(failed.json.status, 'pending');
  assert.equal(failed.json.settlement.lastError, 'RPC_HTTP_ERROR');
  assert.equal(failed.json.settlement.retryable, true);
  assert.ok(failed.json.settlement.attempts >= 1);

  rpc.state.mode = 'ok';
  rpc.state.finalizedHead = null;
  const recovered = await requestSettle(mf, draw.id);
  assert.equal(recovered.json.status, 'provisional');
  assert.deepEqual(recovered.json.winnerOrder, [81, 40, 50]);
});

test('a block response for the wrong height or shape is rejected without storing a result', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.state.head = 1111;
  rpc.state.overrides.set(1100, {
    number: '0x44d', // 1101
    hash: ZERO_HASH,
    timestamp: '0x1',
  });

  const { res, json } = await requestSettle(mf, draw.id);
  assert.equal(res.status, 502);
  assert.equal(json.error, 'RPC_BAD_BLOCK');

  const read = await requestGet(mf, draw.id);
  assert.equal(read.json.status, 'pending');
  assert.equal(read.json.block, null);
});

test('settlement refuses a non-mainnet RPC and leaves the order pending', async (t) => {
  const { mf, rpc } = await setup(t);
  const { draw } = await createOk(mf);
  rpc.state.chainId = 137;

  const { res, json } = await requestSettle(mf, draw.id);
  assert.equal(res.status, 502);
  assert.equal(json.error, 'RPC_WRONG_CHAIN');

  const read = await requestGet(mf, draw.id);
  assert.equal(read.json.status, 'pending');
});

// ── Deployment surface ───────────────────────────────────────────────────────

test('static allowlist packaging excludes tasks, tests, migrations and functions', async (t) => {
  const outDir = fs.mkdtempSync(path.join(os.tmpdir(), 'openluck-static-'));
  t.after(() => fs.rmSync(outDir, { recursive: true, force: true }));

  execFileSync('bash', [path.join(ROOT, 'scripts', 'package-static.sh'), outDir], { cwd: ROOT, stdio: 'pipe' });

  const allowlist = fs
    .readFileSync(path.join(ROOT, 'scripts', 'static-allowlist.txt'), 'utf8')
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line && !line.startsWith('#'));

  const copied = fs.readdirSync(outDir).sort();
  assert.deepEqual(copied, [...allowlist].sort());
  assert.ok(copied.includes('draw.html'));
  for (const forbidden of ['tasks', 'tests', 'migrations', 'functions', 'node_modules', 'package.json', 'wrangler.toml', '.git']) {
    assert.ok(!copied.includes(forbidden), `${forbidden} must not be published`);
  }
  for (const file of allowlist) {
    assert.ok(fs.existsSync(path.join(ROOT, file)), `${file} is missing from the repository`);
  }
});

test('draw.html renders only via textContent and never touches secrets or localStorage', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'draw.html'), 'utf8');
  assert.ok(!/innerHTML/.test(html), 'draw.html must not use innerHTML');
  assert.ok(!/localStorage/.test(html), 'verification must not depend on localStorage');
  assert.ok(!/Authorization/i.test(html), 'public page must not send credentials');
  assert.ok(/textContent/.test(html));
  assert.ok(/\/api\/draws\//.test(html));
});

test('draw.html constrains long hashes and tables on narrow screens', async () => {
  const html = fs.readFileSync(path.join(ROOT, 'draw.html'), 'utf8');
  assert.match(html, /<meta name="viewport" content="width=device-width, initial-scale=1\.0">/);
  assert.match(html, /table-layout:\s*fixed/, 'tables must not size to unbreakable digest strings');
  assert.match(html, /overflow-wrap:\s*anywhere/, 'long hashes must wrap inside table cells');
  assert.match(html, /pre\s*\{[^}]*max-width:\s*100%/s, 'code blocks scroll internally, not the page');
});
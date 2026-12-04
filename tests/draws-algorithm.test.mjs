import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ascendingCopy,
  buildAssignments,
  computeResultDigest,
  selectWinnerOrder,
} from '../functions/api/_lib/draws/algorithm.js';

// Vectors come from the frozen upstream implementation at OpenLuck commit
// 1cdbd64 (`selectWinners` in index.html) and were cross-checked with an
// independent Python SHA-256 implementation.
const VECTORS = [
  {
    name: 'all-zero block hash, 100 participants, 3 winners',
    hash: '0'.repeat(64),
    total: 100,
    count: 3,
    order: [81, 40, 50],
    sorted: [40, 50, 81],
  },
  {
    name: 'all-a block hash, 17 participants, 8 winners',
    hash: 'a'.repeat(64),
    total: 17,
    count: 8,
    order: [9, 13, 5, 8, 10, 4, 2, 16],
    sorted: [2, 4, 5, 8, 9, 10, 13, 16],
  },
  {
    name: 'Ethereum mainnet block 21000000 hash',
    hash: 'f5e1d15a3e380006bd271e73c8eeed75fafc3ae6942b16f63c21361079bba709',
    total: 1000,
    count: 10,
    order: [560, 991, 337, 655, 660, 999, 76, 906, 937, 285],
    sorted: [76, 285, 337, 560, 655, 660, 906, 937, 991, 999],
  },
];

for (const vector of VECTORS) {
  test(`upstream compatibility: ${vector.name}`, async () => {
    const order = await selectWinnerOrder(vector.hash, vector.total, vector.count);
    assert.deepEqual(order, vector.order);
    assert.deepEqual(ascendingCopy(order), vector.sorted);
    assert.equal(new Set(order).size, vector.count);
    assert.ok(order.every((number) => Number.isInteger(number) && number >= 1 && number <= vector.total));
  });
}

test('0x prefix and uppercase block hashes are normalized like the upstream code', async () => {
  assert.deepEqual(await selectWinnerOrder('0x' + 'A'.repeat(64), 17, 8), [9, 13, 5, 8, 10, 4, 2, 16]);
});

test('assignments follow winnerOrder position, not the ascending number order', async () => {
  const slots = [
    { slotId: 'gold', name: 'Gold prize' },
    { slotId: 'silver', name: 'Silver prize' },
    { slotId: 'bronze', name: 'Bronze prize' },
  ];
  const order = [81, 40, 50];
  assert.deepEqual(buildAssignments(order, slots), [
    { number: 81, slotId: 'gold', name: 'Gold prize' },
    { number: 40, slotId: 'silver', name: 'Silver prize' },
    { number: 50, slotId: 'bronze', name: 'Bronze prize' },
  ]);
});

test('1000 participants and 1000 prizes yield a complete unique permutation', async () => {
  const order = await selectWinnerOrder('b'.repeat(64), 1000, 1000);
  assert.equal(order.length, 1000);
  assert.equal(new Set(order).size, 1000);
  assert.deepEqual(ascendingCopy(order), Array.from({ length: 1000 }, (_, i) => i + 1));
});

test('result digest is canonical and sensitive to prize assignment', async () => {
  const slots = [
    { slotId: 'gold', name: 'Gold prize' },
    { slotId: 'silver', name: 'Silver prize' },
  ];
  const order = [7, 2];
  const assignments = buildAssignments(order, slots);
  const base = {
    targetBlock: 1100,
    blockHash: '0x' + '1'.repeat(64),
    total: 10,
    count: 2,
    prizeDigest: 'c'.repeat(64),
    rosterDigest: 'd'.repeat(64),
    winnerOrder: order,
    assignments,
  };
  const digest = await computeResultDigest(base);
  assert.match(digest, /^[0-9a-f]{64}$/);
  assert.equal(digest, await computeResultDigest(base));

  const swapped = await computeResultDigest({ ...base, assignments: buildAssignments([2, 7], slots) });
  assert.notEqual(swapped, digest);
});
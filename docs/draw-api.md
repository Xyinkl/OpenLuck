# OpenLuck Draw Orders (Snowball) — API & Operations

Status: implemented on branch `snowball-draw-orders`, not deployed. Legacy
`/api/lottery`, `index.html`, `history.html`, `i18n.js`, `analytics.js` and the
`OPENLUCK_KV` data are untouched.

- `POST /api/draws` — create an immutable future-block draw order (Snowball only)
- `GET /api/draws/{id}` — public verification view (read-only, no writes)
- `POST /api/draws/{id}/settle` — idempotent settlement trigger (Snowball only)
- `GET /draw.html?id={id}` — public verification page

---

## 1. Authentication and transport

| Item | Value |
| --- | --- |
| Create/settle auth | `Authorization: Bearer <DRAW_ADMIN_SECRET>` |
| Idempotency header | `Idempotency-Key: <8-128 chars of A-Za-z0-9._:->` |
| Content type | `application/json` (charset suffix allowed) |
| Max body | 262,144 bytes (256 KiB) |
| Public CORS | `Access-Control-Allow-Origin: *` on `GET` |
| Browser write CORS | only when `Origin` is listed in `DRAW_ALLOWED_ORIGINS`; otherwise 403 |
| Server-to-server | no `Origin` header required |

- If `DRAW_ADMIN_SECRET` is missing or shorter than 24 characters the write
  endpoints return `503 NOT_CONFIGURED` (fail closed). The public page is still
  served; `GET` returns `503` until `DRAW_DB` is bound.
- Bearer comparison is constant-time (both sides hashed with SHA-256 first).
- Secrets are never logged, echoed, or stored in D1.
- Rate limit (default 60 creates per client/IP per fixed UTC hour) is applied
  after validation and before the RPC call. `429 RATE_LIMITED` includes
  `Retry-After`. Idempotent replays do not consume quota.

---

## 2. `POST /api/draws`

### Request

```json
{
  "clientId": "snowball-prod",
  "title": "Snowball weekly draw #42",
  "total": 100,
  "count": 3,
  "targetBlock": 21000120,
  "prizeSlots": [
    { "slotId": "gold",   "name": "Gold prize" },
    { "slotId": "silver", "name": "Silver prize" },
    { "slotId": "bronze", "name": "Bronze prize" }
  ],
  "prizeDigest": "<64 hex>",
  "rosterDigest": "<64 hex commitment supplied by Snowball>",
  "rulesVersion": "openluck-sha256-v1-order"
}
```

| Field | Rule |
| --- | --- |
| `clientId` | 1-64 chars `A-Za-z0-9._:-`; identifies the calling Snowball tenant |
| `title` | string, 1-100 characters after trimming; no control characters |
| `total` | integer 2-1000 |
| `count` | integer 1-`total` (the old 80% cap does not apply to new orders) |
| `targetBlock` | integer; must be `>= chainHead + DRAW_MIN_BLOCK_MARGIN + 1` |
| `prizeSlots` | array of exactly `count` plain objects `{slotId, name}` |
| `slotId` | unique, 1-64 chars `A-Za-z0-9._:-`; array order is frozen |
| `name` | string, 1-100 characters, non-blank, no control characters |
| `prizeDigest` | 64 hex; must equal the canonical digest below |
| `rosterDigest` | 64 hex; opaque commitment to Snowball's roster (not the roster itself) |
| `rulesVersion` | optional; if present must be `openluck-sha256-v1-order` |

Unknown top-level fields, extra slot keys, strings where integers are required,
floats, and missing fields are all rejected with `400`.

### Canonical `prizeDigest`

```
prizeDigest = lowercase_hex( SHA-256( UTF-8( JSON.stringify(
  prizeSlots.map(slot => ({ slotId: slot.slotId, name: slot.name }))
) ) ) )
```

- No whitespace; key order is always `slotId`, then `name`; array order is the
  submitted order.
- Python verifier must use
  `json.dumps([...], ensure_ascii=False, separators=(',', ':'))`
  so non-ASCII names are not escaped.
- JavaScript verifier can use `JSON.stringify` directly.

### Success

New order → `201`:

```json
{
  "id": "5b0f0e3a-9f7a-4c3f-8d2e-2b1f0a9c8d7e",
  "status": "pending",
  "targetBlock": 21000120,
  "rulesVersion": "openluck-sha256-v1-order",
  "prizeDigest": "…",
  "rosterDigest": "…",
  "createdAt": "2026-12-04T12:00:00.000Z",
  "createdChainHeight": 21000000,
  "url": "/draw.html?id=5b0f0e3a-9f7a-4c3f-8d2e-2b1f0a9c8d7e"
}
```

- The response deliberately does **not** include `clientId`, the idempotency
  key, the payload hash, roster contents, or any player identity.
- `createdChainHeight` is the Ethereum head observed from the trusted RPC at
  creation time (server-side `eth_blockNumber`), recorded for audit.

### Idempotency

`(clientId, Idempotency-Key)` has a **unique database index**. The create path
does not use a KV get-then-put.

- Same key + same normalized payload → `200`, same order, header
  `Idempotent-Replayed: true`. The replay path makes no RPC call and does not
  consume rate-limit quota.
- Same key + different payload (or different digests/count/target) → `409
  IDEMPOTENCY_CONFLICT`.
- Concurrent identical creates: the database unique index decides; all
  responses point at one row.
- The key is never returned to the public.

---

## 3. `GET /api/draws/{id}`

Public, cacheable never (`Cache-Control: no-store`), no authentication, and it
never triggers settlement or any other write.

```json
{
  "id": "5b0f0e3a-9f7a-4c3f-8d2e-2b1f0a9c8d7e",
  "title": "Snowball weekly draw #42",
  "status": "completed",
  "rulesVersion": "openluck-sha256-v1-order",
  "algorithm": "sha256-blockhash-v1",
  "chainId": 1,
  "targetBlock": 21000120,
  "total": 100,
  "count": 3,
  "prizeSlots": [
    { "slotId": "gold",   "name": "Gold prize" },
    { "slotId": "silver", "name": "Silver prize" },
    { "slotId": "bronze", "name": "Bronze prize" }
  ],
  "prizeDigest": "…",
  "rosterDigest": "…",
  "createdAt": "2026-12-04T12:00:00.000Z",
  "createdChainHeight": 21000000,
  "block": {
    "number": 21000120,
    "hash": "0x…64 hex…",
    "timestamp": 1790000000,
    "confirmations": 15,
    "finalized": true
  },
  "winnerOrder": [81, 40, 50],
  "winners": [40, 50, 81],
  "assignments": [
    { "number": 81, "slotId": "gold",   "name": "Gold prize" },
    { "number": 40, "slotId": "silver", "name": "Silver prize" },
    { "number": 50, "slotId": "bronze", "name": "Bronze prize" }
  ],
  "resultDigest": "…",
  "settlement": {
    "attempts": 3,
    "lastError": null,
    "retryable": false,
    "verifiedAt": "2026-12-04T12:02:10.000Z",
    "finalizedAt": "2026-12-04T12:18:40.000Z",
    "verifiedHead": 21000134
  }
}
```

Before a result exists, `block`, `winnerOrder`, `winners`, `assignments` and
`resultDigest` are `null`; `settlement.retryable` is `true` while
`pending`/`provisional`.

- `winnerOrder` — raw first-seen order produced by the frozen upstream
  `selectWinners` algorithm (OpenLuck commit `1cdbd64`), after duplicate
  skipping.
- `winners` — ascending numeric copy of `winnerOrder`, for display/collection
  checks only.
- `assignments[i]` — `winnerOrder[i]` assigned to `prizeSlots[i]`. The raw
  order, not the ascending list, drives prize value.
- `block.confirmations` — `verifiedHead - targetBlock + 1` observed when the
  result was verified (informational; may lag the current head).
- `settlement.lastError` — machine string such as `AWAITING_CONFIRMATIONS`,
  `RPC_HTTP_ERROR`, `RPC_UNAVAILABLE`, `RPC_BAD_RESPONSE`,
  `BLOCK_NOT_AVAILABLE`, `FINALITY_HASH_MISMATCH`, `CHAIN_REORG`.

### `resultDigest`

```
SHA-256( UTF-8( JSON.stringify({
  rulesVersion, algorithm, chainId, targetBlock, blockHash,
  total, count, prizeDigest, rosterDigest, winnerOrder,
  assignments: assignments.map(a => ({ number: a.number, slotId: a.slotId, name: a.name }))
}) ) )
```

Key order above is part of the contract; `assignments` keys are `number`,
`slotId`, `name` in that order.

---

## 4. `POST /api/draws/{id}/settle`

Same Bearer secret as create. Idempotent; Snowball can poll it.

```bash
curl -X POST https://openluck.vtx.space/api/draws/$ID/settle \
  -H "Authorization: Bearer $DRAW_ADMIN_SECRET"
```

Returns the same public object as `GET`, plus `X-OpenLuck-Updated: 1` when the
row changed (first result, provisional→completed) and `0` when nothing changed.
Completed/failed orders return immediately and do not call the RPC.

### Status lifecycle

| Status | Meaning |
| --- | --- |
| `pending` | Fewer than `DRAW_MIN_CONFIRMATIONS` (default 12) confirmations, target block not available, or a retryable RPC failure. Result not stored. |
| `provisional` | Target block fetched and hash verified; result computed and stored; waiting for finality. A pre-finality reorg turns this terminal (`failed`) instead of redrawing. |
| `completed` | The RPC's structurally valid `finalized` block covers the target block. Immutable; later settle calls do not touch the RPC. There is no confirmation-count fallback: a provider without a usable `finalized` tag stays `provisional`. |
| `failed` | Terminal protocol error (`CHAIN_REORG`). Never re-drawn with another hash; requires operator action. |

### Chain verification rules

- RPC URL is server configuration only (`DRAW_RPC_URL`); clients cannot choose
  it and it must be `https` (loopback `http` is allowed only for local tests).
- Every settlement checks `eth_chainId == 0x1` (Ethereum mainnet).
- The block is requested by number and must come back with the **same number**,
  a 64-hex `hash`, and an integer `timestamp`; otherwise
  `502 RPC_BAD_BLOCK` and nothing is stored.
- Once a block hash is stored it is never replaced. A different hash for the
  same height before finality produces `failed / CHAIN_REORG`; the previously
  computed `winnerOrder` is kept for audit but must not be paid out.
- **Finality** comes only from a structurally verified `finalized` block whose
  height is at least the target. A missing tag, malformed payload, provider
  error, or finalized height below the target keeps the verified result
  `provisional` with `finalized: false` and `retryable: true`; there is no
  confirmation-count fallback. At the same height, the finalized hash must also
  match the stored target hash.
- The server never accepts client-supplied winners, hashes, chain ids, or
  result digests.

### Recommended Snowball polling flow

1. `POST /api/draws` with a fresh `Idempotency-Key`; persist the returned `id`
   (this is the durable order, not browser state).
2. Poll `GET /api/draws/{id}` every 15-30 s. `GET` is read-only.
3. When the target block should be mined and `status != completed/failed`, call
   `POST /api/draws/{id}/settle` every 30-60 s (with backoff on 429/503).
4. Stop on `completed` or `failed`. If `failed` with `CHAIN_REORG`, alert an
   operator; do not create a replacement draw with the same intent silently.
5. Map winning numbers to Agent IDs privately; the public API never sees the
   roster or identities.

No timer or open browser is required for the draw to persist. Snowball is the
trigger; this service intentionally has no cron/scheduler.

---

## 5. Errors

Shape:

```json
{ "error": "CODE", "message": "human readable", "retryable": false }
```

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `INVALID_JSON`, `INVALID_FIELD`, `UNKNOWN_FIELD`, `PRIZE_SLOTS_LENGTH_MISMATCH`, `DUPLICATE_SLOT_ID`, `PRIZE_DIGEST_MISMATCH`, `UNSUPPORTED_RULES_VERSION`, `TARGET_BLOCK_NOT_FUTURE`, `INVALID_IDEMPOTENCY_KEY` | request rejected; no row written |
| 401 | `UNAUTHORIZED` | missing/wrong Bearer secret |
| 403 | `ORIGIN_NOT_ALLOWED` | browser `Origin` not in `DRAW_ALLOWED_ORIGINS` |
| 404 | `NOT_FOUND` | unknown or malformed draw id |
| 405 | `METHOD_NOT_ALLOWED` | wrong method (includes `Allow`) |
| 409 | `IDEMPOTENCY_CONFLICT` | same key, different payload |
| 413 | `BODY_TOO_LARGE` | body above 256 KiB |
| 415 | `UNSUPPORTED_MEDIA_TYPE` | not `application/json` |
| 429 | `RATE_LIMITED` | create quota exceeded (`Retry-After`) |
| 500 | `INTERNAL_ERROR` | unexpected; no internals leaked |
| 502 | `RPC_WRONG_CHAIN`, `RPC_BAD_RESPONSE`, `RPC_BAD_BLOCK` | trusted RPC misconfigured or malformed response; no result stored |
| 503 | `NOT_CONFIGURED`, `DB_UNAVAILABLE`, `RPC_UNAVAILABLE`, `RPC_HTTP_ERROR`, `RPC_PROVIDER_ERROR` | retry later; see `retryable` |

`retryable: true` means the same request (same idempotency key) may be retried.

---

## 6. Operations configuration

### Bindings / variables (Pages project `openluck`)

| Name | Type | Required | Default / notes |
| --- | --- | --- | --- |
| `DRAW_DB` | D1 database binding | yes for new API | New, separate database. Legacy KV untouched. |
| `DRAW_ADMIN_SECRET` | secret | yes for writes | 24+ chars recommended 32 random bytes. Use `wrangler pages secret put`. |
| `DRAW_RPC_URL` | plain var | no | `https://ethereum-rpc.publicnode.com`; must be a trusted Ethereum mainnet RPC |
| `DRAW_ALLOWED_ORIGINS` | plain var | no | comma-separated bare origins, e.g. `https://snowball.example`; empty means no browser writes |
| `DRAW_MIN_BLOCK_MARGIN` | var | no | default 20; create requires `targetBlock >= head + margin + 1` |
| `DRAW_MIN_CONFIRMATIONS` | var | no | default 12; minimum confirmations before a verified result is stored as `provisional` |
| `DRAW_RATE_LIMIT_PER_HOUR` | var | no | default 60 creates per client/IP/hour |

Never put the secret in `wrangler.toml`, the repository, the page, or logs.

### D1 setup (do once, out of band)

```bash
npx wrangler d1 create openluck-draws
npx wrangler d1 migrations apply openluck-draws --remote
```

Add to the Pages project configuration (dashboard → Settings → Functions → D1
bindings, or an equivalent `wrangler.toml` block **after** replacing the id):

```toml
[[d1_databases]]
binding       = "DRAW_DB"
database_name = "openluck-draws"
database_id   = "<D1_DATABASE_ID>"
```

Then set the secret:

```bash
npx wrangler pages secret put DRAW_ADMIN_SECRET --project-name openluck
```

Local development signature check: with no `DRAW_DB` binding the new API answers
`503 NOT_CONFIGURED`; `/api/lottery`, `/`, `/history` keep working unchanged.

### Migration

`migrations/0001_draws.sql` creates:

- `draws` with a unique index on `(client_id, idempotency_key)`, a status check,
  range checks, and a mainnet chain-id check;
- `rate_limits` for the fixed-window create limit.

The unique index is the idempotency authority; D1's single primary enforces it
for concurrent inserts. No KV read-then-write is involved.

### Static assets: explicit allowlist

Deploying the repository root would publish `tasks/`, `tests/`, `migrations/`,
`node_modules/`, `wrangler.toml`, and package metadata. Do **not** do that.

`scripts/package-static.sh` copies only `scripts/static-allowlist.txt` into a
clean output directory:

```bash
npm ci
npm run package:static            # writes ./dist
npx wrangler pages deploy dist --project-name openluck --branch main
```

- Static output (`dist/`) and the Pages Functions compile entry (`./functions`)
  are separate. `wrangler` compiles `functions/` from the repository root and
  uploads `dist/` as assets; `functions/` is not copied into `dist/`.
- `ref.htm` (an unlinked NES.css reference page) is intentionally not in the
  allowlist.
- `_headers` applies the same 60-second HTML cache policy to `/draw.html` as the
  existing pages; `i18n.js`/`analytics.js` immutable rules are unchanged.
- `dist/` and `node_modules/` are git-ignored.

### Rollback

- Remove the `DRAW_DB` binding / secret and redeploy, or stop deploying the new
  `functions/api/draws*` routes. The legacy KV API and pages are untouched, so
  the old site continues to work.
- D1 data can be retained for audit or dropped independently; no old KV key is
  read or written by this feature.

---

## 7. Independent verification

Python (also shown in `draw.html`):

```python
import hashlib, json, requests

BLOCK_NUMBER = 21000120
TOTAL = 100
COUNT = 3
SLOTS = [
    {"slotId": "gold",   "name": "Gold prize"},
    {"slotId": "silver", "name": "Silver prize"},
    {"slotId": "bronze", "name": "Bronze prize"},
]

r = requests.post("https://ethereum-rpc.publicnode.com", json={
    "jsonrpc": "2.0", "id": 1, "method": "eth_getBlockByNumber",
    "params": [hex(BLOCK_NUMBER), False],
})
block_hash = r.json()["result"]["hash"]          # 0x…

order, selected, round_no = [], set(), 0
while len(order) < COUNT:
    seed = (block_hash[2:] + format(round_no, "04x")).encode()
    digest = hashlib.sha256(seed).hexdigest()
    number = int(digest[:16], 16) % TOTAL + 1
    if number not in selected:
        selected.add(number)
        order.append(number)
    round_no += 1

assignments = [
    {"number": n, "slotId": s["slotId"], "name": s["name"]}
    for n, s in zip(order, SLOTS)
]
prize_json = json.dumps(SLOTS, ensure_ascii=False, separators=(",", ":"))
print("prizeDigest", hashlib.sha256(prize_json.encode()).hexdigest())
print("winnerOrder", order)
print("winners", sorted(order))
print("assignments", assignments)
```

Cross-check that `prizeDigest`, `winnerOrder`, `winners`, and `assignments`
match the public API/page, and that Etherscan shows the same block hash.

Frozen compatibility vectors (upstream `1cdbd64`):

| Hash | total | count | winnerOrder | winners (asc) |
| --- | --- | --- | --- | --- |
| `0`×64 | 100 | 3 | `[81, 40, 50]` | `[40, 50, 81]` |
| `a`×64 | 17 | 8 | `[9, 13, 5, 8, 10, 4, 2, 16]` | `[2, 4, 5, 8, 9, 10, 13, 16]` |
| `f5e1d15a…bba709` (block 21000000) | 1000 | 10 | `[560, 991, 337, 655, 660, 999, 76, 906, 937, 285]` | `[76, 285, 337, 560, 655, 660, 906, 937, 991, 999]` |

---

## 8. Local verification

```bash
npm ci
npm test                         # 55 tests: 37 handler/D1 + 7 algorithm + 11 legacy
npm run test:draws               # new API only
bash scripts/package-static.sh /tmp/openluck-dist
npx wrangler pages functions build --outdir /tmp/openluck-fn
```

The new tests run the real `onRequest` handlers inside Miniflare/workerd with a
real local D1 database and a controllable local JSON-RPC server. They cover
auth, origin boundary, body cap, validation, digests, idempotent replay,
concurrent creates, unique-index enforcement, rate limiting, future-block
margin, wrong chain, RPC failure/recovery, provisional/complete lifecycle,
immutability after finalization, reorg terminality, public leakage, the static
allowlist, and the page's textContent-only rendering.

`draw.html` uses `table-layout: fixed` plus `overflow-wrap: anywhere` for
digest/hash cells, so a 64-hex value wraps inside its column instead of widening
the page; `pre` code blocks scroll internally (`max-width: 100%`). This was
checked in headless Chrome with long synthetic digests, hashes, slot IDs and
prize names at 320 px and 390 px: `document.documentElement.scrollWidth` equals
the viewport width in both cases.

Not covered locally: a live Pages deployment, real Ethereum finality timing,
Cloudflare edge caching/rate-limit behaviour, and browser visual QA. Do not run
a real draw against mainnet as a test.

---

## 9. Known limitations

- One trusted RPC URL per deployment; no automatic multi-provider failover.
- Settlement is pull-based (Snowball polling). There is no cron trigger, by
  design, so an open browser is never required but a poller is.
- A pre-finality reorg is terminal (`failed`) rather than automatically
  re-drawn; this favours auditability over availability.
- Completion requires the trusted RPC to expose a structurally valid
  `finalized` block at or above the target. A provider that lacks finality data
  leaves the draw `provisional` indefinitely; there is no confirmation-count
  shortcut to `completed`.
- No list/search endpoint for draw orders; Snowball stores the returned ids.
- `count` and `total` are capped at 1000; the request body cap is 256 KiB.
- The public page shows numeric winning numbers and prize slots only; player
  identity mapping stays inside Snowball.
import { RULES_VERSION } from './config.js';
import { ApiError } from './errors.js';
import { codePointLength, hasControlChars, isPlainObject, sha256Hex } from './util.js';

const CLIENT_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const SLOT_ID_RE = /^[A-Za-z0-9._:-]{1,64}$/;
const IDEMPOTENCY_KEY_RE = /^[A-Za-z0-9._:-]{8,128}$/;
const DIGEST_RE = /^[0-9a-fA-F]{64}$/;
const DRAW_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

const CREATE_FIELDS = new Set([
  'clientId',
  'title',
  'total',
  'count',
  'targetBlock',
  'prizeSlots',
  'prizeDigest',
  'rosterDigest',
  'rulesVersion',
]);

function invalid(code, message, details) {
  return new ApiError(400, code, message, details === undefined ? {} : { details });
}

export function validateIdempotencyKey(value) {
  if (typeof value !== 'string' || !IDEMPOTENCY_KEY_RE.test(value)) {
    throw invalid(
      'INVALID_IDEMPOTENCY_KEY',
      'Idempotency-Key header is required (8-128 chars, letters/digits/._:-).',
    );
  }
  return value;
}

export function validateDrawId(value) {
  if (typeof value !== 'string' || !DRAW_ID_RE.test(value)) {
    throw new ApiError(404, 'NOT_FOUND', 'Draw not found.');
  }
  return value;
}

function readInteger(body, field, min, max) {
  const value = body[field];
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < min || value > max) {
    throw invalid('INVALID_FIELD', `${field} must be an integer between ${min} and ${max}.`, { field });
  }
  return value;
}

function readText(value, field, minLength, maxLength) {
  if (typeof value !== 'string') {
    throw invalid('INVALID_FIELD', `${field} must be a string.`, { field });
  }
  if (hasControlChars(value)) {
    throw invalid('INVALID_FIELD', `${field} must not contain control characters.`, { field });
  }
  const length = codePointLength(value);
  if (length < minLength || length > maxLength) {
    throw invalid('INVALID_FIELD', `${field} must be ${minLength}-${maxLength} characters.`, { field });
  }
  return value;
}

function readDigest(body, field) {
  const value = body[field];
  if (typeof value !== 'string' || !DIGEST_RE.test(value)) {
    throw invalid('INVALID_FIELD', `${field} must be a 64-character hex SHA-256 digest.`, { field });
  }
  return value.toLowerCase();
}

/**
 * Canonical JSON used for prizeDigest. Keys are always slotId then name, and
 * the array order is preserved exactly as submitted.
 */
export function canonicalPrizeSlotsJson(slots) {
  return JSON.stringify(slots.map((slot) => ({ slotId: slot.slotId, name: slot.name })));
}

/**
 * Validate and normalize a create-draw body. Throws ApiError(400) on any
 * unknown field, wrong type, out-of-range value, or digest mismatch.
 */
export async function validateCreatePayload(body) {
  if (!isPlainObject(body)) throw invalid('INVALID_JSON', 'Request body must be a JSON object.');

  for (const key of Object.keys(body)) {
    if (!CREATE_FIELDS.has(key)) {
      throw invalid('UNKNOWN_FIELD', `Unknown field: ${key.slice(0, 64)}`, { field: key.slice(0, 64) });
    }
  }

  if (typeof body.clientId !== 'string' || !CLIENT_ID_RE.test(body.clientId)) {
    throw invalid('INVALID_FIELD', 'clientId must be 1-64 chars of letters/digits/._:-.', { field: 'clientId' });
  }
  if (typeof body.title !== 'string' || hasControlChars(body.title)) {
    throw invalid('INVALID_FIELD', 'title must be a string without control characters.', { field: 'title' });
  }
  const title = body.title.trim();
  if (codePointLength(title) < 1 || codePointLength(title) > 100) {
    throw invalid('INVALID_FIELD', 'title must be 1-100 characters after trimming.', { field: 'title' });
  }

  const total = readInteger(body, 'total', 2, 1000);
  const count = readInteger(body, 'count', 1, total);
  const targetBlock = readInteger(body, 'targetBlock', 1, Number.MAX_SAFE_INTEGER);

  if (!Array.isArray(body.prizeSlots)) {
    throw invalid('INVALID_FIELD', 'prizeSlots must be an array.', { field: 'prizeSlots' });
  }
  if (body.prizeSlots.length !== count) {
    throw invalid('PRIZE_SLOTS_LENGTH_MISMATCH', 'prizeSlots.length must equal count.', {
      field: 'prizeSlots',
      expected: count,
      actual: body.prizeSlots.length,
    });
  }

  const seenSlotIds = new Set();
  const prizeSlots = body.prizeSlots.map((slot, index) => {
    if (!isPlainObject(slot)) {
      throw invalid('INVALID_FIELD', `prizeSlots[${index}] must be an object.`, { field: `prizeSlots[${index}]` });
    }
    const keys = Object.keys(slot);
    if (keys.length !== 2 || !keys.includes('slotId') || !keys.includes('name')) {
      throw invalid('INVALID_FIELD', `prizeSlots[${index}] must contain exactly slotId and name.`, {
        field: `prizeSlots[${index}]`,
      });
    }
    if (typeof slot.slotId !== 'string' || !SLOT_ID_RE.test(slot.slotId)) {
      throw invalid('INVALID_FIELD', `prizeSlots[${index}].slotId must be 1-64 chars of letters/digits/._:-.`, {
        field: `prizeSlots[${index}].slotId`,
      });
    }
    if (seenSlotIds.has(slot.slotId)) {
      throw invalid('DUPLICATE_SLOT_ID', `Duplicate prize slotId: ${slot.slotId}`, { field: 'prizeSlots.slotId' });
    }
    seenSlotIds.add(slot.slotId);
    if (typeof slot.name !== 'string') {
      throw invalid('INVALID_FIELD', `prizeSlots[${index}].name must be a string.`, {
        field: `prizeSlots[${index}].name`,
      });
    }
    if (hasControlChars(slot.name) || codePointLength(slot.name) < 1 || codePointLength(slot.name) > 100 || slot.name.trim().length === 0) {
      throw invalid('INVALID_FIELD', `prizeSlots[${index}].name must be 1-100 visible characters.`, {
        field: `prizeSlots[${index}].name`,
      });
    }
    return { slotId: slot.slotId, name: slot.name };
  });

  const prizeDigest = readDigest(body, 'prizeDigest');
  const rosterDigest = readDigest(body, 'rosterDigest');

  const expectedPrizeDigest = await sha256Hex(canonicalPrizeSlotsJson(prizeSlots));
  if (prizeDigest !== expectedPrizeDigest) {
    throw invalid('PRIZE_DIGEST_MISMATCH', 'prizeDigest does not match sha256(JSON.stringify(prizeSlots)).', {
      expected: expectedPrizeDigest,
    });
  }

  if (body.rulesVersion !== undefined && body.rulesVersion !== RULES_VERSION) {
    throw invalid('UNSUPPORTED_RULES_VERSION', `rulesVersion must be ${RULES_VERSION}.`, { field: 'rulesVersion' });
  }

  const canonical = {
    clientId: body.clientId,
    title,
    total,
    count,
    targetBlock,
    prizeSlots,
    prizeDigest,
    rosterDigest,
    rulesVersion: RULES_VERSION,
  };

  return {
    ...canonical,
    payloadHash: await sha256Hex(JSON.stringify(canonical)),
  };
}
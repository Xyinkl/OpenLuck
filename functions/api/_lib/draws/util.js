/**
 * Small, dependency-free helpers shared by the draw-order API.
 * These run in Cloudflare Workers/Pages Functions (Web Crypto only).
 */

const ENCODER = new TextEncoder();

export function toHex(bytes) {
  const view = new Uint8Array(bytes);
  let out = '';
  for (let i = 0; i < view.length; i++) out += view[i].toString(16).padStart(2, '0');
  return out;
}

export async function sha256Hex(input) {
  const bytes = typeof input === 'string' ? ENCODER.encode(input) : input;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return toHex(digest);
}

/** Number of Unicode code points (not UTF-16 units). */
export function codePointLength(value) {
  return [...value].length;
}

/** Reject C0/C1 control characters so stored text cannot break logs or markup. */
export function hasControlChars(value) {
  // eslint-disable-next-line no-control-regex
  return /[\u0000-\u001f\u007f-\u009f]/.test(value);
}

export function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Parse an Ethereum JSON-RPC quantity ("0x...") into a safe integer, or null. */
export function parseQuantity(value) {
  if (typeof value !== 'string' || !/^0x[0-9a-fA-F]+$/.test(value)) return null;
  const parsed = Number.parseInt(value.slice(2), 16);
  return Number.isSafeInteger(parsed) ? parsed : null;
}

export function toQuantity(value) {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError('Invalid quantity');
  return '0x' + value.toString(16);
}
/**
 * Web Crypto helpers — replaces Node.js `crypto` module usage.
 *
 * Provides HMAC-SHA256, timing-safe comparison, and hex encoding
 * using the Web Crypto API available in Cloudflare Workers.
 */

const encoder = new TextEncoder();

/**
 * Create HMAC-SHA256 digest and return as hex string.
 * Replaces: crypto.createHmac('sha256', key).update(data).digest('hex')
 *
 * @param {string} key - HMAC secret key
 * @param {string} data - Data to sign
 * @returns {Promise<string>} Hex-encoded HMAC digest
 */
export async function hmacSha256Hex(key, data) {
  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    encoder.encode(key),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', cryptoKey, encoder.encode(data));
  return arrayBufferToHex(signature);
}

/**
 * Create HMAC-SHA256 digest and return as base64 string.
 * Replaces: crypto.createHmac('sha256', key).update(data).digest('base64')
 *
 * @param {string|ArrayBuffer|Uint8Array} key - HMAC secret key
 * @param {string|ArrayBuffer|Uint8Array} data - Data to sign
 * @returns {Promise<string>} Base64-encoded HMAC digest
 */
export async function hmacSha256Base64(key, data) {
  const keyData = typeof key === 'string' ? encoder.encode(key) : key;
  const msgData = typeof data === 'string' ? encoder.encode(data) : data;

  const cryptoKey = await crypto.subtle.importKey(
    'raw',
    keyData,
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const signature = await crypto.subtle.sign('HMAC', cryptoKey, msgData);
  return arrayBufferToBase64(signature);
}

/**
 * Timing-safe comparison of two hex strings.
 * Replaces: crypto.timingSafeEqual(Buffer.from(a, 'hex'), Buffer.from(b, 'hex'))
 *
 * @param {string} a - First hex string
 * @param {string} b - Second hex string
 * @returns {boolean} True if equal
 */
export function timingSafeEqual(a, b) {
  if (a.length !== b.length) return false;

  const aBytes = hexToUint8Array(a);
  const bBytes = hexToUint8Array(b);

  if (aBytes.length !== bBytes.length) return false;

  let result = 0;
  for (let i = 0; i < aBytes.length; i++) {
    result |= aBytes[i] ^ bBytes[i];
  }
  return result === 0;
}

/**
 * Convert ArrayBuffer to hex string.
 */
export function arrayBufferToHex(buffer) {
  return [...new Uint8Array(buffer)]
    .map(b => b.toString(16).padStart(2, '0'))
    .join('');
}

/**
 * Convert ArrayBuffer to base64 string.
 */
export function arrayBufferToBase64(buffer) {
  const bytes = new Uint8Array(buffer);
  let binary = '';
  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }
  return btoa(binary);
}

/**
 * Convert hex string to Uint8Array.
 */
export function hexToUint8Array(hex) {
  const bytes = new Uint8Array(hex.length / 2);
  for (let i = 0; i < hex.length; i += 2) {
    bytes[i / 2] = parseInt(hex.substring(i, i + 2), 16);
  }
  return bytes;
}

/**
 * SHA-1 hash (hex) — used for Cloudinary signature.
 */
export async function sha1Hex(data) {
  const digest = await crypto.subtle.digest('SHA-1', encoder.encode(data));
  return arrayBufferToHex(digest);
}

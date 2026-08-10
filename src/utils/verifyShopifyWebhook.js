/**
 * Shopify webhook HMAC verification — Web Crypto version.
 *
 * Replaces Node.js crypto.createHmac with Web Crypto API.
 */

import { hmacSha256Base64 } from './crypto.js';

/**
 * Verify Shopify webhook signature.
 * Must be used AFTER the raw body is available (e.g., via arrayBuffer()).
 *
 * @param {ArrayBuffer|Uint8Array} rawBody - Raw request body bytes
 * @param {string} hmacHeader - X-Shopify-Hmac-Sha256 header value
 * @param {string} secret - SHOPIFY_API_SECRET
 * @returns {Promise<boolean>} True if signature is valid
 */
export async function verifyShopifyWebhookSignature(rawBody, hmacHeader, secret) {
  if (!secret || !hmacHeader || !rawBody) {
    return false;
  }

  const digest = await hmacSha256Base64(secret, rawBody);
  return digest === hmacHeader;
}

/**
 * Hono middleware for Shopify webhook verification.
 *
 * @param {object} c - Hono context
 * @param {Function} next - Next middleware
 */
export async function verifyShopifyWebhook(c, next) {
  console.log('[Webhook Hit]', {
    topic: c.req.header('x-shopify-topic'),
    shop: c.req.header('x-shopify-shop-domain'),
  });

  const secret = c.env.SHOPIFY_API_SECRET;
  if (!secret) {
    console.error('[Webhook] Missing SHOPIFY_API_SECRET');
    return c.text('Webhook secret not configured', 500);
  }

  const hmacHeader = (c.req.header('x-shopify-hmac-sha256') || '').trim();
  if (!hmacHeader) {
    console.error('[Webhook] Missing webhook signature');
    return c.text('Missing webhook signature', 401);
  }

  // Get the raw body as ArrayBuffer
  const rawBody = await c.req.arrayBuffer();
  if (!rawBody || rawBody.byteLength === 0) {
    console.error('[Webhook] Raw body missing for verification');
    return c.text('Webhook body unavailable', 400);
  }

  const isValid = await verifyShopifyWebhookSignature(
    new Uint8Array(rawBody),
    hmacHeader,
    secret
  );

  console.log('[Webhook] HMAC verification result:', { isValid });

  if (!isValid) {
    console.error('[Webhook] Invalid webhook signature');
    return c.text('Invalid signature', 401);
  }

  // Store parsed body for downstream handlers
  try {
    const text = new TextDecoder().decode(rawBody);
    c.set('webhookBody', JSON.parse(text));
    c.set('webhookRawBody', rawBody);
  } catch {
    c.set('webhookBody', null);
    c.set('webhookRawBody', rawBody);
  }

  await next();
}

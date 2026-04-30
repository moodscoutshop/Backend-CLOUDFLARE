const crypto = require('crypto');

function verifyShopifyWebhook(req, res, next) {
  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) {
    console.error('[Webhook] Missing SHOPIFY_API_SECRET');
    return res.status(500).send('Webhook secret not configured');
  }

  const hmacHeader = String(req.headers['x-shopify-hmac-sha256'] || '').trim();
  if (!hmacHeader) {
    return res.status(401).send('Missing webhook signature');
  }

  if (!req.body || !Buffer.isBuffer(req.body)) {
    console.warn('[Webhook] Raw body missing for verification');
    return res.status(400).send('Webhook body unavailable');
  }

  const digest = crypto
    .createHmac('sha256', secret)
    .update(req.body)
    .digest('base64');

  const digestBuffer = Buffer.from(digest, 'utf8');
  const hmacBuffer = Buffer.from(hmacHeader, 'utf8');
  const isValid =
    digestBuffer.length === hmacBuffer.length &&
    crypto.timingSafeEqual(digestBuffer, hmacBuffer);

  if (!isValid) {
    return res.status(401).send('Invalid webhook signature');
  }

  return next();
}

module.exports = verifyShopifyWebhook;

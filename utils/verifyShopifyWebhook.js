const crypto = require('crypto');

function verifyShopifyWebhook(req, res, next) {
  console.log("[Webhook Hit]", {
    topic: req.headers["x-shopify-topic"],
    shop: req.headers["x-shopify-shop-domain"]
  });

  const secret = process.env.SHOPIFY_API_SECRET;
  if (!secret) {
    console.error('[Webhook] Missing SHOPIFY_API_SECRET');
    return res.status(500).send('Webhook secret not configured');
  }

  const hmacHeader = String(req.headers['x-shopify-hmac-sha256'] || '').trim();
  if (!hmacHeader) {
    console.error('[Webhook] Missing webhook signature');
    return res.status(401).send('Missing webhook signature');
  }

  if (!req.body || !Buffer.isBuffer(req.body)) {
    console.error('[Webhook] Raw body missing for verification');
    return res.status(400).send('Webhook body unavailable');
  }

  const digest = crypto
    .createHmac('sha256', secret)
    .update(req.body)
    .digest('base64');

  const isValid = digest === hmacHeader;
  console.log('[Webhook] HMAC verification result:', { isValid });

  if (!isValid) {
    console.error('[Webhook] Invalid webhook signature');
    return res.status(401).send('Invalid signature');
  }

  return next();
}

module.exports = verifyShopifyWebhook;

const express = require('express');
const verifyShopifyWebhook = require('../../utils/verifyShopifyWebhook');

function parseWebhookPayload(req) {
  if (req.shopifyWebhookPayload !== undefined) {
    return req.shopifyWebhookPayload;
  }

  if (!req.body) {
    req.shopifyWebhookPayload = null;
    return req.shopifyWebhookPayload;
  }

  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
  try {
    req.shopifyWebhookPayload = JSON.parse(raw);
  } catch (error) {
    console.warn('[ComplianceWebhook] Failed to parse payload:', error.message);
    req.shopifyWebhookPayload = null;
  }

  return req.shopifyWebhookPayload;
}

function resolveShopDomain(payload) {
  return String(
    payload?.shop_domain || payload?.shopDomain || payload?.shop || ''
  ).trim();
}

function createComplianceWebhookRoutes({ subscriptionService }) {
  const router = express.Router();

  router.use(verifyShopifyWebhook);

  router.post('/customers/data_request', (req, res) => {
    res.status(200).send('OK');

    setImmediate(() => {
      try {
        const payload = parseWebhookPayload(req);
        const shopDomain = resolveShopDomain(payload || {});

        console.log('[ComplianceWebhook] data_request received', {
          shop: shopDomain || null,
        });
      } catch (error) {
        console.error('[ComplianceWebhook] data_request failed:', error.message);
      }
    });
  });

  router.post('/customers/redact', (req, res) => {
    res.status(200).send('OK');

    setImmediate(() => {
      try {
        const payload = parseWebhookPayload(req);
        const shopDomain = resolveShopDomain(payload || {});

        console.log('[ComplianceWebhook] customer redact received', {
          shop: shopDomain || null,
        });
      } catch (error) {
        console.error('[ComplianceWebhook] customer redact failed:', error.message);
      }
    });
  });

  router.post('/shop/redact', async (req, res) => {
    res.status(200).send('OK');

    setImmediate(async () => {
      try {
        const payload = parseWebhookPayload(req);
        const shopDomain = resolveShopDomain(payload || {});

        console.log('[ComplianceWebhook] shop redact received', {
          shop: shopDomain || null,
        });

        if (!shopDomain) {
          console.warn('[ComplianceWebhook] Missing shop_domain for shop redact');
          return;
        }

        const cleanup = await subscriptionService.cleanupShopData(shopDomain);
        console.log('[ComplianceWebhook] shop redact completed for', shopDomain, ':', cleanup);
      } catch (error) {
        console.error('[ComplianceWebhook] shop redact failed:', error.message);
      }
    });
  });

  return router;
}

module.exports = createComplianceWebhookRoutes;

import { Hono } from 'hono';
import verifyShopifyWebhook from '../../utils/verifyShopifyWebhook.js';

function parseWebhookPayload(req) {
  if (req.shopifyWebhookPayload !== undefined) {
    return req.shopifyWebhookPayload;
  }

  if (!(await c.req.json().catch(()=>({})))) {
    req.shopifyWebhookPayload = null;
    return req.shopifyWebhookPayload;
  }

  const raw = Buffer.isBuffer((await c.req.json().catch(()=>({})))) ? (await c.req.json().catch(()=>({}))).toString('utf8') : String((await c.req.json().catch(()=>({}))));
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
  const router = new Hono();

  router.use(verifyShopifyWebhook);

  router.post('/customers/data_request', async (c) => {
    c.text('OK', 200);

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

  router.post('/customers/redact', async (c) => {
    c.text('OK', 200);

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

  router.post('/shop/redact', async (c) => {
    c.text('OK', 200);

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

  export default router;



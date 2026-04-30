const express = require('express');
const {
  syncAllProducts,
  upsertProduct,
  deleteProduct,
} = require('../../services/shopifyProductSync');

function parseRawBody(req) {
  if (!req.body) return null;
  const raw = Buffer.isBuffer(req.body) ? req.body.toString('utf8') : String(req.body);
  try {
    return JSON.parse(raw);
  } catch (error) {
    console.warn('[ProductWebhook] Failed to parse raw body:', error.message);
    return null;
  }
}

function createProductWebhookRoutes(resolveAuthenticatedShop) {
  const router = express.Router();

  router.post('/sync', async (req, res) => {
    res.status(200).send('OK');

    setImmediate(async () => {
      try {
        const body = parseRawBody(req);
        const auth = resolveAuthenticatedShop(req);
        if (!auth.ok) {
          console.warn('[Product Sync] Authentication failed for sync request');
          return;
        }
        const shop = auth.shopId;

        const accessToken = String(body?.accessToken || '').trim();
        if (!accessToken) {
          console.warn('[Product Sync] Missing accessToken');
          return;
        }

        await syncAllProducts({ accessToken }, shop);
        console.log('[Product Sync] Sync completed for shop:', shop);
      } catch (error) {
        console.error('[Product Sync] Sync endpoint failed:', error.message);
      }
    });
  });

  router.post('/create', async (req, res) => {
    res.status(200).send('OK');

    setImmediate(async () => {
      try {
        const body = parseRawBody(req);
        const auth = resolveAuthenticatedShop(req);
        if (!auth.ok) {
          console.warn('[Webhook] Authentication failed for product create');
          return;
        }
        const shop = auth.shopId;

        const product = body?.payload || body || {};
        await upsertProduct(shop, product);
        console.log('[Webhook] Product create processed for shop:', shop);
      } catch (error) {
        console.error('[Webhook] Product create failed:', error.message);
      }
    });
  });

  router.post('/update', async (req, res) => {
    res.status(200).send('OK');

    setImmediate(async () => {
      try {
        const body = parseRawBody(req);
        const auth = resolveAuthenticatedShop(req);
        if (!auth.ok) {
          console.warn('[Webhook] Authentication failed for product update');
          return;
        }
        const shop = auth.shopId;

        const product = body?.payload || body || {};
        await upsertProduct(shop, product);

        const productId = String(product?.id || '').trim();
        console.log('[Webhook] Product updated:', productId || 'unknown', 'for shop:', shop);
      } catch (error) {
        console.error('[Webhook] Product update failed:', error.message);
      }
    });
  });

  router.post('/delete', async (req, res) => {
    res.status(200).send('OK');

    setImmediate(async () => {
      try {
        const body = parseRawBody(req);
        const auth = resolveAuthenticatedShop(req);
        if (!auth.ok) {
          console.warn('[Webhook] Authentication failed for product delete');
          return;
        }
        const shop = auth.shopId;

        const payload = body?.payload || body || {};
        const productId = String(payload?.id || '').trim();

        if (!productId) {
          console.warn('[Webhook] Missing product.id for delete');
          return;
        }

        await deleteProduct(shop, productId);
        console.log('[Webhook] Product delete processed:', productId, 'for shop:', shop);
      } catch (error) {
        console.error('[Webhook] Product delete failed:', error.message);
      }
    });
  });

  return router;
}

module.exports = createProductWebhookRoutes;

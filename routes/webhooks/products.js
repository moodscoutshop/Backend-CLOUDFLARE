const express = require('express');
const {
  syncAllProducts,
  upsertProduct,
  deleteProduct,
} = require('../../services/shopifyProductSync');

function createProductWebhookRoutes(resolveAuthenticatedShop) {
  const router = express.Router();

  function resolveShopOrRespond(req, res) {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      res.status(auth.status || 401).json({ success: false, message: auth.error });
      return null;
    }

    return auth.shopId;
  }

  router.post('/sync', async (req, res) => {
    try {
      const shop = resolveShopOrRespond(req, res);
      if (!shop) {
        return;
      }

      const accessToken = String(req.body?.accessToken || '').trim();
      if (!accessToken) {
        return res.status(400).json({ success: false, message: 'accessToken is required' });
      }

      await syncAllProducts({ accessToken }, shop);
      return res.status(200).json({ success: true });
    } catch (error) {
      console.error('[Product Sync] Sync endpoint failed:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to sync products' });
    }
  });

  router.post('/create', async (req, res) => {
    try {
      const shop = resolveShopOrRespond(req, res);
      if (!shop) {
        return;
      }

      const product = req.body?.payload || req.body || {};
      await upsertProduct(shop, product);

      return res.status(200).json({ success: true });
    } catch (error) {
      console.error('[Webhook] Product create failed:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to process product create webhook' });
    }
  });

  router.post('/update', async (req, res) => {
    try {
      const shop = resolveShopOrRespond(req, res);
      if (!shop) {
        return;
      }

      const product = req.body?.payload || req.body || {};
      await upsertProduct(shop, product);

      const productId = String(product?.id || '').trim();
      console.log('[Webhook] Product updated:', productId || 'unknown');

      return res.status(200).json({ success: true });
    } catch (error) {
      console.error('[Webhook] Product update failed:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to process product update webhook' });
    }
  });

  router.post('/delete', async (req, res) => {
    try {
      const shop = resolveShopOrRespond(req, res);
      if (!shop) {
        return;
      }

      const payload = req.body?.payload || req.body || {};
      const productId = String(payload?.id || '').trim();

      if (!productId) {
        return res.status(400).json({ success: false, message: 'payload.id is required' });
      }

      await deleteProduct(shop, productId);

      return res.status(200).json({ success: true });
    } catch (error) {
      console.error('[Webhook] Product delete failed:', error.message);
      return res.status(500).json({ success: false, message: 'Failed to process product delete webhook' });
    }
  });

  return router;
}

module.exports = createProductWebhookRoutes;

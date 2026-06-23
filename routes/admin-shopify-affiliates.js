const express = require('express');
const { verifyAdmin } = require('../middleware/verifyAdmin');
const shopifyAffiliateService = require('../services/shopify-affiliate-service');

function createAdminShopifyAffiliateRoutes(getClient) {
  const router = express.Router();
  router.use(verifyAdmin);

  router.get('/applications', async (req, res) => {
    const client = await getClient();
    try {
      const applications = await shopifyAffiliateService.listApplications(client, {
        status: req.query.status || undefined,
      });
      res.json({ applications });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] applications error:', error.message);
      res.status(500).json({ error: 'Failed to list applications.' });
    } finally {
      await client.end();
    }
  });

  router.put('/applications/:id', async (req, res) => {
    const client = await getClient();
    try {
      const application = await shopifyAffiliateService.reviewApplication(client, {
        applicationId: Number(req.params.id),
        status: req.body?.status,
        adminNotes: req.body?.adminNotes,
        adminUsername: req.admin?.username || 'admin',
      });
      res.json({ success: true, application });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] review error:', error.message);
      res.status(400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  router.get('/developers', async (req, res) => {
    const client = await getClient();
    try {
      const developers = await shopifyAffiliateService.listDevelopers(client);
      res.json({ developers });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] developers error:', error.message);
      res.status(500).json({ error: 'Failed to list developers.' });
    } finally {
      await client.end();
    }
  });

  router.put('/developers/:userId/commission', async (req, res) => {
    const client = await getClient();
    try {
      const developer = await shopifyAffiliateService.updateDeveloperCommission(client, {
        userId: Number(req.params.userId),
        commissionRate: req.body?.commissionRate,
      });
      res.json({ success: true, developer });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] commission error:', error.message);
      res.status(400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  router.get('/attributions', async (req, res) => {
    const client = await getClient();
    try {
      const attributions = await shopifyAffiliateService.listAttributions(client);
      res.json({ attributions });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] attributions error:', error.message);
      res.status(500).json({ error: 'Failed to list attributions.' });
    } finally {
      await client.end();
    }
  });

  router.put('/attributions/:shopDomain', async (req, res) => {
    const client = await getClient();
    try {
      const result = await shopifyAffiliateService.saveAttribution(client, {
        shopDomain: req.params.shopDomain,
        referralCode: req.body?.referralCode || '',
        plan: req.body?.plan || 'pro',
      });
      res.json({ success: true, ...result });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] attribution update error:', error.message);
      res.status(error.status || 400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  router.get('/ledger', async (req, res) => {
    const client = await getClient();
    try {
      const ledger = await shopifyAffiliateService.listLedger(client);
      res.json({ ledger });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] ledger error:', error.message);
      res.status(500).json({ error: 'Failed to list ledger.' });
    } finally {
      await client.end();
    }
  });

  router.post('/ledger/manual', async (req, res) => {
    const client = await getClient();
    try {
      const entry = await shopifyAffiliateService.addManualLedgerEntry(client, {
        shopDomain: req.body?.shopDomain,
        developerUserId: req.body?.developerUserId,
        referralCode: req.body?.referralCode,
        baseAmount: req.body?.baseAmount,
        commissionRate: req.body?.commissionRate,
        commissionAmount: req.body?.commissionAmount,
        notes: req.body?.notes,
      });
      res.json({ success: true, entry });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] manual ledger error:', error.message);
      res.status(400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  return router;
}

module.exports = createAdminShopifyAffiliateRoutes;

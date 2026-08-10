const express = require('express');
const { requireFirebaseUser } = require('../middleware/verifyFirebaseUser');
const shopifyAffiliateService = require('../services/shopify-affiliate-service');

function createShopifyAffiliateRoutes(getClient) {
  const router = express.Router();

  router.post('/apply', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, req.user.uid);
      if (!user) return res.status(404).json({ error: 'User not found. Please sign in again.' });

      const { fullName, email, companyName, websiteUrl, appOrAudience, reason } = req.body || {};
      if (!fullName || !email || !reason) {
        return res.status(400).json({ error: 'Full name, email, and reason are required.' });
      }

      const application = await shopifyAffiliateService.submitApplication(client, {
        userId: user.id,
        fullName,
        email,
        companyName,
        websiteUrl,
        appOrAudience,
        reason,
      });
      res.json({ success: true, application });
    } catch (error) {
      console.error('[Shopify Affiliates] apply error:', error.message);
      res.status(400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  router.get('/applications', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, req.user.uid);
      if (!user) return res.status(404).json({ error: 'User not found.' });
      const applications = await shopifyAffiliateService.getUserApplications(client, user.id);
      res.json({ applications });
    } catch (error) {
      console.error('[Shopify Affiliates] applications error:', error.message);
      res.status(500).json({ error: 'Failed to load applications.' });
    } finally {
      await client.end();
    }
  });

  router.get('/dashboard', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, req.user.uid);
      if (!user) return res.status(404).json({ error: 'User not found.' });
      const dashboard = await shopifyAffiliateService.getDeveloperDashboard(client, user.id);
      res.json({ dashboard });
    } catch (error) {
      console.error('[Shopify Affiliates] dashboard error:', error.message);
      res.status(500).json({ error: 'Failed to load Shopify developer dashboard.' });
    } finally {
      await client.end();
    }
  });

  router.get('/withdrawals', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, req.user.uid);
      if (!user) return res.status(404).json({ error: 'User not found.' });
      const withdrawals = await shopifyAffiliateService.listDeveloperWithdrawals(client, { userId: user.id });
      res.json({ withdrawals });
    } catch (error) {
      console.error('[Shopify Affiliates] list withdrawals error:', error.message);
      res.status(500).json({ error: 'Failed to load Shopify developer withdrawals.' });
    } finally {
      await client.end();
    }
  });

  router.post('/withdrawals', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, req.user.uid);
      if (!user) return res.status(404).json({ error: 'User not found.' });
      const amount = Number.parseFloat(req.body?.amount);
      const withdrawal = await shopifyAffiliateService.requestDeveloperWithdrawal(client, { userId: user.id, amount });
      res.json({ success: true, withdrawal });
    } catch (error) {
      console.error('[Shopify Affiliates] withdrawal error:', error.message);
      res.status(400).json({ error: error.message, code: error.code });
    } finally {
      await client.end();
    }
  });

  router.get('/code', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, req.user.uid);
      if (!user) return res.status(404).json({ error: 'User not found.' });
      const code = await shopifyAffiliateService.getDeveloperCode(client, user.id);
      res.json({ code });
    } catch (error) {
      console.error('[Shopify Affiliates] get code error:', error.message);
      res.status(500).json({ error: 'Failed to load referral code.' });
    } finally {
      await client.end();
    }
  });

  router.put('/code', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, req.user.uid);
      if (!user) return res.status(404).json({ error: 'User not found.' });
      const code = await shopifyAffiliateService.setDeveloperCode(client, {
        userId: user.id,
        referralCode: req.body?.referralCode,
      });
      res.json({ success: true, code });
    } catch (error) {
      console.error('[Shopify Affiliates] set code error:', error.message);
      res.status(400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  return router;
}

module.exports = createShopifyAffiliateRoutes;

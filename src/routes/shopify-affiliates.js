import { Hono } from 'hono';
import { requireFirebaseUser  } from '../middleware/verifyFirebaseUser.js';
import shopifyAffiliateService from '../services/shopify-affiliate-service.js';

function createShopifyAffiliateRoutes(getClient) {
  const router = new Hono();

  router.post('/apply', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, c.get('user').uid);
      if (!user) return c.json({ error: 'User not found. Please sign in again.' }, 404);

      const { fullName, email, companyName, websiteUrl, appOrAudience, reason } = (await c.req.json().catch(()=>({}))) || {};
      if (!fullName || !email || !reason) {
        return c.json({ error: 'Full name, email, and reason are required.' }, 400);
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
      c.json({ success: true, application });
    } catch (error) {
      console.error('[Shopify Affiliates] apply error:', error.message);
      c.json({ error: error.message }, 400);
    } finally {
      
    }
  });

  router.get('/applications', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, c.get('user').uid);
      if (!user) return c.json({ error: 'User not found.' }, 404);
      const applications = await shopifyAffiliateService.getUserApplications(client, user.id);
      c.json({ applications });
    } catch (error) {
      console.error('[Shopify Affiliates] applications error:', error.message);
      c.json({ error: 'Failed to load applications.' }, 500);
    } finally {
      
    }
  });

  router.get('/dashboard', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, c.get('user').uid);
      if (!user) return c.json({ error: 'User not found.' }, 404);
      const dashboard = await shopifyAffiliateService.getDeveloperDashboard(client, user.id);
      c.json({ dashboard });
    } catch (error) {
      console.error('[Shopify Affiliates] dashboard error:', error.message);
      c.json({ error: 'Failed to load Shopify developer dashboard.' }, 500);
    } finally {
      
    }
  });

  router.get('/withdrawals', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, c.get('user').uid);
      if (!user) return c.json({ error: 'User not found.' }, 404);
      const withdrawals = await shopifyAffiliateService.listDeveloperWithdrawals(client, { userId: user.id });
      c.json({ withdrawals });
    } catch (error) {
      console.error('[Shopify Affiliates] list withdrawals error:', error.message);
      c.json({ error: 'Failed to load Shopify developer withdrawals.' }, 500);
    } finally {
      
    }
  });

  router.post('/withdrawals', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, c.get('user').uid);
      if (!user) return c.json({ error: 'User not found.' }, 404);
      const amount = Number.parseFloat((await c.req.json().catch(()=>({})))?.amount);
      const withdrawal = await shopifyAffiliateService.requestDeveloperWithdrawal(client, { userId: user.id, amount });
      c.json({ success: true, withdrawal });
    } catch (error) {
      console.error('[Shopify Affiliates] withdrawal error:', error.message);
      c.json({ error: error.message, code: error.code }, 400);
    } finally {
      
    }
  });

  router.get('/code', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, c.get('user').uid);
      if (!user) return c.json({ error: 'User not found.' }, 404);
      const code = await shopifyAffiliateService.getDeveloperCode(client, user.id);
      c.json({ code });
    } catch (error) {
      console.error('[Shopify Affiliates] get code error:', error.message);
      c.json({ error: 'Failed to load referral code.' }, 500);
    } finally {
      
    }
  });

  router.put('/code', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const user = await shopifyAffiliateService.getUserByFirebaseUid(client, c.get('user').uid);
      if (!user) return c.json({ error: 'User not found.' }, 404);
      const code = await shopifyAffiliateService.setDeveloperCode(client, {
        userId: user.id,
        referralCode: (await c.req.json().catch(()=>({})))?.referralCode,
      });
      c.json({ success: true, code });
    } catch (error) {
      console.error('[Shopify Affiliates] set code error:', error.message);
      c.json({ error: error.message }, 400);
    } finally {
      
    }
  });

  export default router;



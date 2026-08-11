import { Hono } from 'hono';
import { verifyAdmin  } from '../middleware/verifyAdmin.js';
import * as shopifyAffiliateService from '../services/shopify-affiliate-service.js';


  const router = new Hono();
  router.use(verifyAdmin);

  router.get('/applications', async (c) => {
    const client = c.env.DB;
    try {
      const applications = await shopifyAffiliateService.listApplications(client, {
        status: c.req.query('status') || undefined,
      });
      return c.json({ applications });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] applications error:', error.message);
      return c.json({ error: 'Failed to list applications.' }, 500);
    } finally {
      
    }
  });

  router.put('/applications/:id', async (c) => {
    const client = c.env.DB;
    try {
      const application = await shopifyAffiliateService.reviewApplication(client, {
        applicationId: Number(c.req.param('id')),
        status: (await c.req.json().catch(()=>({})))?.status,
        adminNotes: (await c.req.json().catch(()=>({})))?.adminNotes,
        adminUsername: c.get('admin')?.username || 'admin',
      });
      return c.json({ success: true, application });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] review error:', error.message);
      return c.json({ error: error.message }, 400);
    } finally {
      
    }
  });

  router.get('/developers', async (c) => {
    const client = c.env.DB;
    try {
      const developers = await shopifyAffiliateService.listDevelopers(client);
      return c.json({ developers });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] developers error:', error.message);
      return c.json({ error: 'Failed to list developers.' }, 500);
    } finally {
      
    }
  });

  router.put('/developers/:userId/commission', async (c) => {
    const client = c.env.DB;
    try {
      const developer = await shopifyAffiliateService.updateDeveloperCommission(client, {
        userId: Number(c.req.param('userId')),
        commissionRate: (await c.req.json().catch(()=>({})))?.commissionRate,
      });
      return c.json({ success: true, developer });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] commission error:', error.message);
      return c.json({ error: error.message }, 400);
    } finally {
      
    }
  });

  router.get('/attributions', async (c) => {
    const client = c.env.DB;
    try {
      const attributions = await shopifyAffiliateService.listAttributions(client);
      return c.json({ attributions });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] attributions error:', error.message);
      return c.json({ error: 'Failed to list attributions.' }, 500);
    } finally {
      
    }
  });

  router.put('/attributions/:shopDomain', async (c) => {
    const client = c.env.DB;
    try {
      const result = await shopifyAffiliateService.saveAttribution(client, {
        shopDomain: c.req.param('shopDomain'),
        referralCode: (await c.req.json().catch(()=>({})))?.referralCode || '',
        plan: (await c.req.json().catch(()=>({})))?.plan || 'pro',
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] attribution update error:', error.message);
      res.status(error.status || 400).json({ error: error.message });
    } finally {
      
    }
  });

  router.get('/ledger', async (c) => {
    const client = c.env.DB;
    try {
      const ledger = await shopifyAffiliateService.listLedger(client);
      return c.json({ ledger });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] ledger error:', error.message);
      return c.json({ error: 'Failed to list ledger.' }, 500);
    } finally {
      
    }
  });

  router.post('/ledger/manual', async (c) => {
    const client = c.env.DB;
    try {
      const entry = await shopifyAffiliateService.addManualLedgerEntry(client, {
        shopDomain: (await c.req.json().catch(()=>({})))?.shopDomain,
        developerUserId: (await c.req.json().catch(()=>({})))?.developerUserId,
        referralCode: (await c.req.json().catch(()=>({})))?.referralCode,
        baseAmount: (await c.req.json().catch(()=>({})))?.baseAmount,
        commissionRate: (await c.req.json().catch(()=>({})))?.commissionRate,
        commissionAmount: (await c.req.json().catch(()=>({})))?.commissionAmount,
        notes: (await c.req.json().catch(()=>({})))?.notes,
      });
      return c.json({ success: true, entry });
    } catch (error) {
      console.error('[Admin Shopify Affiliates] manual ledger error:', error.message);
      return c.json({ error: error.message }, 400);
    } finally {
      
    }
  });

  export default router;



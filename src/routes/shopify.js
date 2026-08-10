import { Hono } from 'hono';
import { getRequestContext } from '../middleware/requestContext.js';
import * as subscriptionService from '../services/subscription-service.js';
import * as shopifyAffiliateService from '../services/shopify-affiliate-service.js';

const shopify = new Hono();

// Dummy values matching server.js constants
const PLANS = { FREE: { usageLimit: 50 } };

function resolveAuthenticatedShop(c) {
  const context = getRequestContext(c);
  if (!context.shopId) {
    return { ok: false, status: 401, error: 'Unauthorized shop request' };
  }
  return { ok: true, shopId: context.shopId };
}

function isUsageLimitDisabled() {
  return process.env.DISABLE_USAGE_LIMITS === 'true';
}

function buildLimitReachedPayload() {
  return { success: false, message: 'Usage limit reached' };
}

shopify.get('/usage', async (c) => {
  try {
    const auth = resolveAuthenticatedShop(c);
    if (!auth.ok) {
      return c.json({ success: false, message: auth.error }, auth.status || 401);
    }
    const shopDomain = auth.shopId;

    const usage = await subscriptionService.ensureBillingStatus(shopDomain, c.env);
    if (!usage) {
      return c.json({ success: false, message: 'Shop not found' }, 404);
    }

    return c.json({
      success: true,
      usage,
      limits: {
        freeMonthlyLimit: PLANS.FREE.usageLimit,
      },
    });
  } catch (error) {
    console.error('❌ Shopify usage read error:', error.message);
    return c.json({ success: false, message: 'Failed to fetch shop usage' }, 500);
  }
});

shopify.get('/referral/current', async (c) => {
  const client = c.env.DB;
  try {
    const auth = resolveAuthenticatedShop(c);
    if (!auth.ok) {
      return c.json({ success: false, message: auth.error }, auth.status || 401);
    }

    const result = await shopifyAffiliateService.getCurrentAttribution(client, auth.shopId);
    return c.json({ success: true, ...result });
  } catch (error) {
    console.error('❌ Shopify referral current error:', error.message);
    return c.json({ success: false, message: 'Failed to load Shopify referral attribution' }, 500);
  }
});

shopify.post('/referral/validate', async (c) => {
  const client = c.env.DB;
  try {
    const auth = resolveAuthenticatedShop(c);
    if (!auth.ok) {
      return c.json({ success: false, message: auth.error }, auth.status || 401);
    }

    const body = await c.req.json().catch(() => ({}));
    const validation = await shopifyAffiliateService.validateReferralCode(client, body?.referralCode || '');
    if (!validation.valid) {
      return c.json({ success: false, ...validation }, 400);
    }
    return c.json({ success: true, ...validation });
  } catch (error) {
    console.error('❌ Shopify referral validate error:', error.message);
    return c.json({ success: false, message: 'Failed to validate Shopify referral code' }, 500);
  }
});

shopify.post('/referral/attribution', async (c) => {
  const client = c.env.DB;
  try {
    const auth = resolveAuthenticatedShop(c);
    if (!auth.ok) {
      return c.json({ success: false, message: auth.error }, auth.status || 401);
    }

    const body = await c.req.json().catch(() => ({}));
    const result = await shopifyAffiliateService.saveAttribution(client, {
      shopDomain: auth.shopId,
      referralCode: body?.referralCode || '',
      plan: body?.plan || 'free',
    });
    return c.json({ success: true, ...result });
  } catch (error) {
    console.error('❌ Shopify referral attribution error:', error.message);
    return c.json({
      success: false,
      message: error.status === 400 ? error.message : 'Failed to save Shopify referral attribution',
    }, error.status || 500);
  }
});

shopify.post('/billing-status', async (c) => {
  try {
    const auth = resolveAuthenticatedShop(c);
    if (!auth.ok) {
      return c.json({ success: false, message: auth.error }, auth.status || 401);
    }
    const shopDomain = auth.shopId;
    const body = await c.req.json().catch(() => ({}));
    const {
      plan,
      billingStatus,
      resetUsage,
      billingCycle,
      subscriptionId,
      chargeId,
      baseAmount,
      periodStart,
      periodEnd,
    } = body;

    const usage = await subscriptionService.setBillingState(shopDomain, {
      plan,
      billingStatus,
      resetUsage: !!resetUsage,
    }, c.env);

    let affiliateAttribution = null;
    let affiliateLedger = null;
    const client = c.env.DB;
    try {
      affiliateAttribution = await shopifyAffiliateService.markBillingState(client, {
        shopDomain,
        plan,
        billingStatus,
        billingCycle,
      });

      if (plan === 'pro' && billingStatus === 'active') {
        affiliateLedger = await shopifyAffiliateService.recordSubscriptionCommission(client, {
          shopDomain,
          billingCycle: billingCycle || 'monthly',
          subscriptionId,
          chargeId,
          baseAmount,
          source: 'callback',
          periodStart,
          periodEnd,
        });
      }
    } catch (affiliateError) {
      console.warn('[Shopify Affiliates] Billing sync skipped:', affiliateError.message);
    }

    return c.json({ success: true, usage, affiliateAttribution, affiliateLedger });
  } catch (error) {
    console.error('❌ Shopify billing status update error:', error.message);
    return c.json({ success: false, message: 'Failed to update billing status' }, 500);
  }
});

shopify.post('/schedule-downgrade', async (c) => {
  try {
    const auth = resolveAuthenticatedShop(c);
    if (!auth.ok) {
      return c.json({ success: false, message: auth.error }, auth.status || 401);
    }
    const shopDomain = auth.shopId;
    const body = await c.req.json().catch(() => ({}));
    const { effectiveDate, cancellationReason } = body;

    if (!effectiveDate) {
      return c.json({ success: false, message: 'effectiveDate is required' }, 400);
    }

    const usage = await subscriptionService.scheduleDowngrade(shopDomain, {
      effectiveDate,
      cancellationReason: cancellationReason || null,
    }, c.env);

    return c.json({ success: true, usage });
  } catch (error) {
    console.error('❌ Shopify schedule downgrade error:', error.message);
    return c.json({ success: false, message: 'Failed to schedule downgrade' }, 500);
  }
});

shopify.post('/usage/increment', async (c) => {
  try {
    const auth = resolveAuthenticatedShop(c);
    if (!auth.ok) {
      return c.json({ success: false, message: auth.error }, auth.status || 401);
    }
    const shopDomain = auth.shopId;

    const usage = await subscriptionService.ensureBillingStatus(shopDomain, c.env);
    if (!isUsageLimitDisabled() && subscriptionService.isLimitReached(usage)) {
      return c.json(buildLimitReachedPayload(), 429);
    }

    await subscriptionService.incrementUsage(shopDomain, c.env);
    const updatedUsage = await subscriptionService.getShopUsage(shopDomain, c.env);

    return c.json({ success: true, usage: updatedUsage });
  } catch (error) {
    console.error('❌ Shopify usage increment error:', error.message);
    return c.json({ success: false, message: 'Failed to increment usage' }, 500);
  }
});

shopify.post('/uninstall-cleanup', async (c) => {
  try {
    const auth = resolveAuthenticatedShop(c);
    if (!auth.ok) {
      return c.json({ success: false, message: auth.error }, auth.status || 401);
    }
    const shopDomain = auth.shopId;

    const cleanup = await subscriptionService.cleanupShopData(shopDomain, c.env);
    return c.json({ success: true, cleanup });
  } catch (error) {
    console.error('❌ Shopify uninstall cleanup error:', error.message);
    return c.json({ success: false, message: 'Failed to cleanup shop data' }, 500);
  }
});

export default shopify;

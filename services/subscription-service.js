const { PLANS } = require('../config/plans.config');

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

class SubscriptionService {
  constructor(getClient) {
    this.getClient = getClient;
    this.schemaReady = false;
  }

  async ensureSchema() {
    if (this.schemaReady) return;
    let client;
    try {
      client = await this.getClient();
      await client.query(`
        CREATE TABLE IF NOT EXISTS shopify_shops (
          shop_domain VARCHAR(255) PRIMARY KEY,
          plan VARCHAR(20) NOT NULL DEFAULT 'free',
          monthly_search_count INTEGER NOT NULL DEFAULT 0,
          billing_status VARCHAR(20) NOT NULL DEFAULT 'inactive',
          current_period_start TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
          created_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
          updated_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
          CONSTRAINT chk_shopify_plan CHECK (plan IN ('free', 'pro')),
          CONSTRAINT chk_shopify_billing_status CHECK (billing_status IN ('active', 'inactive'))
        )
      `);

      await client.query(`ALTER TABLE shopify_shops ADD COLUMN IF NOT EXISTS monthly_search_count INTEGER NOT NULL DEFAULT 0`);
      await client.query(`ALTER TABLE shopify_shops ADD COLUMN IF NOT EXISTS billing_status VARCHAR(20) NOT NULL DEFAULT 'inactive'`);
      await client.query(`ALTER TABLE shopify_shops ADD COLUMN IF NOT EXISTS current_period_start TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW()`);
      await client.query(`ALTER TABLE shopify_shops ADD COLUMN IF NOT EXISTS pending_downgrade BOOLEAN NOT NULL DEFAULT false`);
      await client.query(`ALTER TABLE shopify_shops ADD COLUMN IF NOT EXISTS downgrade_effective_date TIMESTAMP WITH TIME ZONE`);
      await client.query(`ALTER TABLE shopify_shops ADD COLUMN IF NOT EXISTS cancellation_reason TEXT`);

      const legacyUsageCountColumn = await client.query(
        `SELECT 1
         FROM information_schema.columns
         WHERE table_name = 'shopify_shops' AND column_name = 'usage_count'
         LIMIT 1`
      );

      if (legacyUsageCountColumn.rows.length > 0) {
        await client.query(`
          UPDATE shopify_shops
          SET monthly_search_count = COALESCE(usage_count, monthly_search_count, 0)
          WHERE monthly_search_count = 0 AND usage_count IS NOT NULL
        `);
      }

      await client.query(`
        UPDATE shopify_shops
        SET current_period_start = COALESCE(current_period_start, NOW())
        WHERE current_period_start IS NULL
      `);

      this.schemaReady = true;
    } finally {
      if (client) await client.end();
    }
  }

  normalizeUsageRow(row) {
    if (!row) return null;
    return {
      shopDomain: row.shop_domain,
      plan: row.plan || PLANS.FREE.name,
      monthlySearchCount: Number(row.monthly_search_count || 0),
      billingStatus: row.billing_status || 'inactive',
      currentPeriodStart: row.current_period_start,
      pendingDowngrade: Boolean(row.pending_downgrade),
      downgradeEffectiveDate: row.downgrade_effective_date || null,
      cancellationReason: row.cancellation_reason || null,
    };
  }

  isDowngradeGraceActive(usage) {
    if (!usage?.pendingDowngrade || !usage?.downgradeEffectiveDate) {
      return false;
    }
    return Date.now() < new Date(usage.downgradeEffectiveDate).getTime();
  }

  async getOrCreateShop(shopDomain) {
    if (!shopDomain) return null;
    await this.ensureSchema();
    let client;
    try {
      client = await this.getClient();
      const existing = await client.query(
        'SELECT shop_domain, plan, monthly_search_count, billing_status, current_period_start, pending_downgrade, downgrade_effective_date, cancellation_reason FROM shopify_shops WHERE shop_domain = $1',
        [shopDomain]
      );

      if (existing.rows.length > 0) {
        return this.normalizeUsageRow(existing.rows[0]);
      }

      const created = await client.query(
        `INSERT INTO shopify_shops (shop_domain, plan, monthly_search_count, billing_status, current_period_start)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (shop_domain) DO UPDATE SET shop_domain = EXCLUDED.shop_domain
         RETURNING shop_domain, plan, monthly_search_count, billing_status, current_period_start, pending_downgrade, downgrade_effective_date, cancellation_reason`,
        [shopDomain, PLANS.FREE.name, 0, 'inactive', new Date()]
      );

      return this.normalizeUsageRow(created.rows[0]);
    } finally {
      if (client) await client.end();
    }
  }

  async resetUsageIfNeeded(shopDomain) {
    if (!shopDomain) return;
    await this.ensureSchema();
    let client;
    try {
      client = await this.getClient();
      const rowResult = await client.query(
        'SELECT current_period_start FROM shopify_shops WHERE shop_domain = $1',
        [shopDomain]
      );
      if (rowResult.rows.length === 0) return;

      const periodStart = rowResult.rows[0].current_period_start;
      const shouldReset = !periodStart || (Date.now() - new Date(periodStart).getTime()) >= THIRTY_DAYS_MS;

      if (shouldReset) {
        await client.query(
          `UPDATE shopify_shops
           SET monthly_search_count = 0,
               current_period_start = $2,
               updated_at = NOW()
           WHERE shop_domain = $1`,
          [shopDomain, new Date()]
        );
      }
    } finally {
      if (client) await client.end();
    }
  }

  async getShopUsage(shopDomain) {
    if (!shopDomain) return null;
    await this.getOrCreateShop(shopDomain);
    await this.resetUsageIfNeeded(shopDomain);

    let client;
    try {
      client = await this.getClient();
      const result = await client.query(
        'SELECT shop_domain, plan, monthly_search_count, billing_status, current_period_start, pending_downgrade, downgrade_effective_date, cancellation_reason FROM shopify_shops WHERE shop_domain = $1',
        [shopDomain]
      );

      if (result.rows.length === 0) {
        return null;
      }

      return this.normalizeUsageRow(result.rows[0]);
    } finally {
      if (client) await client.end();
    }
  }

  async incrementUsage(shopDomain) {
    if (!shopDomain) return;
    await this.getOrCreateShop(shopDomain);
    await this.resetUsageIfNeeded(shopDomain);
    let client;
    try {
      client = await this.getClient();
      await client.query(
        `UPDATE shopify_shops
         SET monthly_search_count = monthly_search_count + 1, updated_at = NOW()
         WHERE shop_domain = $1`,
        [shopDomain]
      );
    } finally {
      if (client) await client.end();
    }
  }

  async setBillingState(shopDomain, {
    plan,
    billingStatus,
    resetUsage = false,
    clearPendingDowngrade = false,
    skipGraceProtection = false,
  }) {
    if (!shopDomain) return null;
    const current = await this.getOrCreateShop(shopDomain);

    const nextPlan = plan || PLANS.FREE.name;
    const nextBilling = billingStatus || (nextPlan === PLANS.PRO.name ? 'active' : 'inactive');
    const isProUpgrade = nextPlan === PLANS.PRO.name && nextBilling === 'active';

    if (
      !skipGraceProtection &&
      !clearPendingDowngrade &&
      !isProUpgrade &&
      nextPlan === PLANS.FREE.name &&
      this.isDowngradeGraceActive(current)
    ) {
      return current;
    }

    let client;
    try {
      client = await this.getClient();
      const result = await client.query(
        `UPDATE shopify_shops
         SET plan = $2,
             billing_status = $3,
             monthly_search_count = CASE WHEN $4 THEN 0 ELSE monthly_search_count END,
             current_period_start = CASE WHEN $4 THEN NOW() ELSE current_period_start END,
             pending_downgrade = CASE
               WHEN $5 OR $6 THEN false
               ELSE pending_downgrade
             END,
             downgrade_effective_date = CASE
               WHEN $5 OR $6 THEN NULL
               ELSE downgrade_effective_date
             END,
             cancellation_reason = CASE
               WHEN $5 OR $6 THEN NULL
               ELSE cancellation_reason
             END,
             updated_at = NOW()
         WHERE shop_domain = $1
         RETURNING shop_domain, plan, monthly_search_count, billing_status, current_period_start, pending_downgrade, downgrade_effective_date, cancellation_reason`,
        [shopDomain, nextPlan, nextBilling, !!resetUsage, !!clearPendingDowngrade, isProUpgrade]
      );

      return this.normalizeUsageRow(result.rows[0]);
    } finally {
      if (client) await client.end();
    }
  }

  async scheduleDowngrade(shopDomain, { effectiveDate, cancellationReason = null }) {
    if (!shopDomain) return null;
    if (!effectiveDate) {
      throw new Error('effectiveDate is required to schedule a downgrade');
    }

    await this.getOrCreateShop(shopDomain);
    let client;
    try {
      client = await this.getClient();
      const result = await client.query(
        `UPDATE shopify_shops
         SET plan = $2,
             billing_status = $3,
             pending_downgrade = true,
             downgrade_effective_date = $4,
             cancellation_reason = $5,
             updated_at = NOW()
         WHERE shop_domain = $1
         RETURNING shop_domain, plan, monthly_search_count, billing_status, current_period_start, pending_downgrade, downgrade_effective_date, cancellation_reason`,
        [shopDomain, PLANS.PRO.name, 'active', new Date(effectiveDate), cancellationReason]
      );

      return this.normalizeUsageRow(result.rows[0]);
    } finally {
      if (client) await client.end();
    }
  }

  async clearPendingDowngrade(shopDomain) {
    if (!shopDomain) return null;
    let client;
    try {
      client = await this.getClient();
      const result = await client.query(
        `UPDATE shopify_shops
         SET pending_downgrade = false,
             downgrade_effective_date = NULL,
             cancellation_reason = NULL,
             updated_at = NOW()
         WHERE shop_domain = $1
         RETURNING shop_domain, plan, monthly_search_count, billing_status, current_period_start, pending_downgrade, downgrade_effective_date, cancellation_reason`,
        [shopDomain]
      );

      if (result.rows.length === 0) {
        return null;
      }

      return this.normalizeUsageRow(result.rows[0]);
    } finally {
      if (client) await client.end();
    }
  }

  async applyPendingDowngradeIfDue(shopDomain) {
    if (!shopDomain) return null;
    const usage = await this.getShopUsage(shopDomain);
    if (!usage?.pendingDowngrade || !usage?.downgradeEffectiveDate) {
      return usage;
    }

    if (Date.now() < new Date(usage.downgradeEffectiveDate).getTime()) {
      if (usage.plan !== PLANS.PRO.name || usage.billingStatus !== 'active') {
        return this.scheduleDowngrade(shopDomain, {
          effectiveDate: usage.downgradeEffectiveDate,
          cancellationReason: usage.cancellationReason,
        });
      }
      return usage;
    }

    return this.setBillingState(shopDomain, {
      plan: PLANS.FREE.name,
      billingStatus: 'inactive',
      resetUsage: false,
      clearPendingDowngrade: true,
      skipGraceProtection: true,
    });
  }

  async ensureBillingStatus(shopDomain) {
    if (!shopDomain) return null;
    let usage = await this.applyPendingDowngradeIfDue(shopDomain);
    if (!usage) return null;

    if (this.isDowngradeGraceActive(usage)) {
      return usage;
    }

    if (usage.plan === PLANS.PRO.name && usage.billingStatus !== 'active') {
      return this.setBillingState(shopDomain, {
        plan: PLANS.FREE.name,
        billingStatus: 'inactive',
        resetUsage: false,
        skipGraceProtection: true,
      });
    }

    return usage;
  }

  isLimitReached(usage) {
    if (!usage) return false;
    if (usage.plan !== PLANS.FREE.name) return false;
    return Number(usage.monthlySearchCount || 0) >= Number(PLANS.FREE.usageLimit);
  }

  async cleanupShopData(shopDomain) {
    if (!shopDomain) {
      return {
        shopDomain,
        deletedShopRecords: 0,
        deletedSearchAnalytics: 0,
      };
    }

    await this.ensureSchema();
    let client;
    try {
      client = await this.getClient();
      await client.query('BEGIN');

      const deleteShopResult = await client.query(
        'DELETE FROM shopify_shops WHERE shop_domain = $1',
        [shopDomain]
      );

      const hasShopProductsTable = await client.query(
        `SELECT to_regclass('public.shop_products') AS table_name`
      );

      if (hasShopProductsTable.rows[0]?.table_name) {
        await client.query(
          `DELETE FROM shop_products
           WHERE shop = $1`,
          [shopDomain]
        );
      }

      let deletedSearchAnalytics = 0;
      const hasSearchesTable = await client.query(
        `SELECT to_regclass('public.searches') AS table_name`
      );

      if (hasSearchesTable.rows[0]?.table_name) {
        const deleteSearchesResult = await client.query(
          `DELETE FROM searches
           WHERE search_payload->>'shopDomain' = $1
              OR search_payload->>'shop' = $1
              OR search_payload->>'shop_domain' = $1`,
          [shopDomain]
        );
        deletedSearchAnalytics = Number(deleteSearchesResult.rowCount || 0);
      }

      await client.query('COMMIT');

      return {
        shopDomain,
        deletedShopRecords: Number(deleteShopResult.rowCount || 0),
        deletedSearchAnalytics,
      };
    } catch (error) {
      if (client) {
        try {
          await client.query('ROLLBACK');
        } catch (_) {
          // Best effort rollback; original error is more important.
        }
      }
      throw error;
    } finally {
      if (client) await client.end();
    }
  }
}

module.exports = SubscriptionService;

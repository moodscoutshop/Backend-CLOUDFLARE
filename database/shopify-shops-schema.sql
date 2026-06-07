-- ============================================================================
-- MoodScout Shopify Shops Subscription Schema
-- ============================================================================
-- Adds Shopify-only subscription tracking table.
-- This table is isolated from website users and website flows.
-- ============================================================================

CREATE TABLE IF NOT EXISTS shopify_shops (
  shop_domain        VARCHAR(255) PRIMARY KEY,
  plan               VARCHAR(20) NOT NULL DEFAULT 'free',
  monthly_search_count INTEGER NOT NULL DEFAULT 0,
  billing_status     VARCHAR(20) NOT NULL DEFAULT 'inactive',
  current_period_start TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  pending_downgrade  BOOLEAN NOT NULL DEFAULT false,
  downgrade_effective_date TIMESTAMP WITH TIME ZONE,
  cancellation_reason TEXT,
  created_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT chk_shopify_plan CHECK (plan IN ('free', 'pro')),
  CONSTRAINT chk_shopify_billing_status CHECK (billing_status IN ('active', 'inactive'))
);

CREATE INDEX IF NOT EXISTS idx_shopify_shops_plan ON shopify_shops (plan);
CREATE INDEX IF NOT EXISTS idx_shopify_shops_period_start ON shopify_shops (current_period_start);

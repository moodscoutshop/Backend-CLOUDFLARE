-- ============================================================================
-- MoodScout Shopify Developer Affiliate Schema
-- ============================================================================
-- Separate from the existing eBay influencer / creator referral system.
-- Safe to run repeatedly in Neon SQL Editor.
-- ============================================================================

ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user';

CREATE TABLE IF NOT EXISTS shopify_developer_applications (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  full_name       VARCHAR(255) NOT NULL,
  email           VARCHAR(255) NOT NULL,
  company_name    VARCHAR(255),
  website_url     TEXT,
  app_or_audience TEXT,
  reason          TEXT NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'pending',
  admin_notes     TEXT,
  reviewed_at     TIMESTAMP WITH TIME ZONE,
  reviewed_by     VARCHAR(255),
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT chk_shopify_dev_app_status CHECK (status IN ('pending', 'approved', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_shopify_dev_apps_user ON shopify_developer_applications (user_id);
CREATE INDEX IF NOT EXISTS idx_shopify_dev_apps_status ON shopify_developer_applications (status);

CREATE TABLE IF NOT EXISTS shopify_developer_codes (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  referral_code   VARCHAR(100) NOT NULL UNIQUE,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  commission_rate DECIMAL(5,4) NOT NULL DEFAULT 0.20,
  last_changed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_shopify_dev_codes_code ON shopify_developer_codes (referral_code);
CREATE INDEX IF NOT EXISTS idx_shopify_dev_codes_user ON shopify_developer_codes (user_id);

CREATE TABLE IF NOT EXISTS shopify_referral_attributions (
  shop_domain              VARCHAR(255) PRIMARY KEY,
  developer_user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  referral_code             VARCHAR(100),
  last_valid_referral_code  VARCHAR(100),
  plan                      VARCHAR(20) NOT NULL DEFAULT 'free',
  billing_cycle             VARCHAR(20),
  status                    VARCHAR(20) NOT NULL DEFAULT 'pending',
  first_attributed_at       TIMESTAMP WITH TIME ZONE,
  last_attributed_at        TIMESTAMP WITH TIME ZONE,
  activated_at              TIMESTAMP WITH TIME ZONE,
  removed_at                TIMESTAMP WITH TIME ZONE,
  created_at                TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at                TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT chk_shopify_attr_status CHECK (status IN ('pending', 'active', 'inactive', 'removed'))
);

CREATE INDEX IF NOT EXISTS idx_shopify_attr_dev ON shopify_referral_attributions (developer_user_id);
CREATE INDEX IF NOT EXISTS idx_shopify_attr_code ON shopify_referral_attributions (referral_code);
CREATE INDEX IF NOT EXISTS idx_shopify_attr_last_code ON shopify_referral_attributions (last_valid_referral_code);

CREATE TABLE IF NOT EXISTS shopify_commission_ledger (
  id                 SERIAL PRIMARY KEY,
  idempotency_key    VARCHAR(255) UNIQUE,
  shop_domain        VARCHAR(255) NOT NULL,
  developer_user_id  INTEGER REFERENCES users(id) ON DELETE SET NULL,
  referral_code      VARCHAR(100) NOT NULL,
  billing_cycle      VARCHAR(20),
  subscription_id    TEXT,
  charge_id          TEXT,
  base_amount        DECIMAL(12,2) NOT NULL DEFAULT 0,
  commission_rate    DECIMAL(5,4) NOT NULL DEFAULT 0.20,
  commission_amount  DECIMAL(12,2) NOT NULL DEFAULT 0,
  status             VARCHAR(20) NOT NULL DEFAULT 'earned',
  source             VARCHAR(20) NOT NULL DEFAULT 'callback',
  notes              TEXT,
  period_start       TIMESTAMP WITH TIME ZONE,
  period_end         TIMESTAMP WITH TIME ZONE,
  created_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT chk_shopify_ledger_status CHECK (status IN ('pending', 'earned', 'void', 'paid')),
  CONSTRAINT chk_shopify_ledger_source CHECK (source IN ('callback', 'webhook', 'manual'))
);

CREATE INDEX IF NOT EXISTS idx_shopify_ledger_dev ON shopify_commission_ledger (developer_user_id);
CREATE INDEX IF NOT EXISTS idx_shopify_ledger_shop ON shopify_commission_ledger (shop_domain);
CREATE INDEX IF NOT EXISTS idx_shopify_ledger_code ON shopify_commission_ledger (referral_code);
CREATE INDEX IF NOT EXISTS idx_shopify_ledger_created ON shopify_commission_ledger (created_at DESC);

CREATE TABLE IF NOT EXISTS shopify_affiliate_settings (
  key          VARCHAR(100) PRIMARY KEY,
  value        TEXT NOT NULL,
  description  TEXT,
  updated_at   TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_by   VARCHAR(255)
);

INSERT INTO shopify_affiliate_settings (key, value, description) VALUES
  ('default_shopify_developer_commission_rate', '0.20', 'Default Shopify subscription affiliate commission rate'),
  ('shopify_developer_min_withdrawal_amount', '50.00', 'Minimum manual payout threshold for Shopify developer affiliates')
ON CONFLICT (key) DO NOTHING;

-- Shopify developer payouts are intentionally isolated from eBay influencer
-- withdrawals: they have their own balance calculation and request records.
CREATE TABLE IF NOT EXISTS shopify_developer_withdrawal_requests (
  id                  SERIAL PRIMARY KEY,
  developer_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount              DECIMAL(12,2) NOT NULL CHECK (amount > 0),
  status              VARCHAR(20) NOT NULL DEFAULT 'pending',
  admin_notes         TEXT,
  processed_at        TIMESTAMP WITH TIME ZONE,
  processed_by        VARCHAR(255),
  payment_reference   VARCHAR(255),
  stripe_transfer_id  VARCHAR(255),
  stripe_payout_id    VARCHAR(255),
  created_at          TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at          TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT chk_shopify_dev_withdrawal_status CHECK (status IN ('pending', 'approved', 'completed', 'rejected'))
);

CREATE INDEX IF NOT EXISTS idx_shopify_dev_withdrawals_user ON shopify_developer_withdrawal_requests (developer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shopify_dev_withdrawals_status ON shopify_developer_withdrawal_requests (status, created_at DESC);

-- ============================================================================
-- MoodScout Complete Database Schema Restoration
-- ============================================================================
-- This script restores ALL backend database tables after Prisma disaster.
-- 
-- IMPORTANT: Run this script ONCE in your Neon database console.
-- It creates all tables that were deleted by `prisma db push --accept-data-loss`.
--
-- Tables included:
-- 1. users, searches - Firebase auth + history
-- 2. shopify_shops - Shop subscriptions & billing
-- 3. shop_products - Synced Shopify products (NEW - was missing)
-- 4. referral_* tables - Referral system & earnings
-- 5. epn_* tables - eBay ePN integration
-- 6. creator_*, notifications, commission_ledger - Creator system
-- 7. withdrawal_requests, system_settings - Admin system
--
-- Also:
-- - pg_trgm extension for fuzzy search
-- - All necessary indexes
-- - Constraints & defaults
--
-- Total impact: Empty tables with correct schema.
-- No data recovery needed.
-- ============================================================================

-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 1: Core Firebase Auth + History
-- (schema.sql)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  firebase_uid  VARCHAR(128) NOT NULL UNIQUE,
  email         VARCHAR(255),
  display_name  VARCHAR(255),
  photo_url     TEXT,
  created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  last_login    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON users (firebase_uid);
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);


CREATE TABLE IF NOT EXISTS searches (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  search_payload  JSONB NOT NULL DEFAULT '{}',
  search_type     VARCHAR(50) NOT NULL DEFAULT 'keyword',
  title           VARCHAR(255),
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_searches_user_id ON searches (user_id);
CREATE INDEX IF NOT EXISTS idx_searches_created_at ON searches (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_searches_user_date ON searches (user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_searches_payload ON searches USING GIN (search_payload);


-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 2: Shopify Subscription Tracking
-- (shopify-shops-schema.sql)
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS shopify_shops (
  shop_domain        VARCHAR(255) PRIMARY KEY,
  plan               VARCHAR(20) NOT NULL DEFAULT 'free',
  monthly_search_count INTEGER NOT NULL DEFAULT 0,
  billing_status     VARCHAR(20) NOT NULL DEFAULT 'inactive',
  current_period_start TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT NOW(),
  created_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT chk_shopify_plan CHECK (plan IN ('free', 'pro')),
  CONSTRAINT chk_shopify_billing_status CHECK (billing_status IN ('active', 'inactive'))
);

CREATE INDEX IF NOT EXISTS idx_shopify_shops_plan ON shopify_shops (plan);
CREATE INDEX IF NOT EXISTS idx_shopify_shops_period_start ON shopify_shops (current_period_start);


-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 3: Shopify Products (CRITICAL - was completely missing)
-- Synced from Shopify Admin API via webhooks.
-- Stores products per shop for fuzzy search fallback.
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS shop_products (
  id              SERIAL PRIMARY KEY,
  shop            VARCHAR(255) NOT NULL,
  product_id      VARCHAR(255) NOT NULL,
  title           VARCHAR(500),
  description     TEXT,
  tags            TEXT[],
  product_type    VARCHAR(255),
  price           VARCHAR(100),
  price_value     DECIMAL(12, 2),
  price_currency  VARCHAR(10) DEFAULT 'USD',
  condition       VARCHAR(50) DEFAULT 'New',
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT unique_shop_product UNIQUE (shop, product_id)
);

CREATE INDEX IF NOT EXISTS idx_shop_products_shop ON shop_products (shop);
CREATE INDEX IF NOT EXISTS idx_shop_products_created_at ON shop_products (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shop_products_shop_created ON shop_products (shop, created_at DESC);


-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 4: Referral System - Core Tables
-- (referral-schema.sql)
-- ─────────────────────────────────────────────────────────────────────────

-- Add role column to users table if not present
ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user';
CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);


CREATE TABLE IF NOT EXISTS referral_code_history (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cookie_user_id  VARCHAR(255),
  referral_code   VARCHAR(255) NOT NULL,
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rch_user_id ON referral_code_history (user_id);
CREATE INDEX IF NOT EXISTS idx_rch_cookie ON referral_code_history (cookie_user_id);


CREATE TABLE IF NOT EXISTS user_referral_settings (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  cookie_user_id  VARCHAR(255),
  referral_code   VARCHAR(255) NOT NULL DEFAULT 'moodscout',
  has_seen_modal  BOOLEAN NOT NULL DEFAULT FALSE,
  updated_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT uq_referral_user_or_cookie
    CHECK (user_id IS NOT NULL OR cookie_user_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_urs_cookie
  ON user_referral_settings (cookie_user_id)
  WHERE cookie_user_id IS NOT NULL;


CREATE TABLE IF NOT EXISTS creator_applications (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  full_name       VARCHAR(255) NOT NULL,
  email           VARCHAR(255) NOT NULL,
  social_links    TEXT,
  audience_size   VARCHAR(100),
  reason          TEXT NOT NULL,
  status          VARCHAR(20) NOT NULL DEFAULT 'pending',
  admin_notes     TEXT,
  reviewed_at     TIMESTAMP WITH TIME ZONE,
  reviewed_by     VARCHAR(255),
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ca_user_id ON creator_applications (user_id);
CREATE INDEX IF NOT EXISTS idx_ca_status ON creator_applications (status);


CREATE TABLE IF NOT EXISTS creator_referral_codes (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  referral_code   VARCHAR(100) NOT NULL UNIQUE,
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  last_changed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  cooldown_days   INTEGER NOT NULL DEFAULT 90,
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_crc_code ON creator_referral_codes (referral_code);
CREATE INDEX IF NOT EXISTS idx_crc_user ON creator_referral_codes (user_id);


-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 5: Notifications & eBay ePN Integration
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS notifications (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type            VARCHAR(50) NOT NULL,
  title           VARCHAR(255) NOT NULL,
  message         TEXT NOT NULL,
  is_read         BOOLEAN NOT NULL DEFAULT FALSE,
  metadata        JSONB DEFAULT '{}',
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications (user_id);
CREATE INDEX IF NOT EXISTS idx_notif_unread ON notifications (user_id, is_read) WHERE is_read = FALSE;


CREATE TABLE IF NOT EXISTS epn_transactions (
  id                SERIAL PRIMARY KEY,
  transaction_id    VARCHAR(255) UNIQUE,
  event_date        TIMESTAMP WITH TIME ZONE,
  transaction_type  VARCHAR(50),
  item_id           VARCHAR(100),
  item_name         TEXT,
  quantity          INTEGER DEFAULT 1,
  sale_amount       DECIMAL(12, 2) DEFAULT 0,
  ebay_commission   DECIMAL(12, 2) DEFAULT 0,
  custom_id         VARCHAR(255),
  campaign_id       VARCHAR(100),
  raw_data          JSONB DEFAULT '{}',
  imported_at       TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_epn_custom_id ON epn_transactions (custom_id);
CREATE INDEX IF NOT EXISTS idx_epn_event_date ON epn_transactions (event_date DESC);
CREATE INDEX IF NOT EXISTS idx_epn_txn_id ON epn_transactions (transaction_id);


-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 6: Commission & Withdrawal Management
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS commission_ledger (
  id                SERIAL PRIMARY KEY,
  creator_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transaction_id    INTEGER REFERENCES epn_transactions(id),
  referral_code     VARCHAR(255) NOT NULL,
  sale_amount       DECIMAL(12, 2) NOT NULL DEFAULT 0,
  commission_rate   DECIMAL(5, 4) NOT NULL DEFAULT 0.40,
  commission_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
  created_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

ALTER TABLE commission_ledger
  ADD COLUMN IF NOT EXISTS commission_type VARCHAR(20) NOT NULL DEFAULT 'primary';

CREATE INDEX IF NOT EXISTS idx_cl_creator ON commission_ledger (creator_user_id);
CREATE INDEX IF NOT EXISTS idx_cl_code ON commission_ledger (referral_code);
CREATE INDEX IF NOT EXISTS idx_cl_type ON commission_ledger (commission_type);


CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id                SERIAL PRIMARY KEY,
  creator_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount            DECIMAL(12, 2) NOT NULL,
  status            VARCHAR(20) NOT NULL DEFAULT 'pending',
  admin_notes       TEXT,
  processed_at      TIMESTAMP WITH TIME ZONE,
  processed_by      VARCHAR(255),
  payment_reference TEXT,
  created_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wr_creator ON withdrawal_requests (creator_user_id);
CREATE INDEX IF NOT EXISTS idx_wr_status ON withdrawal_requests (status);


-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 7: Admin Settings & Analytics
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS system_settings (
  key               VARCHAR(100) PRIMARY KEY,
  value             TEXT NOT NULL,
  description       TEXT,
  updated_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_by        VARCHAR(255)
);

INSERT INTO system_settings (key, value, description) VALUES
  ('commission_rate', '0.40', 'Creator commission rate (0.40 = 40%)'),
  ('secondary_commission_rate', '0.10', 'Secondary referrer commission rate (0.10 = 10%)'),
  ('min_withdrawal_amount', '50.00', 'Minimum amount ($) required for withdrawal'),
  ('referral_code_cooldown_days', '90', 'Days before a creator can change their referral code'),
  ('default_referral_code', 'moodscout', 'Default referral code for all users')
ON CONFLICT (key) DO NOTHING;


CREATE TABLE IF NOT EXISTS epn_custom_id_performance (
  id                  SERIAL PRIMARY KEY,
  report_start_date   DATE NOT NULL,
  report_end_date     DATE NOT NULL,
  custom_id           VARCHAR(255) NOT NULL,
  clicks              INTEGER DEFAULT 0,
  sales               DECIMAL(12,4) DEFAULT 0,
  items_ordered       INTEGER DEFAULT 0,
  transactions        INTEGER DEFAULT 0,
  action_earnings     DECIMAL(12,4) DEFAULT 0,
  epc                 DECIMAL(12,4) DEFAULT 0,
  pct_of_sales        DECIMAL(8,4) DEFAULT 0,
  aiv                 DECIMAL(12,4) DEFAULT 0,
  other_earnings      DECIMAL(12,4) DEFAULT 0,
  total_earnings      DECIMAL(12,4) DEFAULT 0,
  raw_data            JSONB DEFAULT '{}',
  imported_at         TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  UNIQUE(report_start_date, report_end_date, custom_id)
);

CREATE INDEX IF NOT EXISTS idx_epn_perf_custom_id ON epn_custom_id_performance (custom_id);
CREATE INDEX IF NOT EXISTS idx_epn_perf_dates ON epn_custom_id_performance (report_start_date, report_end_date);
CREATE INDEX IF NOT EXISTS idx_epn_perf_earnings ON epn_custom_id_performance (total_earnings DESC);


-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 8: Fuzzy Search Extension & Indexes
-- (enable-fuzzy-search.sql)
-- ─────────────────────────────────────────────────────────────────────────

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Trigram GIN indexes for fuzzy search on shop_products
CREATE INDEX IF NOT EXISTS idx_shop_products_title_trgm
  ON shop_products USING GIN (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_shop_products_description_trgm
  ON shop_products USING GIN (description gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_shop_products_product_type_trgm
  ON shop_products USING GIN (product_type gin_trgm_ops);


-- ─────────────────────────────────────────────────────────────────────────
-- SECTION 9: Shopify Session Table (for Prisma)
-- Required by @shopify/shopify-app-session-storage-prisma
-- ─────────────────────────────────────────────────────────────────────────

CREATE TABLE IF NOT EXISTS "Session" (
  id            TEXT NOT NULL PRIMARY KEY,
  shop          TEXT,
  state         TEXT,
  "isOnline"    BOOLEAN DEFAULT false,
  scope         TEXT,
  expires       TIMESTAMP,
  "accessToken" TEXT,
  "userId"      BIGINT,
  "firstName"   TEXT,
  "lastName"    TEXT,
  email         TEXT,
  "accountOwner" BOOLEAN DEFAULT false,
  locale        TEXT,
  collaborator  BOOLEAN DEFAULT false,
  "emailVerified" BOOLEAN DEFAULT false,
  "refreshToken" TEXT,
  "refreshTokenExpires" TIMESTAMP
);

-- Index for Shopify session lookups
CREATE INDEX IF NOT EXISTS "idx_Session_shop" ON "Session" (shop);


-- ─────────────────────────────────────────────────────────────────────────
-- VERIFICATION QUERIES
-- Run these to confirm restoration succeeded:
-- ─────────────────────────────────────────────────────────────────────────

-- SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;
-- SELECT * FROM pg_extension WHERE extname = 'pg_trgm';
-- SELECT COUNT(*) FROM pg_stat_user_indexes WHERE indexname LIKE 'idx_%';
-- SELECT COUNT(*) FROM shop_products;
-- SELECT COUNT(*) FROM "Session";


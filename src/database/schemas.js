/**
 * Database schemas inline for Cloudflare Workers.
 * Migrations and initializations read these strings instead of the filesystem.
 */

export const schemaSql = `-- ============================================================================
-- MoodScout Database Schema — Neon PostgreSQL
-- ============================================================================
-- Run these SQL statements in your Neon database console to create the
-- required tables for the auth + history system.
--
-- Connect to your Neon database at: https://console.neon.tech
-- Go to SQL Editor → paste and execute each block below.
-- ============================================================================

-- ─── 1. Users Table ───────────────────────────────────────────────────────────
-- Stores Firebase-authenticated user profiles.
-- firebase_uid is unique — used to link Firebase auth to local data.

CREATE TABLE IF NOT EXISTS users (
  id            SERIAL PRIMARY KEY,
  firebase_uid  VARCHAR(128) NOT NULL UNIQUE,
  email         VARCHAR(255),
  display_name  VARCHAR(255),
  photo_url     TEXT,
  created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  last_login    TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Index for fast lookups by Firebase UID
CREATE INDEX IF NOT EXISTS idx_users_firebase_uid ON users (firebase_uid);

-- Index for email searches (admin panel)
CREATE INDEX IF NOT EXISTS idx_users_email ON users (email);


-- ─── 2. Searches Table ───────────────────────────────────────────────────────
-- Stores search history entries.
-- search_payload is JSONB — flexible storage for all search parameters:
--   { query, precision, keywords, colors, category, theme, imageCount }
-- This allows searches to be fully replayed from history.

CREATE TABLE IF NOT EXISTS searches (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  search_payload  JSONB NOT NULL DEFAULT '{}',
  search_type     VARCHAR(50) NOT NULL DEFAULT 'keyword',
  title           VARCHAR(255),
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Index for listing user's searches (sorted by date)
CREATE INDEX IF NOT EXISTS idx_searches_user_id ON searches (user_id);
CREATE INDEX IF NOT EXISTS idx_searches_created_at ON searches (created_at DESC);

-- Composite index for user + date queries (history list)
CREATE INDEX IF NOT EXISTS idx_searches_user_date ON searches (user_id, created_at DESC);

-- GIN index on JSONB payload for keyword analytics queries
CREATE INDEX IF NOT EXISTS idx_searches_payload ON searches USING GIN (search_payload);


-- ============================================================================
-- VERIFICATION — Run these to confirm tables were created:
-- ============================================================================

-- Check tables exist:
-- SELECT table_name FROM information_schema.tables WHERE table_schema = 'public';

-- Check columns:
-- SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'users';
-- SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'searches';
`;

export const blogSchemaSql = `-- ============================================================================
-- MoodScout Blog System Schema — Neon PostgreSQL
-- ============================================================================
-- Stores blog posts authored from the admin dashboard. Content is kept as
-- markdown text (content_md); images live on Cloudinary (URLs only here).
-- Apply via: POST /api/admin/migrate-blog  (Authorization: Admin <token>)
-- ============================================================================

CREATE TABLE IF NOT EXISTS blog_posts (
  id            SERIAL PRIMARY KEY,
  slug          VARCHAR(255) UNIQUE NOT NULL,
  title         VARCHAR(300) NOT NULL,
  caption       TEXT,                          -- short subtitle / dek
  excerpt       TEXT,                          -- quick-read description for lists
  content_md    TEXT NOT NULL DEFAULT '',      -- markdown source of the article
  author        VARCHAR(150),
  cover_image   TEXT,                          -- Cloudinary URL (thumbnail / hero)
  tags          TEXT[] DEFAULT '{}',
  category      VARCHAR(120),
  status        VARCHAR(20) NOT NULL DEFAULT 'draft',  -- draft | published | hidden
  featured      BOOLEAN NOT NULL DEFAULT FALSE,
  seo_description TEXT,                         -- meta description override
  read_time     INTEGER DEFAULT 1,             -- minutes (auto-estimated)
  created_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_at    TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  published_at  TIMESTAMP WITH TIME ZONE
);

CREATE INDEX IF NOT EXISTS idx_blog_status ON blog_posts (status);
CREATE INDEX IF NOT EXISTS idx_blog_slug ON blog_posts (slug);
CREATE INDEX IF NOT EXISTS idx_blog_published ON blog_posts (published_at DESC);
CREATE INDEX IF NOT EXISTS idx_blog_featured ON blog_posts (featured) WHERE featured = TRUE;

-- ============================================================================
-- VERIFICATION
-- ============================================================================
-- SELECT id, slug, title, status, published_at FROM blog_posts ORDER BY created_at DESC;
`;

export const errorReportsSchemaSql = `-- ============================================================================
-- MoodScout Bug / Crash Report Schema — Neon PostgreSQL
-- ============================================================================
-- Stores both automatically-captured errors (frontend error boundary, backend
-- request errors) and user-submitted "Report a problem" reports.
-- Apply via: POST /api/admin/migrate-error-reports  (Authorization: Admin <token>)
-- ============================================================================

CREATE TABLE IF NOT EXISTS error_reports (
  id           SERIAL PRIMARY KEY,
  type         VARCHAR(20) NOT NULL DEFAULT 'auto',   -- auto | user
  source       VARCHAR(20),                           -- frontend | backend
  severity     VARCHAR(20) DEFAULT 'error',           -- info | warning | error | crash
  message      TEXT,
  stack        TEXT,
  url          TEXT,                                  -- page / route where it happened
  user_agent   TEXT,
  user_email   TEXT,                                  -- for user-submitted reports
  user_id      INTEGER,
  context      JSONB DEFAULT '{}',                    -- extra metadata (component, props, etc.)
  status       VARCHAR(20) NOT NULL DEFAULT 'open',   -- open | resolved | ignored
  created_at   TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_err_status ON error_reports (status);
CREATE INDEX IF NOT EXISTS idx_err_type ON error_reports (type);
CREATE INDEX IF NOT EXISTS idx_err_created ON error_reports (created_at DESC);
`;

export const referralSchemaSql = `-- ============================================================================
-- MoodScout Referral System Schema — Neon PostgreSQL
-- ============================================================================
-- Adds referral system tables on top of existing users + searches tables.
-- Run in Neon SQL Editor: https://console.neon.tech
-- ============================================================================

-- ─── 1. Add role column to existing users table ───────────────────────────────
-- Possible values: 'user' (default), 'creator', 'admin'
ALTER TABLE users ADD COLUMN IF NOT EXISTS role VARCHAR(20) NOT NULL DEFAULT 'user';

-- Index for role-based queries
CREATE INDEX IF NOT EXISTS idx_users_role ON users (role);


-- ─── 2. Referral Code History ─────────────────────────────────────────────────
-- Tracks every time a user sets or updates their active referral code.
-- Works for both logged-in (user_id) and guest (cookie_user_id) users.
CREATE TABLE IF NOT EXISTS referral_code_history (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER REFERENCES users(id) ON DELETE SET NULL,
  cookie_user_id  VARCHAR(255),                    -- fallback identifier for guests
  referral_code   VARCHAR(255) NOT NULL,           -- the code they chose to use
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_rch_user_id ON referral_code_history (user_id);
CREATE INDEX IF NOT EXISTS idx_rch_cookie ON referral_code_history (cookie_user_id);


-- ─── 3. User Referral Settings ────────────────────────────────────────────────
-- Stores the CURRENTLY ACTIVE referral code for each user or guest.
-- One row per user/cookie. Updated in-place when the user changes codes.
CREATE TABLE IF NOT EXISTS user_referral_settings (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  cookie_user_id  VARCHAR(255),
  referral_code   VARCHAR(255) NOT NULL DEFAULT 'moodscout',
  has_seen_modal  BOOLEAN NOT NULL DEFAULT FALSE,  -- true after first product click
  updated_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  CONSTRAINT uq_referral_user_or_cookie
    CHECK (user_id IS NOT NULL OR cookie_user_id IS NOT NULL)
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_urs_cookie
  ON user_referral_settings (cookie_user_id)
  WHERE cookie_user_id IS NOT NULL;


-- ─── 4. Creator Applications ──────────────────────────────────────────────────
-- Users apply to become creators/influencers.
-- Status: 'pending', 'approved', 'rejected'
CREATE TABLE IF NOT EXISTS creator_applications (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  full_name       VARCHAR(255) NOT NULL,
  email           VARCHAR(255) NOT NULL,
  social_links    TEXT,                             -- comma-separated or JSON
  audience_size   VARCHAR(100),                     -- e.g. "10k-50k"
  reason          TEXT NOT NULL,                    -- why they want a referral code
  status          VARCHAR(20) NOT NULL DEFAULT 'pending',
  admin_notes     TEXT,                             -- admin can leave notes
  reviewed_at     TIMESTAMP WITH TIME ZONE,
  reviewed_by     VARCHAR(255),                     -- admin username
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ca_user_id ON creator_applications (user_id);
CREATE INDEX IF NOT EXISTS idx_ca_status ON creator_applications (status);


-- ─── 5. Creator Referral Codes ────────────────────────────────────────────────
-- Each creator can own ONE unique referral code.
-- Enforced unique constraint so no two creators share a code.
CREATE TABLE IF NOT EXISTS creator_referral_codes (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL UNIQUE REFERENCES users(id) ON DELETE CASCADE,
  referral_code   VARCHAR(100) NOT NULL UNIQUE,     -- globally unique code
  is_active       BOOLEAN NOT NULL DEFAULT TRUE,
  last_changed_at TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  cooldown_days   INTEGER NOT NULL DEFAULT 90,      -- days before code can change
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_crc_code ON creator_referral_codes (referral_code);
CREATE INDEX IF NOT EXISTS idx_crc_user ON creator_referral_codes (user_id);


-- ─── 6. Notifications (in-app) ───────────────────────────────────────────────
-- Simple notification system for application status updates, etc.
CREATE TABLE IF NOT EXISTS notifications (
  id              SERIAL PRIMARY KEY,
  user_id         INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  type            VARCHAR(50) NOT NULL,             -- 'application_approved', 'application_rejected', 'withdrawal_processed', etc.
  title           VARCHAR(255) NOT NULL,
  message         TEXT NOT NULL,
  is_read         BOOLEAN NOT NULL DEFAULT FALSE,
  metadata        JSONB DEFAULT '{}',               -- extra data (application_id, etc.)
  created_at      TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications (user_id);
CREATE INDEX IF NOT EXISTS idx_notif_unread ON notifications (user_id, is_read) WHERE is_read = FALSE;


-- ─── 7. Transactions (imported from eBay ePN) ────────────────────────────────
-- Stores transaction data fetched from eBay Partner Network API.
CREATE TABLE IF NOT EXISTS epn_transactions (
  id                SERIAL PRIMARY KEY,
  transaction_id    VARCHAR(255) UNIQUE,            -- eBay transaction ID
  event_date        TIMESTAMP WITH TIME ZONE,
  transaction_type  VARCHAR(50),                    -- 'Winning Bid/BIN', 'Fixed-Price', etc.
  item_id           VARCHAR(100),
  item_name         TEXT,
  quantity          INTEGER DEFAULT 1,
  sale_amount       DECIMAL(12, 2) DEFAULT 0,       -- total sale value
  ebay_commission   DECIMAL(12, 2) DEFAULT 0,       -- what eBay pays us
  custom_id         VARCHAR(255),                   -- the referral code (customid)
  campaign_id       VARCHAR(100),
  raw_data          JSONB DEFAULT '{}',             -- full API response row
  imported_at       TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_epn_custom_id ON epn_transactions (custom_id);
CREATE INDEX IF NOT EXISTS idx_epn_event_date ON epn_transactions (event_date DESC);
CREATE INDEX IF NOT EXISTS idx_epn_txn_id ON epn_transactions (transaction_id);


-- ─── 8. Commission Ledger ─────────────────────────────────────────────────────
-- Tracks commission earned by creators based on transactions.
CREATE TABLE IF NOT EXISTS commission_ledger (
  id                SERIAL PRIMARY KEY,
  creator_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  transaction_id    INTEGER REFERENCES epn_transactions(id),
  referral_code     VARCHAR(255) NOT NULL,
  sale_amount       DECIMAL(12, 2) NOT NULL DEFAULT 0,
  commission_rate   DECIMAL(5, 4) NOT NULL DEFAULT 0.40,  -- 40% default
  commission_amount DECIMAL(12, 2) NOT NULL DEFAULT 0,
  created_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

-- Distinguishes primary (direct referrer) vs secondary (referrer-of-referrer) commission.
ALTER TABLE commission_ledger
  ADD COLUMN IF NOT EXISTS commission_type VARCHAR(20) NOT NULL DEFAULT 'primary';

CREATE INDEX IF NOT EXISTS idx_cl_creator ON commission_ledger (creator_user_id);
CREATE INDEX IF NOT EXISTS idx_cl_code ON commission_ledger (referral_code);
CREATE INDEX IF NOT EXISTS idx_cl_type ON commission_ledger (commission_type);


-- ─── 9. Withdrawal Requests ──────────────────────────────────────────────────
-- Creators request earnings withdrawal. Status: 'pending', 'approved', 'completed', 'rejected'
CREATE TABLE IF NOT EXISTS withdrawal_requests (
  id                SERIAL PRIMARY KEY,
  creator_user_id   INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  amount            DECIMAL(12, 2) NOT NULL,
  status            VARCHAR(20) NOT NULL DEFAULT 'pending',
  admin_notes       TEXT,
  processed_at      TIMESTAMP WITH TIME ZONE,
  processed_by      VARCHAR(255),
  payment_reference TEXT,                           -- bank txn ref / payment ID (future)
  created_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_wr_creator ON withdrawal_requests (creator_user_id);
CREATE INDEX IF NOT EXISTS idx_wr_status ON withdrawal_requests (status);


-- ─── 10. System Settings (admin-configurable) ────────────────────────────────
-- Key-value store for system-wide settings.
CREATE TABLE IF NOT EXISTS system_settings (
  key               VARCHAR(100) PRIMARY KEY,
  value             TEXT NOT NULL,
  description       TEXT,
  updated_at        TIMESTAMP WITH TIME ZONE DEFAULT NOW(),
  updated_by        VARCHAR(255)
);

-- Seed default settings
INSERT INTO system_settings (key, value, description) VALUES
  ('commission_rate', '0.40', 'Creator commission rate (0.40 = 40%)'),
  ('secondary_commission_rate', '0.10', 'Secondary referrer commission rate (0.10 = 10%)'),
  ('min_withdrawal_amount', '50.00', 'Minimum amount ($) required for withdrawal'),
  ('referral_code_cooldown_days', '90', 'Days before a creator can change their referral code'),
  ('default_referral_code', 'moodscout', 'Default referral code for all users'),
  ('withdrawal_approval_mode', 'manual', 'Global default withdrawal approval mode: manual or auto')
ON CONFLICT (key) DO NOTHING;

-- ─── 10b. Stripe Columns Migration ──────────────────────────────────────────
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_account_id VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS withdrawal_approval_mode VARCHAR(20) DEFAULT 'default';
ALTER TABLE withdrawal_requests ADD COLUMN IF NOT EXISTS stripe_transfer_id VARCHAR(255);
ALTER TABLE withdrawal_requests ADD COLUMN IF NOT EXISTS stripe_payout_id VARCHAR(255);



-- ============================================================================
-- VERIFICATION — Run these to confirm tables were created:
-- ============================================================================

-- SELECT table_name FROM information_schema.tables WHERE table_schema = 'public' ORDER BY table_name;
-- SELECT column_name, data_type FROM information_schema.columns WHERE table_name = 'creator_referral_codes';
-- SELECT * FROM system_settings;


-- ============================================================================
-- 11. ePN Custom ID Performance (imported from Impact.com API)
-- Stores aggregated performance data per custom_id per date range.
-- ============================================================================
CREATE TABLE IF NOT EXISTS epn_custom_id_performance (
  id                  SERIAL PRIMARY KEY,
  report_start_date   DATE NOT NULL,
  report_end_date     DATE NOT NULL,
  custom_id           VARCHAR(255) NOT NULL,
  clicks              INTEGER DEFAULT 0,
  sales               DECIMAL(12,4) DEFAULT 0,        -- dollar amount, not count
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
`;

export const shopifyAffiliateSchemaSql = `-- ============================================================================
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
`;

export const shopifyShopsSchemaSql = `-- ============================================================================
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
`;

export const stripeSchemaMigrationSql = `-- ============================================================================
-- Stripe Integration Database Migration
-- MoodScout Payout & Withdrawal Approval Schema Enhancements
-- ============================================================================

-- 1. Add Stripe fields and per-user withdrawal approval mode to users table
ALTER TABLE users ADD COLUMN IF NOT EXISTS stripe_account_id VARCHAR(255);
ALTER TABLE users ADD COLUMN IF NOT EXISTS withdrawal_approval_mode VARCHAR(20) DEFAULT 'default';

-- 2. Add Stripe transfer and payout tracking columns to withdrawal_requests table
ALTER TABLE withdrawal_requests ADD COLUMN IF NOT EXISTS stripe_transfer_id VARCHAR(255);
ALTER TABLE withdrawal_requests ADD COLUMN IF NOT EXISTS stripe_payout_id VARCHAR(255);

-- 3. Seed default system setting for global withdrawal approval mode ('manual' or 'auto')
INSERT INTO system_settings (key, value, description) VALUES
  ('withdrawal_approval_mode', 'manual', 'Global default withdrawal approval mode: manual or auto')
ON CONFLICT (key) DO NOTHING;
`;

export const enableFuzzySearchSql = `-- ============================================================================
-- MoodScout Fuzzy Search Extension — Neon PostgreSQL
-- ============================================================================
-- Enables the pg_trgm extension for trigram-based fuzzy matching.
-- Run this ONCE in your Neon database console.
-- pg_trgm is pre-installed on Neon — this just activates it.
-- ============================================================================

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- ─── Trigram GIN indexes for fuzzy search performance ───────────────────────
-- These dramatically speed up the similarity operator (%)
-- on the columns we search against.

CREATE INDEX IF NOT EXISTS idx_shop_products_title_trgm
  ON shop_products USING GIN (title gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_shop_products_description_trgm
  ON shop_products USING GIN (description gin_trgm_ops);

CREATE INDEX IF NOT EXISTS idx_shop_products_product_type_trgm
  ON shop_products USING GIN (product_type gin_trgm_ops);

-- ============================================================================
-- VERIFICATION — Run this to confirm the extension is active:
-- ============================================================================
-- SELECT * FROM pg_extension WHERE extname = 'pg_trgm';
-- SELECT show_trgm('lipstick');
-- SELECT similarity('lipstik', 'lipstick');  -- should return ~0.3+
`;

export const shopifyDeveloperWithdrawalsMigrationSql = `-- Run once in the Neon/Postgres SQL editor before enabling Shopify developer withdrawals.
-- This table is deliberately separate from withdrawal_requests (eBay influencer payouts).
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

CREATE INDEX IF NOT EXISTS idx_shopify_dev_withdrawals_user
  ON shopify_developer_withdrawal_requests (developer_user_id, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_shopify_dev_withdrawals_status
  ON shopify_developer_withdrawal_requests (status, created_at DESC);
`;

export const SCHEMAS = {
  'schema.sql': schemaSql,
  'blog-schema.sql': blogSchemaSql,
  'error-reports-schema.sql': errorReportsSchemaSql,
  'referral-schema.sql': referralSchemaSql,
  'shopify-affiliate-schema.sql': shopifyAffiliateSchemaSql,
  'shopify-shops-schema.sql': shopifyShopsSchemaSql,
  'stripe-schema-migration.sql': stripeSchemaMigrationSql,
  'enable-fuzzy-search.sql': enableFuzzySearchSql,
  'shopify-developer-withdrawals-migration.sql': shopifyDeveloperWithdrawalsMigrationSql,
};

-- ============================================================================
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

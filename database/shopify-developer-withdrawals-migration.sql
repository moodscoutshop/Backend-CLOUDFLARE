-- Run once in the Neon/Postgres SQL editor before enabling Shopify developer withdrawals.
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

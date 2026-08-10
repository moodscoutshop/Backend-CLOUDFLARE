-- ============================================================================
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

-- ============================================================================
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

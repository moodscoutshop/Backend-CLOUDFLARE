-- ============================================================================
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

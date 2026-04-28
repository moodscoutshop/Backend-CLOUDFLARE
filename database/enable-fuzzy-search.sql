-- ============================================================================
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

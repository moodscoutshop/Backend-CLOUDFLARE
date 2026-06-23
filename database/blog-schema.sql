-- ============================================================================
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

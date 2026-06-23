/**
 * Public Blog Routes  →  mounted at /api/blog
 *
 * GET /api/blog            — list published posts (metadata + excerpt, no body)
 * GET /api/blog/nav        — lightweight list (id, slug, title) for the sidebar
 * GET /api/blog/:slug      — single published post (full markdown body)
 *
 * Only 'published' posts are exposed here. 'draft' and 'hidden' posts are
 * never returned to the public.
 */
const express = require('express');
const logger = require('../utils/logger');

function createBlogRoutes(getClient) {
  const router = express.Router();

  // ─── List published posts ──────────────────────────────────────────────
  router.get('/', async (req, res) => {
    const client = await getClient();
    try {
      const limit = Math.min(parseInt(req.query.limit) || 20, 100);
      const offset = parseInt(req.query.offset) || 0;
      const featuredOnly = req.query.featured === 'true';

      const where = ["status = 'published'"];
      if (featuredOnly) where.push('featured = TRUE');

      const result = await client.query(
        `SELECT id, slug, title, caption, excerpt, author, cover_image, tags,
                category, featured, read_time, published_at, created_at
           FROM blog_posts
          WHERE ${where.join(' AND ')}
          ORDER BY COALESCE(published_at, created_at) DESC
          LIMIT $1 OFFSET $2`,
        [limit, offset]
      );

      const countResult = await client.query(
        `SELECT COUNT(*)::int AS total FROM blog_posts WHERE status = 'published'`
      );

      res.json({ posts: result.rows, total: countResult.rows[0].total });
    } catch (error) {
      logger.error('❌ Blog list error:', error.message);
      res.status(500).json({ error: 'Failed to load blog posts' });
    } finally {
      await client.end();
    }
  });

  // ─── Lightweight nav list (for the post sidebar) ───────────────────────
  router.get('/nav', async (req, res) => {
    const client = await getClient();
    try {
      const result = await client.query(
        `SELECT id, slug, title
           FROM blog_posts
          WHERE status = 'published'
          ORDER BY COALESCE(published_at, created_at) DESC`
      );
      res.json({ posts: result.rows });
    } catch (error) {
      logger.error('❌ Blog nav error:', error.message);
      res.status(500).json({ error: 'Failed to load blog navigation' });
    } finally {
      await client.end();
    }
  });

  // ─── Single published post by slug ─────────────────────────────────────
  router.get('/:slug', async (req, res) => {
    const client = await getClient();
    try {
      const result = await client.query(
        `SELECT id, slug, title, caption, excerpt, content_md, author, cover_image,
                tags, category, seo_description, read_time, published_at, created_at, updated_at
           FROM blog_posts
          WHERE slug = $1 AND status = 'published'`,
        [req.params.slug]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'Post not found' });
      }
      res.json({ post: result.rows[0] });
    } catch (error) {
      logger.error('❌ Blog post error:', error.message);
      res.status(500).json({ error: 'Failed to load blog post' });
    } finally {
      await client.end();
    }
  });

  return router;
}

module.exports = createBlogRoutes;

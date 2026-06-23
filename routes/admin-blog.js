/**
 * Admin Blog Routes  →  mounted at /api/admin/blog  (all require Admin JWT)
 *
 * GET    /api/admin/blog          — list ALL posts (draft/published/hidden)
 * GET    /api/admin/blog/:id      — single post (full body, any status)
 * POST   /api/admin/blog          — create a post
 * PUT    /api/admin/blog/:id      — update a post
 * PATCH  /api/admin/blog/:id/status — change status (draft|published|hidden)
 * DELETE /api/admin/blog/:id      — delete a post
 * POST   /api/admin/blog/upload   — upload an image to Cloudinary, returns { url }
 */
const express = require('express');
const multer = require('multer');
const { verifyAdmin } = require('../middleware/verifyAdmin');
const { uploadImageBuffer } = require('../services/upload-service');
const logger = require('../utils/logger');

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/svg+xml'];
    cb(allowed.includes(file.mimetype) ? null : new Error('Invalid image type'), allowed.includes(file.mimetype));
  },
});

const VALID_STATUSES = ['draft', 'published', 'hidden'];

function slugify(str) {
  return String(str || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 200) || `post-${Date.now()}`;
}

function estimateReadTime(markdown) {
  const words = String(markdown || '').trim().split(/\s+/).filter(Boolean).length;
  return Math.max(1, Math.round(words / 200));
}

async function ensureUniqueSlug(client, baseSlug, excludeId = null) {
  let slug = baseSlug;
  let n = 1;
  // eslint-disable-next-line no-constant-condition
  while (true) {
    const result = excludeId
      ? await client.query('SELECT 1 FROM blog_posts WHERE slug = $1 AND id <> $2', [slug, excludeId])
      : await client.query('SELECT 1 FROM blog_posts WHERE slug = $1', [slug]);
    if (result.rows.length === 0) return slug;
    n += 1;
    slug = `${baseSlug}-${n}`;
  }
}

function normalizeTags(tags) {
  if (Array.isArray(tags)) return tags.map((t) => String(t).trim()).filter(Boolean);
  if (typeof tags === 'string') return tags.split(',').map((t) => t.trim()).filter(Boolean);
  return [];
}

function createAdminBlogRoutes(getClient) {
  const router = express.Router();
  router.use(verifyAdmin);

  // ─── Image upload (cover + inline) ─────────────────────────────────────
  router.post('/upload', upload.single('image'), async (req, res) => {
    try {
      if (!req.file) return res.status(400).json({ error: 'No image provided' });
      const result = await uploadImageBuffer(req.file.buffer, { folder: 'moodscout/blog' });
      res.json({ url: result.url, publicId: result.publicId, width: result.width, height: result.height });
    } catch (error) {
      logger.error('❌ Blog image upload error:', error.message);
      res.status(500).json({ error: error.message || 'Image upload failed' });
    }
  });

  // ─── List all posts ────────────────────────────────────────────────────
  router.get('/', async (req, res) => {
    const client = await getClient();
    try {
      const result = await client.query(
        `SELECT id, slug, title, caption, excerpt, author, cover_image, tags, category,
                status, featured, read_time, created_at, updated_at, published_at
           FROM blog_posts
          ORDER BY updated_at DESC`
      );
      res.json({ posts: result.rows });
    } catch (error) {
      logger.error('❌ Admin blog list error:', error.message);
      res.status(500).json({ error: 'Failed to load posts' });
    } finally {
      await client.end();
    }
  });

  // ─── Single post (any status, full body) ───────────────────────────────
  router.get('/:id', async (req, res) => {
    const client = await getClient();
    try {
      const result = await client.query('SELECT * FROM blog_posts WHERE id = $1', [req.params.id]);
      if (result.rows.length === 0) return res.status(404).json({ error: 'Post not found' });
      res.json({ post: result.rows[0] });
    } catch (error) {
      logger.error('❌ Admin blog get error:', error.message);
      res.status(500).json({ error: 'Failed to load post' });
    } finally {
      await client.end();
    }
  });

  // ─── Create ────────────────────────────────────────────────────────────
  router.post('/', async (req, res) => {
    const client = await getClient();
    try {
      const b = req.body || {};
      if (!b.title || !b.title.trim()) return res.status(400).json({ error: 'Title is required' });

      const baseSlug = slugify(b.slug || b.title);
      const slug = await ensureUniqueSlug(client, baseSlug);
      const status = VALID_STATUSES.includes(b.status) ? b.status : 'draft';
      const contentMd = b.content_md || '';
      const tags = normalizeTags(b.tags);
      const readTime = estimateReadTime(contentMd);
      const publishedAt = status === 'published' ? new Date() : null;

      const result = await client.query(
        `INSERT INTO blog_posts
           (slug, title, caption, excerpt, content_md, author, cover_image, tags,
            category, status, featured, seo_description, read_time, published_at)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)
         RETURNING *`,
        [
          slug, b.title.trim(), b.caption || null, b.excerpt || null, contentMd,
          b.author || null, b.cover_image || null, tags, b.category || null,
          status, !!b.featured, b.seo_description || null, readTime, publishedAt,
        ]
      );
      logger.info(`✅ Blog post created: ${slug}`);
      res.status(201).json({ post: result.rows[0] });
    } catch (error) {
      logger.error('❌ Admin blog create error:', error.message);
      res.status(500).json({ error: 'Failed to create post' });
    } finally {
      await client.end();
    }
  });

  // ─── Update ────────────────────────────────────────────────────────────
  router.put('/:id', async (req, res) => {
    const client = await getClient();
    try {
      const id = req.params.id;
      const existing = await client.query('SELECT * FROM blog_posts WHERE id = $1', [id]);
      if (existing.rows.length === 0) return res.status(404).json({ error: 'Post not found' });
      const prev = existing.rows[0];
      const b = req.body || {};

      const title = (b.title && b.title.trim()) || prev.title;
      let slug = prev.slug;
      if (b.slug && b.slug.trim()) {
        slug = await ensureUniqueSlug(client, slugify(b.slug), id);
      } else if (b.title && slugify(b.title) !== prev.slug && b.regenerateSlug) {
        slug = await ensureUniqueSlug(client, slugify(b.title), id);
      }

      const status = VALID_STATUSES.includes(b.status) ? b.status : prev.status;
      const contentMd = b.content_md != null ? b.content_md : prev.content_md;
      const tags = b.tags != null ? normalizeTags(b.tags) : prev.tags;
      const readTime = estimateReadTime(contentMd);
      // Set published_at the first time it becomes published
      let publishedAt = prev.published_at;
      if (status === 'published' && !prev.published_at) publishedAt = new Date();

      const result = await client.query(
        `UPDATE blog_posts SET
            slug = $1, title = $2, caption = $3, excerpt = $4, content_md = $5,
            author = $6, cover_image = $7, tags = $8, category = $9, status = $10,
            featured = $11, seo_description = $12, read_time = $13, published_at = $14,
            updated_at = NOW()
          WHERE id = $15
          RETURNING *`,
        [
          slug, title,
          b.caption != null ? b.caption : prev.caption,
          b.excerpt != null ? b.excerpt : prev.excerpt,
          contentMd,
          b.author != null ? b.author : prev.author,
          b.cover_image != null ? b.cover_image : prev.cover_image,
          tags,
          b.category != null ? b.category : prev.category,
          status,
          b.featured != null ? !!b.featured : prev.featured,
          b.seo_description != null ? b.seo_description : prev.seo_description,
          readTime, publishedAt, id,
        ]
      );
      logger.info(`✅ Blog post updated: ${slug}`);
      res.json({ post: result.rows[0] });
    } catch (error) {
      logger.error('❌ Admin blog update error:', error.message);
      res.status(500).json({ error: 'Failed to update post' });
    } finally {
      await client.end();
    }
  });

  // ─── Change status ─────────────────────────────────────────────────────
  router.patch('/:id/status', async (req, res) => {
    const client = await getClient();
    try {
      const { status } = req.body || {};
      if (!VALID_STATUSES.includes(status)) {
        return res.status(400).json({ error: 'Invalid status' });
      }
      const existing = await client.query('SELECT published_at FROM blog_posts WHERE id = $1', [req.params.id]);
      if (existing.rows.length === 0) return res.status(404).json({ error: 'Post not found' });
      const publishedAt = status === 'published' && !existing.rows[0].published_at ? new Date() : existing.rows[0].published_at;

      const result = await client.query(
        `UPDATE blog_posts SET status = $1, published_at = $2, updated_at = NOW() WHERE id = $3 RETURNING *`,
        [status, publishedAt, req.params.id]
      );
      res.json({ post: result.rows[0] });
    } catch (error) {
      logger.error('❌ Admin blog status error:', error.message);
      res.status(500).json({ error: 'Failed to update status' });
    } finally {
      await client.end();
    }
  });

  // ─── Delete ────────────────────────────────────────────────────────────
  router.delete('/:id', async (req, res) => {
    const client = await getClient();
    try {
      const result = await client.query('DELETE FROM blog_posts WHERE id = $1 RETURNING id', [req.params.id]);
      if (result.rows.length === 0) return res.status(404).json({ error: 'Post not found' });
      logger.info(`✅ Blog post deleted: ${req.params.id}`);
      res.json({ success: true });
    } catch (error) {
      logger.error('❌ Admin blog delete error:', error.message);
      res.status(500).json({ error: 'Failed to delete post' });
    } finally {
      await client.end();
    }
  });

  return router;
}

module.exports = createAdminBlogRoutes;

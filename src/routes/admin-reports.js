/**
 * Admin Bug/Crash Report Routes  →  mounted at /api/admin/reports
 *
 * GET   /api/admin/reports        — list reports (filterable by status/type)
 * GET   /api/admin/reports/stats  — counts by status/type
 * PATCH /api/admin/reports/:id    — update status (open|resolved|ignored)
 * DELETE /api/admin/reports/:id   — delete a report
 */
import { Hono } from 'hono';
import { verifyAdmin  } from '../middleware/verifyAdmin.js';
import logger from '../utils/logger.js';

const VALID_STATUS = ['open', 'resolved', 'ignored'];


  const router = new Hono();
  router.use(verifyAdmin);

  router.get('/', async (c) => {
    const client = c.env.DB;
    try {
      const { status, type } = req.query;
      const where = [];
      const params = [];
      if (status && VALID_STATUS.includes(status)) { params.push(status); where.push(`status = $${params.length}`); }
      if (type && ['auto', 'user'].includes(type)) { params.push(type); where.push(`type = $${params.length}`); }
      const limit = Math.min(parseInt(c.req.query('limit')) || 100, 500);
      params.push(limit);
      const result = await client.query(
        `SELECT * FROM error_reports
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY created_at DESC
          LIMIT $${params.length}`,
        params
      );
      return c.json({ reports: result.rows });
    } catch (error) {
      logger.error('❌ Admin reports list error:', error.message);
      return c.json({ error: 'Failed to load reports' }, 500);
    } finally {
      
    }
  });

  router.get('/stats', async (c) => {
    const client = c.env.DB;
    try {
      const result = await client.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'open')::int AS open,
           COUNT(*) FILTER (WHERE type = 'user')::int AS user_reports,
           COUNT(*) FILTER (WHERE type = 'auto')::int AS auto_reports
         FROM error_reports`
      );
      return c.json(result.rows[0]);
    } catch (error) {
      logger.error('❌ Admin reports stats error:', error.message);
      return c.json({ error: 'Failed to load stats' }, 500);
    } finally {
      
    }
  });

  router.patch('/:id', async (c) => {
    const { status } = (await c.req.json().catch(()=>({}))) || {};
    if (!VALID_STATUS.includes(status)) return c.json({ error: 'Invalid status' }, 400);
    const client = c.env.DB;
    try {
      const result = await client.query(
        'UPDATE error_reports SET status = $1 WHERE id = $2 RETURNING *',
        [status, c.req.param('id')]
      );
      if (result.rows.length === 0) return c.json({ error: 'Report not found' }, 404);
      return c.json({ report: result.rows[0] });
    } catch (error) {
      logger.error('❌ Admin report update error:', error.message);
      return c.json({ error: 'Failed to update report' }, 500);
    } finally {
      
    }
  });

  router.delete('/:id', async (c) => {
    const client = c.env.DB;
    try {
      await client.query('DELETE FROM error_reports WHERE id = $1', [c.req.param('id')]);
      return c.json({ success: true });
    } catch (error) {
      logger.error('❌ Admin report delete error:', error.message);
      return c.json({ error: 'Failed to delete report' }, 500);
    } finally {
      
    }
  });

  export default router;



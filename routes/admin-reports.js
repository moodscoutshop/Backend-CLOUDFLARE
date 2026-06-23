/**
 * Admin Bug/Crash Report Routes  →  mounted at /api/admin/reports
 *
 * GET   /api/admin/reports        — list reports (filterable by status/type)
 * GET   /api/admin/reports/stats  — counts by status/type
 * PATCH /api/admin/reports/:id    — update status (open|resolved|ignored)
 * DELETE /api/admin/reports/:id   — delete a report
 */
const express = require('express');
const { verifyAdmin } = require('../middleware/verifyAdmin');
const logger = require('../utils/logger');

const VALID_STATUS = ['open', 'resolved', 'ignored'];

function createAdminReportRoutes(getClient) {
  const router = express.Router();
  router.use(verifyAdmin);

  router.get('/', async (req, res) => {
    const client = await getClient();
    try {
      const { status, type } = req.query;
      const where = [];
      const params = [];
      if (status && VALID_STATUS.includes(status)) { params.push(status); where.push(`status = $${params.length}`); }
      if (type && ['auto', 'user'].includes(type)) { params.push(type); where.push(`type = $${params.length}`); }
      const limit = Math.min(parseInt(req.query.limit) || 100, 500);
      params.push(limit);
      const result = await client.query(
        `SELECT * FROM error_reports
          ${where.length ? 'WHERE ' + where.join(' AND ') : ''}
          ORDER BY created_at DESC
          LIMIT $${params.length}`,
        params
      );
      res.json({ reports: result.rows });
    } catch (error) {
      logger.error('❌ Admin reports list error:', error.message);
      res.status(500).json({ error: 'Failed to load reports' });
    } finally {
      await client.end();
    }
  });

  router.get('/stats', async (req, res) => {
    const client = await getClient();
    try {
      const result = await client.query(
        `SELECT
           COUNT(*)::int AS total,
           COUNT(*) FILTER (WHERE status = 'open')::int AS open,
           COUNT(*) FILTER (WHERE type = 'user')::int AS user_reports,
           COUNT(*) FILTER (WHERE type = 'auto')::int AS auto_reports
         FROM error_reports`
      );
      res.json(result.rows[0]);
    } catch (error) {
      logger.error('❌ Admin reports stats error:', error.message);
      res.status(500).json({ error: 'Failed to load stats' });
    } finally {
      await client.end();
    }
  });

  router.patch('/:id', async (req, res) => {
    const { status } = req.body || {};
    if (!VALID_STATUS.includes(status)) return res.status(400).json({ error: 'Invalid status' });
    const client = await getClient();
    try {
      const result = await client.query(
        'UPDATE error_reports SET status = $1 WHERE id = $2 RETURNING *',
        [status, req.params.id]
      );
      if (result.rows.length === 0) return res.status(404).json({ error: 'Report not found' });
      res.json({ report: result.rows[0] });
    } catch (error) {
      logger.error('❌ Admin report update error:', error.message);
      res.status(500).json({ error: 'Failed to update report' });
    } finally {
      await client.end();
    }
  });

  router.delete('/:id', async (req, res) => {
    const client = await getClient();
    try {
      await client.query('DELETE FROM error_reports WHERE id = $1', [req.params.id]);
      res.json({ success: true });
    } catch (error) {
      logger.error('❌ Admin report delete error:', error.message);
      res.status(500).json({ error: 'Failed to delete report' });
    } finally {
      await client.end();
    }
  });

  return router;
}

module.exports = createAdminReportRoutes;

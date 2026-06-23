/**
 * Public Bug/Crash Report Route  →  mounted at /api/report
 *
 * POST /api/report  — accepts both automatic error payloads (from the frontend
 * error boundary / window error handlers) and user-submitted reports.
 *
 * Lightweight in-memory rate limiting protects the endpoint from spam.
 */
const express = require('express');
const logger = require('../utils/logger');

// Simple per-IP rate limiter: max REPORTS_PER_WINDOW per WINDOW_MS
const WINDOW_MS = 60 * 1000;
const REPORTS_PER_WINDOW = 10;
const hits = new Map();

function rateLimited(ip) {
  const now = Date.now();
  const entry = hits.get(ip) || { count: 0, start: now };
  if (now - entry.start > WINDOW_MS) {
    entry.count = 0;
    entry.start = now;
  }
  entry.count += 1;
  hits.set(ip, entry);
  return entry.count > REPORTS_PER_WINDOW;
}

function createReportRoutes(getClient) {
  const router = express.Router();

  router.post('/', async (req, res) => {
    const ip = req.headers['x-forwarded-for']?.split(',')[0]?.trim() || req.ip || 'unknown';
    if (rateLimited(ip)) {
      return res.status(429).json({ error: 'Too many reports. Please try again shortly.' });
    }

    const b = req.body || {};
    const type = b.type === 'user' ? 'user' : 'auto';
    const client = await getClient();
    try {
      await client.query(
        `INSERT INTO error_reports
           (type, source, severity, message, stack, url, user_agent, user_email, user_id, context)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
        [
          type,
          b.source || 'frontend',
          b.severity || (type === 'user' ? 'info' : 'error'),
          (b.message || '').toString().slice(0, 5000),
          (b.stack || '').toString().slice(0, 20000),
          (b.url || '').toString().slice(0, 1000),
          (req.headers['user-agent'] || '').toString().slice(0, 500),
          b.userEmail ? String(b.userEmail).slice(0, 255) : null,
          Number.isInteger(b.userId) ? b.userId : null,
          b.context && typeof b.context === 'object' ? b.context : {},
        ]
      );
      res.status(201).json({ success: true });
    } catch (error) {
      // Never let reporting failures cascade — log and return ok-ish.
      logger.error('❌ Failed to save error report:', error.message);
      res.status(200).json({ success: false });
    } finally {
      await client.end();
    }
  });

  return router;
}

module.exports = createReportRoutes;

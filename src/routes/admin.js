/**
 * Admin Dashboard Routes
 * 
 * GET  /api/admin/overview       — Dashboard stats (total users, searches, today's searches)
 * GET  /api/admin/users          — List all users
 * GET  /api/admin/users/:id/history — View user's search history
 * PUT  /api/admin/users/:id/role — Update user role
 * GET  /api/admin/analytics      — Keyword and search type analytics
 * POST /api/admin/cache/clear    — Clear server cache
 * GET  /api/admin/logs           — Basic logs viewer
 * 
 * Referral Management:
 * GET  /api/admin/applications          — List creator applications
 * PUT  /api/admin/applications/:id      — Approve/reject application
 * GET  /api/admin/transactions          — View ePN transactions
 * POST /api/admin/transactions/import   — Import transactions from ePN
 * GET  /api/admin/transactions/summary  — Transaction summary by referral code
 * GET  /api/admin/withdrawals           — List withdrawal requests
 * PUT  /api/admin/withdrawals/:id       — Process withdrawal
 * GET  /api/admin/settings              — Get system settings
 * PUT  /api/admin/settings              — Update system setting
 */
import { Hono } from 'hono';
import { verifyAdmin  } from '../middleware/verifyAdmin.js';
import * as referralService from '../services/referral-service.js';
import * as shopifyAffiliateService from '../services/shopify-affiliate-service.js';
import * as epnService from '../services/epn-service.js';
import dataCache from '../services/cache-service.js';

const router = new Hono();

// Simple in-memory log buffer for admin viewing
const LOG_BUFFER_SIZE = 200;
const logBuffer = [];

// Capture console.log to buffer
const originalLog = console.log;
const originalError = console.error;
const originalWarn = console.warn;

function captureLog(level, args) {
  const entry = {
    timestamp: new Date().toISOString(),
    level,
    message: args.map(a => typeof a === 'string' ? a : JSON.stringify(a)).join(' ')
  };
  logBuffer.push(entry);
  if (logBuffer.length > LOG_BUFFER_SIZE) logBuffer.shift();
}

console.log = (...args) => { captureLog('info', args); originalLog.apply(console, args); };
console.error = (...args) => { captureLog('error', args); originalError.apply(console, args); };
console.warn = (...args) => { captureLog('warn', args); originalWarn.apply(console, args); };

/**
 * Initialize admin routes
 */

  // ALL admin routes require admin verification
  router.use(verifyAdmin);

  // ─── Overview Stats ─────────────────────────────────────────────
  router.get('/overview', async (c) => {
    const client = c.env.DB;
    try {
      const [usersResult, searchesResult, todayResult] = await Promise.all([
        client.query('SELECT COUNT(*) as total FROM users'),
        client.query('SELECT COUNT(*) as total FROM searches'),
        client.query(`SELECT COUNT(*) as total FROM searches WHERE created_at >= CURRENT_DATE`),
      ]);

      return c.json({
        total_users: parseInt(usersResult.rows[0].total),
        total_searches: parseInt(searchesResult.rows[0].total),
        searches_today: parseInt(todayResult.rows[0].total),
      });
    } catch (error) {
      console.error('❌ Admin overview error:', error.message);
      return c.json({ error: 'Failed to get overview' }, 500);
    } finally {
      
    }
  });

  // ─── List Users ─────────────────────────────────────────────────
  router.get('/users', async (c) => {
    const client = c.env.DB;
    try {
      const limit = parseInt(c.req.query('limit')) || 50;
      const offset = parseInt(c.req.query('offset')) || 0;

      const result = await client.query(
        `SELECT u.id, u.firebase_uid, u.email, u.display_name, u.photo_url,
                u.created_at, u.last_login, u.role,
                COUNT(s.id) as search_count
         FROM users u
         LEFT JOIN searches s ON s.user_id = u.id
         GROUP BY u.id
         ORDER BY u.last_login DESC NULLS LAST
         LIMIT $1 OFFSET $2`,
        [limit, offset]
      );

      const countResult = await client.query('SELECT COUNT(*) as total FROM users');

      return c.json({
        users: result.rows,
        total: parseInt(countResult.rows[0].total),
        limit,
        offset
      });
    } catch (error) {
      console.error('❌ Admin users error:', error.message);
      return c.json({ error: 'Failed to list users' }, 500);
    } finally {
      
    }
  });

  // ─── User Search History ────────────────────────────────────────
  router.get('/users/:id/history', async (c) => {
    const client = c.env.DB;
    try {
      const userId = c.req.param('id');
      const limit = parseInt(c.req.query('limit')) || 50;
      const offset = parseInt(c.req.query('offset')) || 0;

      const result = await client.query(
        `SELECT id, search_type, title, search_payload, created_at
         FROM searches
         WHERE user_id = $1
         ORDER BY created_at DESC
         LIMIT $2 OFFSET $3`,
        [userId, limit, offset]
      );

      return c.json({ searches: result.rows });
    } catch (error) {
      console.error('❌ Admin user history error:', error.message);
      return c.json({ error: 'Failed to get user history' }, 500);
    } finally {
      
    }
  });

  // ─── Analytics ──────────────────────────────────────────────────
  router.get('/analytics', async (c) => {
    const client = c.env.DB;
    try {
      // Search type distribution
      const typeResult = await client.query(
        `SELECT search_type, COUNT(*) as count
         FROM searches
         GROUP BY search_type
         ORDER BY count DESC`
      );

      // Most used keywords (from JSONB search_payload)
      const keywordResult = await client.query(
        `SELECT keyword, COUNT(*) as count
         FROM (
           SELECT jsonb_array_elements_text(
             CASE 
               WHEN search_payload ? 'keywords' THEN search_payload->'keywords'
               ELSE '[]'::jsonb
             END
           ) as keyword
           FROM searches
           WHERE search_payload ? 'keywords'
         ) sub
         GROUP BY keyword
         ORDER BY count DESC
         LIMIT 20`
      );

      // Searches per day (last 30 days)
      const dailyResult = await client.query(
        `SELECT DATE(created_at) as date, COUNT(*) as count
         FROM searches
         WHERE created_at >= CURRENT_DATE - INTERVAL '30 days'
         GROUP BY DATE(created_at)
         ORDER BY date DESC`
      );

      return c.json({
        search_types: typeResult.rows,
        top_keywords: keywordResult.rows,
        daily_searches: dailyResult.rows,
      });
    } catch (error) {
      console.error('❌ Admin analytics error:', error.message);
      return c.json({ error: 'Failed to get analytics' }, 500);
    } finally {
      
    }
  });

  // ─── Clear Cache ────────────────────────────────────────────────
  router.post('/cache/clear', async (c) => {
    console.log('🧹 Admin triggered cache clear — refreshing data cache');
    try {
      await dataCache.warmup();
      return c.json({ cleared: true, message: 'Data cache refreshed from database' });
    } catch (err) {
      return c.json({ cleared: false, message: 'Cache warmup failed: ' + err.message });
    }
  });

  // ─── Logs Viewer ────────────────────────────────────────────────
  router.get('/logs', async (c) => {
    const limit = parseInt(c.req.query('limit')) || 100;
    const level = c.req.query('level'); // optional filter: info, warn, error

    let logs = [...logBuffer];
    if (level) {
      logs = logs.filter(l => l.level === level);
    }

    return c.json({
      logs: logs.slice(-limit),
      total: logs.length
    });
  });


  // ═══════════════════════════════════════════════════════════════
  // REFERRAL SYSTEM — ADMIN ENDPOINTS
  // ═══════════════════════════════════════════════════════════════

  // ─── Update User Role ──────────────────────────────────────────
  router.put('/users/:id/role', async (c) => {
    const client = c.env.DB;
    try {
      const { role } = (await c.req.json().catch(()=>({})));
      if (!['user', 'creator', 'admin'].includes(role)) {
        return c.json({ error: 'Invalid role. Must be user, creator, or admin.' }, 400);
      }

      const result = await client.query(
        'UPDATE users SET role = $1 WHERE id = $2 RETURNING id, role, display_name, email',
        [role, c.req.param('id')]
      );

      if (result.rows.length === 0) {
        return c.json({ error: 'User not found' }, 404);
      }

      return c.json({ success: true, user: result.rows[0] });
    } catch (error) {
      console.error('❌ Update role error:', error.message);
      return c.json({ error: 'Failed to update role' }, 500);
    } finally {
      
    }
  });

  // ─── Creator Applications ──────────────────────────────────────
  router.get('/applications', async (c) => {
    const client = c.env.DB;
    try {
      const status = c.req.query('status') || null;
      const limit = parseInt(c.req.query('limit')) || 50;
      const offset = parseInt(c.req.query('offset')) || 0;

      const result = await referralService.listApplications(client, { status, limit, offset });
      return c.json(result);
    } catch (error) {
      console.error('❌ List applications error:', error.message);
      return c.json({ error: 'Failed to list applications' }, 500);
    } finally {
      
    }
  });

  router.put('/applications/:id', async (c) => {
    const client = c.env.DB;
    try {
      const { status, adminNotes } = (await c.req.json().catch(()=>({})));
      const result = await referralService.reviewApplication(client, {
        applicationId: parseInt(c.req.param('id')),
        status,
        adminNotes,
        adminUsername: c.get('admin')?.username || 'admin',
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Review application error:', error.message);
      return c.json({ error: error.message }, 400);
    } finally {
      
    }
  });

  // ─── ePN Transactions ──────────────────────────────────────────
  router.get('/transactions', async (c) => {
    const client = c.env.DB;
    try {
      const limit = parseInt(c.req.query('limit')) || 50;
      const offset = parseInt(c.req.query('offset')) || 0;
      const customId = c.req.query('customId') || null;

      const result = await epnService.getRawTransactions(client, { limit, offset, customId });
      return c.json(result);
    } catch (error) {
      console.error('❌ Get transactions error:', error.message);
      return c.json({ error: 'Failed to get transactions' }, 500);
    } finally {
      
    }
  });

  router.post('/transactions/import', async (c) => {
    const client = c.env.DB;
    try {
      const { startDate, endDate } = (await c.req.json().catch(()=>({})));

      // Dates are now optional — epn-service auto-defaults to last 30 days
      const result = await epnService.importTransactions(client, {
        startDate: startDate || undefined,
        endDate: endDate || undefined,
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Import transactions error:', error.message);
      return c.json({ error: error.message }, 500);
    } finally {
      
    }
  });

  router.get('/transactions/summary', async (c) => {
    const client = c.env.DB;
    try {
      const { startDate, endDate } = req.query;
      const summary = await epnService.getTransactionSummary(client, { startDate, endDate });
      return c.json({ summary });
    } catch (error) {
      console.error('❌ Transaction summary error:', error.message);
      return c.json({ error: 'Failed to get transaction summary' }, 500);
    } finally {
      
    }
  });

  // ─── ePN Diagnostics ──────────────────────────────────────────
  router.get('/epn/reports', async (c) => {
    try {
      const reports = await epnService.listAvailableReports();
      return c.json({ reports, count: reports.length });
    } catch (error) {
      console.error('❌ List ePN reports error:', error.message);
      return c.json({ error: error.message }, 500);
    }
  });

  // ─── Withdrawal Requests ───────────────────────────────────────
  router.get('/withdrawals', async (c) => {
    const client = c.env.DB;
    try {
      const status = c.req.query('status') || null;
      const withdrawals = await referralService.listWithdrawals(client, { status });

      // Enrich with user info
      for (const wr of withdrawals) {
        const userResult = await client.query(
          'SELECT display_name, email FROM users WHERE id = $1',
          [wr.creator_user_id]
        );
        if (userResult.rows[0]) {
          wr.creator_name = userResult.rows[0].display_name;
          wr.creator_email = userResult.rows[0].email;
        }
      }

      return c.json({ withdrawals });
    } catch (error) {
      console.error('❌ List withdrawals error:', error.message);
      return c.json({ error: 'Failed to list withdrawals' }, 500);
    } finally {
      
    }
  });

  // Update user's withdrawal approval mode ('default', 'auto', 'manual')
  router.put('/users/:id/withdrawal-mode', async (c) => {
    const client = c.env.DB;
    try {
      const { mode } = (await c.req.json().catch(()=>({})));
      const result = await referralService.updateUserWithdrawalMode(client, {
        userId: parseInt(c.req.param('id')),
        mode,
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Update user withdrawal mode error:', error.message);
      return c.json({ error: error.message }, 400);
    } finally {
      
    }
  });

  // Individual withdrawal approval / payment
  router.put('/withdrawals/:id', async (c) => {
    const client = c.env.DB;
    try {
      const { status, adminNotes, paymentReference } = (await c.req.json().catch(()=>({})));
      const result = await referralService.processWithdrawal(client, {
        withdrawalId: parseInt(c.req.param('id')),
        status,
        adminNotes,
        adminUsername: c.get('admin')?.username || 'admin',
        paymentReference,
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Process withdrawal error:', error.message);
      return c.json({ error: error.message }, 400);
    } finally {
      
    }
  });

  // Batch approve ALL pending withdrawal requests via Stripe
  router.post('/withdrawals/approve-all', async (c) => {
    const client = c.env.DB;
    try {
      const { withdrawalIds, adminNotes } = (await c.req.json().catch(()=>({})));
      const result = await referralService.processBatchWithdrawals(client, {
        withdrawalIds,
        adminUsername: c.get('admin')?.username || 'admin',
        adminNotes: adminNotes || 'Batch approved by admin',
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Approve all withdrawals error:', error.message);
      return c.json({ error: 'Failed to batch approve withdrawals' }, 500);
    } finally {
      
    }
  });

  // Shopify developer affiliate withdrawals are a separate payout program and table.
  router.get('/developer-withdrawals', async (c) => {
    const client = c.env.DB;
    try {
      const withdrawals = await shopifyAffiliateService.listDeveloperWithdrawals(client, { status: c.req.query('status') || null });
      return c.json({ withdrawals });
    } catch (error) {
      console.error('List Shopify developer withdrawals error:', error.message);
      return c.json({ error: 'Failed to list Shopify developer withdrawals.' }, 500);
    } finally {
      
    }
  });

  router.put('/developer-withdrawals/:id', async (c) => {
    const client = c.env.DB;
    try {
      const { status, adminNotes, paymentReference } = (await c.req.json().catch(()=>({})));
      const result = await shopifyAffiliateService.processDeveloperWithdrawal(client, {
        withdrawalId: Number.parseInt(c.req.param('id'), 10), status, adminNotes,
        adminUsername: c.get('admin')?.username || 'admin', paymentReference,
      });
      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('Process Shopify developer withdrawal error:', error.message);
      return c.json({ error: error.message }, 400);
    } finally {
      
    }
  });


  // ─── System Settings ───────────────────────────────────────────
  router.get('/settings', async (c) => {
    const client = c.env.DB;
    try {
      const settings = await referralService.getSystemSettings(client);
      return c.json({ settings });
    } catch (error) {
      console.error('❌ Get settings error:', error.message);
      return c.json({ error: 'Failed to get settings' }, 500);
    } finally {
      
    }
  });

  router.put('/settings', async (c) => {
    const client = c.env.DB;
    try {
      const { key, value } = (await c.req.json().catch(()=>({})));
      if (!key || value === undefined) {
        return c.json({ error: 'key and value are required' }, 400);
      }
      const result = await referralService.updateSystemSetting(client, {
        key,
        value: String(value),
        adminUsername: c.get('admin')?.username || 'admin',
      });
      // Sync the updated setting into cache
      dataCache.updateSetting(key, String(value));
      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Update setting error:', error.message);
      return c.json({ error: 'Failed to update setting' }, 500);
    } finally {
      
    }
  });

  // ─── Referral Overview Stats ───────────────────────────────────
  router.get('/referral-overview', async (c) => {
    const client = c.env.DB;
    try {
      const [
        creatorsResult,
        pendingAppsResult,
        pendingWithdrawalsResult,
        totalCommissionsResult,
      ] = await Promise.all([
        client.query("SELECT COUNT(*) as total FROM users WHERE role = 'creator'"),
        client.query("SELECT COUNT(*) as total FROM creator_applications WHERE status = 'pending'"),
        client.query("SELECT COUNT(*) as total FROM withdrawal_requests WHERE status = 'pending'"),
        client.query('SELECT COALESCE(SUM(commission_amount), 0) as total FROM commission_ledger'),
      ]);

      return c.json({
        total_creators: parseInt(creatorsResult.rows[0].total),
        pending_applications: parseInt(pendingAppsResult.rows[0].total),
        pending_withdrawals: parseInt(pendingWithdrawalsResult.rows[0].total),
        total_commissions_paid: parseFloat(totalCommissionsResult.rows[0].total),
      });
    } catch (error) {
      console.error('❌ Referral overview error:', error.message);
      return c.json({ error: 'Failed to get referral overview' }, 500);
    } finally {
      
    }
  });

  // ─── Influencers List ──────────────────────────────────────────
  router.get('/influencers', async (c) => {
    const client = c.env.DB;
    try {
      const influencers = await referralService.listInfluencers(client);
      return c.json({ influencers });
    } catch (error) {
      console.error('❌ List influencers error:', error.message);
      return c.json({ error: 'Failed to list influencers' }, 500);
    } finally {
      
    }
  });

  export default router;



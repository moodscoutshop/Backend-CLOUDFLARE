/**
 * Referral Routes — User-facing referral system endpoints
 * 
 * POST /api/referral/settings          — Get or create referral settings
 * PUT  /api/referral/settings          — Update referral code
 * POST /api/referral/modal-seen        — Mark first-time modal as seen
 * POST /api/referral/migrate           — Migrate guest settings to logged-in user
 * GET  /api/referral/verify/:code      — Verify a referral code
 * 
 * Creator endpoints (require logged-in user with 'creator' role):
 * GET    /api/referral/creator/code       — Get own referral code
 * PUT    /api/referral/creator/code       — Set/update own referral code
 * GET    /api/referral/creator/earnings   — Get earnings summary
 * POST   /api/referral/creator/withdraw   — Request withdrawal
 * GET    /api/referral/creator/withdrawals — List withdrawal history
 * 
 * Application endpoints (require logged-in user):
 * POST /api/referral/apply              — Submit creator application
 * GET  /api/referral/applications       — Get own applications
 * 
 * Notification endpoints:
 * GET  /api/referral/notifications      — Get notifications
 * POST /api/referral/notifications/read — Mark notifications read
 */
const express = require('express');
const { verifyFirebaseUser, requireFirebaseUser } = require('../middleware/verifyFirebaseUser');
const referralService = require('../services/referral-service');
const dataCache = require('../services/cache-service');

const router = express.Router();

function createReferralRoutes(getClient) {

  // ═══════════════════════════════════════════════════════════════
  // REFERRAL SETTINGS (all users — logged in or guest)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Get referral settings.
   * Body: { cookieUserId? }
   * If logged in, uses user_id. Otherwise uses cookieUserId.
   */
  router.post('/settings', verifyFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const { cookieUserId } = req.body;

      let userId = null;
      if (req.user) {
        // Look up DB user id from Firebase UID
        const userResult = await client.query(
          'SELECT id FROM users WHERE firebase_uid = $1',
          [req.user.uid]
        );
        userId = userResult.rows[0]?.id;
      }

      const settings = await referralService.getReferralSettings(client, {
        userId,
        cookieUserId: userId ? null : cookieUserId,
      });

      res.json({ settings });
    } catch (error) {
      console.error('❌ Get referral settings error:', error.message);
      res.status(500).json({ error: 'Failed to get referral settings' });
    } finally {
      await client.end();
    }
  });

  /**
   * Update referral code.
   * Body: { referralCode, cookieUserId? }
   */
  router.put('/settings', verifyFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const { referralCode, cookieUserId } = req.body;

      let userId = null;
      if (req.user) {
        const userResult = await client.query(
          'SELECT id FROM users WHERE firebase_uid = $1',
          [req.user.uid]
        );
        userId = userResult.rows[0]?.id;
      }

      const result = await referralService.setReferralCode(client, {
        userId,
        cookieUserId: userId ? null : cookieUserId,
        referralCode,
      });

      res.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Set referral code error:', error.message);
      res.status(500).json({ error: 'Failed to set referral code' });
    } finally {
      await client.end();
    }
  });

  /**
   * Mark first-time referral modal as seen.
   * Body: { cookieUserId? }
   * Responds immediately; DB write happens asynchronously.
   */
  router.post('/modal-seen', verifyFirebaseUser, async (req, res) => {
    try {
      const { cookieUserId } = req.body;

      // Respond immediately — non-critical write
      res.json({ success: true });

      // Async DB write (fire-and-forget)
      dataCache.asyncWrite(async (pool) => {
        let userId = null;
        if (req.user) {
          const userResult = await pool.query(
            'SELECT id FROM users WHERE firebase_uid = $1',
            [req.user.uid]
          );
          userId = userResult.rows[0]?.id;
        }
        const client = await pool.connect();
        try {
          await referralService.markModalSeen(client, {
            userId,
            cookieUserId: userId ? null : cookieUserId,
          });
        } finally {
          client.release();
        }
      });
    } catch (error) {
      console.error('❌ Mark modal seen error:', error.message);
      if (!res.headersSent) {
        res.status(500).json({ error: 'Failed to mark modal seen' });
      }
    }
  });

  /**
   * Migrate guest settings when user logs in.
   * Body: { cookieUserId }
   */
  router.post('/migrate', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const { cookieUserId } = req.body;

      const userResult = await client.query(
        'SELECT id FROM users WHERE firebase_uid = $1',
        [req.user.uid]
      );
      const userId = userResult.rows[0]?.id;

      if (userId && cookieUserId) {
        await referralService.migrateGuestSettings(client, { userId, cookieUserId });
      }

      res.json({ success: true });
    } catch (error) {
      console.error('❌ Migrate referral settings error:', error.message);
      res.status(500).json({ error: 'Failed to migrate settings' });
    } finally {
      await client.end();
    }
  });

  /**
   * Verify a referral code exists and is active.
   * Served from in-memory cache — zero database queries.
   * Falls back to DB if cache is not ready yet.
   */
  router.get('/verify/:code', async (req, res) => {
    try {
      // Try cache first (instant, no DB)
      if (dataCache.isReady) {
        const result = dataCache.verifyCode(req.params.code);
        return res.json(result);
      }

      // Fallback to DB if cache not warmed yet
      const client = await getClient();
      try {
        const result = await referralService.verifyReferralCode(client, req.params.code);
        res.json(result);
      } finally {
        await client.end();
      }
    } catch (error) {
      console.error('❌ Verify referral code error:', error.message);
      res.status(500).json({ error: 'Failed to verify referral code' });
    }
  });


  // ═══════════════════════════════════════════════════════════════
  // CREATOR APPLICATION
  // ═══════════════════════════════════════════════════════════════

  /**
   * Submit a creator application.
   */
  router.post('/apply', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const { fullName, email, socialLinks, audienceSize, reason } = req.body;

      if (!fullName || !email || !reason) {
        return res.status(400).json({ error: 'Full name, email, and reason are required.' });
      }

      const userResult = await client.query(
        'SELECT id, role FROM users WHERE firebase_uid = $1',
        [req.user.uid]
      );
      const user = userResult.rows[0];
      if (!user) return res.status(404).json({ error: 'User not found' });

      if (user.role === 'creator') {
        return res.status(400).json({ error: 'You are already a creator.' });
      }

      const application = await referralService.submitCreatorApplication(client, {
        userId: user.id,
        fullName,
        email,
        socialLinks,
        audienceSize,
        reason,
      });

      res.json({ success: true, application });
    } catch (error) {
      console.error('❌ Creator application error:', error.message);
      res.status(400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  /**
   * Get own applications.
   */
  router.get('/applications', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const userResult = await client.query(
        'SELECT id FROM users WHERE firebase_uid = $1',
        [req.user.uid]
      );
      const userId = userResult.rows[0]?.id;
      if (!userId) return res.status(404).json({ error: 'User not found' });

      const applications = await referralService.getUserApplications(client, userId);
      res.json({ applications });
    } catch (error) {
      console.error('❌ Get applications error:', error.message);
      res.status(500).json({ error: 'Failed to get applications' });
    } finally {
      await client.end();
    }
  });


  // ═══════════════════════════════════════════════════════════════
  // CREATOR FEATURES (require creator role)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Middleware: require 'creator' role
   */
  const requireCreator = async (req, res, next) => {
    const client = await getClient();
    try {
      const userResult = await client.query(
        'SELECT id, role FROM users WHERE firebase_uid = $1',
        [req.user.uid]
      );
      const user = userResult.rows[0];
      if (!user || (user.role !== 'creator' && user.role !== 'admin')) {
        return res.status(403).json({ error: 'Creator access required' });
      }
      req.dbUser = user;
      next();
    } catch (error) {
      res.status(500).json({ error: 'Authorization check failed' });
    } finally {
      await client.end();
    }
  };

  /**
   * Get creator's referral code.
   */
  router.get('/creator/code', requireFirebaseUser, requireCreator, async (req, res) => {
    const client = await getClient();
    try {
      const code = await referralService.getCreatorReferralCode(client, req.dbUser.id);
      res.json({ code });
    } catch (error) {
      console.error('❌ Get creator code error:', error.message);
      res.status(500).json({ error: 'Failed to get creator code' });
    } finally {
      await client.end();
    }
  });

  /**
   * Set/update creator's referral code.
   */
  router.put('/creator/code', requireFirebaseUser, requireCreator, async (req, res) => {
    const client = await getClient();
    try {
      const { referralCode } = req.body;
      const result = await referralService.setCreatorReferralCode(client, {
        userId: req.dbUser.id,
        referralCode,
      });

      // Update the cache so future verifyCode calls see it instantly
      const userResult = await client.query(
        'SELECT display_name, email FROM users WHERE id = $1',
        [req.dbUser.id]
      );
      const u = userResult.rows[0];
      if (u) {
        dataCache.setCreatorCode(result.referral_code, {
          userId: req.dbUser.id,
          displayName: u.display_name,
          email: u.email,
          isActive: true,
        });
      }

      res.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Set creator code error:', error.message);
      res.status(400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  /**
   * Get creator earnings summary.
   */
  router.get('/creator/earnings', requireFirebaseUser, requireCreator, async (req, res) => {
    const client = await getClient();
    try {
      // Process any new commissions first
      await referralService.processCommissions(client, req.dbUser.id);
      const earnings = await referralService.getCreatorEarnings(client, req.dbUser.id);
      res.json({ earnings });
    } catch (error) {
      console.error('❌ Get earnings error:', error.message);
      res.status(500).json({ error: 'Failed to get earnings' });
    } finally {
      await client.end();
    }
  });
  /**
   * Get creator earnings chart data.
   * Query params: granularity ('daily'|'monthly'), startDate (ISO), endDate (ISO)
   */
  router.get('/creator/chart', requireFirebaseUser, requireCreator, async (req, res) => {
    const client = await getClient();
    try {
      const { granularity = 'monthly', startDate, endDate } = req.query;
      const chartData = await referralService.getCreatorChartData(client, req.dbUser.id, {
        granularity,
        startDate: startDate || undefined,
        endDate:   endDate   || undefined,
      });
      res.json({ chartData });
    } catch (error) {
      console.error('\u274c Get chart data error:', error.message);
      res.status(500).json({ error: 'Failed to get chart data' });
    } finally {
      await client.end();
    }
  });
  /**
   * Request withdrawal.
   */
  router.post('/creator/withdraw', requireFirebaseUser, requireCreator, async (req, res) => {
    const client = await getClient();
    try {
      const { amount } = req.body;
      if (!amount || amount <= 0) {
        return res.status(400).json({ error: 'Valid amount is required' });
      }
      const withdrawal = await referralService.requestWithdrawal(client, {
        creatorUserId: req.dbUser.id,
        amount: parseFloat(amount),
      });
      res.json({ success: true, withdrawal });
    } catch (error) {
      console.error('❌ Withdrawal request error:', error.message);
      res.status(400).json({ error: error.message });
    } finally {
      await client.end();
    }
  });

  /**
   * Get withdrawal history.
   */
  router.get('/creator/withdrawals', requireFirebaseUser, requireCreator, async (req, res) => {
    const client = await getClient();
    try {
      const withdrawals = await referralService.listWithdrawals(client, {
        creatorUserId: req.dbUser.id,
      });
      res.json({ withdrawals });
    } catch (error) {
      console.error('❌ List withdrawals error:', error.message);
      res.status(500).json({ error: 'Failed to list withdrawals' });
    } finally {
      await client.end();
    }
  });


  // ═══════════════════════════════════════════════════════════════
  // NOTIFICATIONS
  // ═══════════════════════════════════════════════════════════════

  router.get('/notifications', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const userResult = await client.query(
        'SELECT id FROM users WHERE firebase_uid = $1',
        [req.user.uid]
      );
      const userId = userResult.rows[0]?.id;
      if (!userId) return res.status(404).json({ error: 'User not found' });

      const unreadOnly = req.query.unread === 'true';
      const result = await referralService.getNotifications(client, userId, { unreadOnly });
      res.json(result);
    } catch (error) {
      console.error('❌ Get notifications error:', error.message);
      res.status(500).json({ error: 'Failed to get notifications' });
    } finally {
      await client.end();
    }
  });

  router.post('/notifications/read', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const userResult = await client.query(
        'SELECT id FROM users WHERE firebase_uid = $1',
        [req.user.uid]
      );
      const userId = userResult.rows[0]?.id;
      if (!userId) return res.status(404).json({ error: 'User not found' });

      const { notificationIds } = req.body;
      await referralService.markNotificationsRead(client, userId, notificationIds);
      res.json({ success: true });
    } catch (error) {
      console.error('❌ Mark notifications read error:', error.message);
      res.status(500).json({ error: 'Failed to mark notifications read' });
    } finally {
      await client.end();
    }
  });

  /**
   * Get user's role and profile info (for frontend to know creator status).
   */
  router.get('/profile', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const userResult = await client.query(
        'SELECT id, role, display_name, email FROM users WHERE firebase_uid = $1',
        [req.user.uid]
      );
      const user = userResult.rows[0];
      if (!user) return res.status(404).json({ error: 'User not found' });

      // If creator, include referral code info
      let creatorCode = null;
      if (user.role === 'creator') {
        creatorCode = await referralService.getCreatorReferralCode(client, user.id);
      }

      // Use cached system settings when available (no extra DB query)
      let cooldownDays = 90;
      if (dataCache.isReady) {
        cooldownDays = parseInt(dataCache.getSetting('referral_code_cooldown_days')) || 90;
      } else {
        const systemSettings = await referralService.getSystemSettings(client);
        cooldownDays = parseInt(systemSettings.referral_code_cooldown_days?.value) || 90;
      }

      res.json({
        user: {
          id: user.id,
          role: user.role,
          display_name: user.display_name,
          email: user.email,
        },
        creatorCode,
        cooldownDays,
      });
    } catch (error) {
      console.error('❌ Get profile error:', error.message);
      res.status(500).json({ error: 'Failed to get profile' });
    } finally {
      await client.end();
    }
  });

  return router;
}

module.exports = createReferralRoutes;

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
import { Hono } from 'hono';
import { verifyFirebaseUser, requireFirebaseUser  } from '../middleware/verifyFirebaseUser.js';
import * as referralService from '../services/referral-service.js';
import dataCache from '../services/cache-service.js';
import * as stripeService from '../services/stripe-service.js';

const router = new Hono();
const isValidConnectAccountId = (value) => typeof value === 'string' && /^acct_[A-Za-z0-9]+$/.test(value.trim());


  // ═══════════════════════════════════════════════════════════════
  // REFERRAL SETTINGS (all users — logged in or guest)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Get referral settings.
   * Body: { cookieUserId? }
   * If logged in, uses user_id. Otherwise uses cookieUserId.
   */
  router.post('/settings', verifyFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const { cookieUserId } = (await c.req.json().catch(()=>({})));

      let userId = null;
      if (c.get('user')) {
        // Look up DB user id from Firebase UID
        const userResult = await client.query(
          'SELECT id FROM users WHERE firebase_uid = $1',
          [c.get('user').uid]
        );
        userId = userResult.rows[0]?.id;
      }

      const settings = await referralService.getReferralSettings(client, {
        userId,
        cookieUserId: userId ? null : cookieUserId,
      });

      return c.json({ settings });
    } catch (error) {
      console.error('❌ Get referral settings error:', error.message);
      return c.json({ error: 'Failed to get referral settings' }, 500);
    } finally {
      
    }
  });

  /**
   * Update referral code.
   * Body: { referralCode, cookieUserId? }
   */
  router.put('/settings', verifyFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const { referralCode, cookieUserId } = (await c.req.json().catch(()=>({})));

      let userId = null;
      if (c.get('user')) {
        const userResult = await client.query(
          'SELECT id FROM users WHERE firebase_uid = $1',
          [c.get('user').uid]
        );
        userId = userResult.rows[0]?.id;
      }

      const result = await referralService.setReferralCode(client, {
        userId,
        cookieUserId: userId ? null : cookieUserId,
        referralCode,
      });

      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Set referral code error:', error.message);
      return c.json({ error: 'Failed to set referral code' }, 500);
    } finally {
      
    }
  });

  /**
   * Mark first-time referral modal as seen.
   * Body: { cookieUserId? }
   * Responds immediately; DB write happens asynchronously.
   */
  router.post('/modal-seen', verifyFirebaseUser, async (c) => {
    try {
      const { cookieUserId } = (await c.req.json().catch(()=>({})));

      // Respond immediately — non-critical write
      return c.json({ success: true });

      // Async DB write (fire-and-forget)
      dataCache.asyncWrite(async (pool) => {
        let userId = null;
        if (c.get('user')) {
          const userResult = await pool.query(
            'SELECT id FROM users WHERE firebase_uid = $1',
            [c.get('user').uid]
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
      return c.json({ error: 'Failed to mark modal seen' }, 500);
      }
    }
  });

  /**
   * Migrate guest settings when user logs in.
   * Body: { cookieUserId }
   */
  router.post('/migrate', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const { cookieUserId } = (await c.req.json().catch(()=>({})));

      const userResult = await client.query(
        'SELECT id FROM users WHERE firebase_uid = $1',
        [c.get('user').uid]
      );
      const userId = userResult.rows[0]?.id;

      if (userId && cookieUserId) {
        await referralService.migrateGuestSettings(client, { userId, cookieUserId });
      }

      return c.json({ success: true });
    } catch (error) {
      console.error('❌ Migrate referral settings error:', error.message);
      return c.json({ error: 'Failed to migrate settings' }, 500);
    } finally {
      
    }
  });

  /**
   * Verify a referral code exists and is active.
   * Served from in-memory cache — zero database queries.
   * Falls back to DB if cache is not ready yet.
   */
  router.get('/verify/:code', async (c) => {
    try {
      // Try cache first (instant, no DB)
      if (dataCache.isReady) {
        const result = dataCache.verifyCode(c.req.param('code'));
        return c.json(result);
      }

      // Fallback to DB if cache not warmed yet
      const client = c.env.DB;
      try {
        const result = await referralService.verifyReferralCode(client, c.req.param('code'));
      return c.json(result);
      } finally {
        
      }
    } catch (error) {
      console.error('❌ Verify referral code error:', error.message);
      return c.json({ error: 'Failed to verify referral code' }, 500);
    }
  });


  // ═══════════════════════════════════════════════════════════════
  // CREATOR APPLICATION
  // ═══════════════════════════════════════════════════════════════

  /**
   * Submit a creator application.
   */
  router.post('/apply', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const { fullName, email, socialLinks, audienceSize, reason } = (await c.req.json().catch(()=>({})));

      if (!fullName || !email || !reason) {
        return c.json({ error: 'Full name, email, and reason are required.' }, 400);
      }

      const userResult = await client.query(
        'SELECT id, role FROM users WHERE firebase_uid = $1',
        [c.get('user').uid]
      );
      const user = userResult.rows[0];
      if (!user) return c.json({ error: 'User not found' }, 404);

      if (user.role === 'creator') {
        return c.json({ error: 'You are already a creator.' }, 400);
      }

      const application = await referralService.submitCreatorApplication(client, {
        userId: user.id,
        fullName,
        email,
        socialLinks,
        audienceSize,
        reason,
      });

      return c.json({ success: true, application });
    } catch (error) {
      console.error('❌ Creator application error:', error.message);
      return c.json({ error: error.message, code: error.code }, 400);
    } finally {
      
    }
  });

  /**
   * Get own applications.
   */
  router.get('/applications', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const userResult = await client.query(
        'SELECT id FROM users WHERE firebase_uid = $1',
        [c.get('user').uid]
      );
      const userId = userResult.rows[0]?.id;
      if (!userId) return c.json({ error: 'User not found' }, 404);

      const applications = await referralService.getUserApplications(client, userId);
      return c.json({ applications });
    } catch (error) {
      console.error('❌ Get applications error:', error.message);
      return c.json({ error: 'Failed to get applications' }, 500);
    } finally {
      
    }
  });


  // ═══════════════════════════════════════════════════════════════
  // CREATOR FEATURES (require creator role)
  // ═══════════════════════════════════════════════════════════════

  /**
   * Middleware: require 'creator' role
   */
  const requireCreator = async (req, res, next) => {
    const client = c.env.DB;
    try {
      const userResult = await client.query(
        'SELECT id, role FROM users WHERE firebase_uid = $1',
        [c.get('user').uid]
      );
      const user = userResult.rows[0];
      if (!user || (user.role !== 'creator' && user.role !== 'admin')) {
        return c.json({ error: 'Creator access required' }, 403);
      }
      req.dbUser = user;
      next();
    } catch (error) {
      return c.json({ error: 'Authorization check failed' }, 500);
    } finally {
      
    }
  };

  /**
   * Get creator's referral code.
   */
  router.get('/creator/code', requireFirebaseUser, requireCreator, async (c) => {
    const client = c.env.DB;
    try {
      const code = await referralService.getCreatorReferralCode(client, req.dbUser.id);
      return c.json({ code });
    } catch (error) {
      console.error('❌ Get creator code error:', error.message);
      return c.json({ error: 'Failed to get creator code' }, 500);
    } finally {
      
    }
  });

  /**
   * Set/update creator's referral code.
   */
  router.put('/creator/code', requireFirebaseUser, requireCreator, async (c) => {
    const client = c.env.DB;
    try {
      const { referralCode } = (await c.req.json().catch(()=>({})));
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

      return c.json({ success: true, ...result });
    } catch (error) {
      console.error('❌ Set creator code error:', error.message);
      return c.json({ error: error.message, code: error.code }, 400);
    } finally {
      
    }
  });

  /**
   * Get creator earnings summary.
   */
  router.get('/creator/earnings', requireFirebaseUser, requireCreator, async (c) => {
    const client = c.env.DB;
    try {
      // Process any new commissions first
      await referralService.processCommissions(client, req.dbUser.id);
      const earnings = await referralService.getCreatorEarnings(client, req.dbUser.id);
      return c.json({ earnings });
    } catch (error) {
      console.error('❌ Get earnings error:', error.message);
      return c.json({ error: 'Failed to get earnings' }, 500);
    } finally {
      
    }
  });
  /**
   * Get creator earnings chart data.
   * Query params: granularity ('daily'|'monthly'), startDate (ISO), endDate (ISO)
   */
  router.get('/creator/chart', requireFirebaseUser, requireCreator, async (c) => {
    const client = c.env.DB;
    try {
      const { granularity = 'monthly', startDate, endDate } = req.query;
      const chartData = await referralService.getCreatorChartData(client, req.dbUser.id, {
        granularity,
        startDate: startDate || undefined,
        endDate:   endDate   || undefined,
      });
      return c.json({ chartData });
    } catch (error) {
      console.error('\u274c Get chart data error:', error.message);
      return c.json({ error: 'Failed to get chart data' }, 500);
    } finally {
      
    }
  });
  /**
   * Request withdrawal.
   */
  router.post('/creator/withdraw', requireFirebaseUser, requireCreator, async (c) => {
    const client = c.env.DB;
    try {
      const { amount } = (await c.req.json().catch(()=>({})));
      if (!amount || amount <= 0) {
        return c.json({ error: 'Valid amount is required' }, 400);
      }
      const withdrawal = await referralService.requestWithdrawal(client, {
        creatorUserId: req.dbUser.id,
        amount: parseFloat(amount),
      });
      return c.json({ success: true, withdrawal });
    } catch (error) {
      console.error('❌ Withdrawal request error:', error.message);
      return c.json({ error: error.message, code: error.code }, 400);
    } finally {
      
    }
  });

  // Payout setup is deliberately available to both creators and approved Shopify developers.
  // Stripe Express collects and maintains the user's bank details; MoodScout never receives them.
  router.post('/payout/connect/onboard', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const allowedPaths = new Set(['/', '/app', '/creator/dashboard', '/developer/dashboard']);
      const returnPath = allowedPaths.has((await c.req.json().catch(()=>({})))?.returnPath) ? (await c.req.json().catch(()=>({}))).returnPath : '/';
      const userResult = await client.query(
        'SELECT id, email, display_name, role, stripe_account_id FROM users WHERE firebase_uid = $1',
        [c.get('user').uid]
      );
      const user = userResult.rows[0];
      if (!user) return c.json({ error: 'User not found.' }, 404);
      if (!['creator', 'admin', 'developer'].includes(user.role)) {
        const developerResult = await client.query(
          "SELECT 1 FROM shopify_developer_applications WHERE user_id = $1 AND status = 'approved' LIMIT 1",
          [user.id]
        );
        if (developerResult.rows.length === 0) {
          return c.json({ error: 'Creator or approved Shopify developer access is required.' }, 403);
        }
      }

      let accountId = isValidConnectAccountId(user.stripe_account_id) ? user.stripe_account_id.trim() : null;
      if (!accountId && user.stripe_account_id) {
        // Repair legacy manual entries such as the literal string "NULL".
        await referralService.saveStripeAccount(client, { userId: user.id, stripeAccountId: null });
      }
      if (!accountId) {
        const account = await stripeService.createConnectAccount({ email: user.email, name: user.display_name });
        accountId = account.id;
        await referralService.saveStripeAccount(client, { userId: user.id, stripeAccountId: accountId });
      }

      const configuredOrigin = process.env.FRONTEND_URL || req.get('origin');
      if (!configuredOrigin) throw new Error('FRONTEND_URL must be configured for Stripe onboarding.');
      const baseUrl = configuredOrigin.replace(/\/$/, '');
      const callbackUrl = `${baseUrl}${returnPath}?settings=payment&connect=return`;
      const link = await stripeService.createAccountLink({
        accountId,
        refreshUrl: `${baseUrl}${returnPath}?settings=payment&connect=refresh`,
        returnUrl: callbackUrl,
      });
      return c.json({ success: true, url: link.url });
    } catch (error) {
      console.error('Stripe Connect onboarding error:', error.message);
      return c.json({ error: error.message || 'Unable to start payout setup.' }, 400);
    } finally {
      
    }
  });

  router.get('/payout/connect/status', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const result = await client.query('SELECT stripe_account_id FROM users WHERE firebase_uid = $1', [c.get('user').uid]);
      const storedAccountId = result.rows[0]?.stripe_account_id;
      const accountId = isValidConnectAccountId(storedAccountId) ? storedAccountId.trim() : null;
      if (!accountId) {
        if (storedAccountId) await client.query('UPDATE users SET stripe_account_id = NULL WHERE firebase_uid = $1', [c.get('user').uid]);
        return c.json({ connected: false, payouts_enabled: false, details_submitted: false });
      }
      const status = await stripeService.getAccountStatus(accountId);
      return c.json({ connected: true, account_id: accountId, ...status });
    } catch (error) {
      console.error('Stripe Connect status error:', error.message);
      return c.json({ error: error.message || 'Unable to retrieve payout setup status.' }, 400);
    } finally {
      
    }
  });

  // Stripe Express hosts the verified bank-account management experience.
  router.post('/payout/connect/manage', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const result = await client.query('SELECT stripe_account_id FROM users WHERE firebase_uid = $1', [c.get('user').uid]);
      const accountId = result.rows[0]?.stripe_account_id;
      if (!isValidConnectAccountId(accountId)) {
        return c.json({ error: 'Set up a payout method first.', code: 'payout_setup_required' }, 400);
      }
      const link = await stripeService.createExpressLoginLink(accountId.trim());
      return c.json({ success: true, url: link.url });
    } catch (error) {
      console.error('Stripe Express management link error:', error.message);
      return c.json({ error: error.message || 'Unable to open payout settings.' }, 400);
    } finally {
      
    }
  });

  /**
   * Get withdrawal history.
   */
  router.get('/creator/withdrawals', requireFirebaseUser, requireCreator, async (c) => {
    const client = c.env.DB;
    try {
      const withdrawals = await referralService.listWithdrawals(client, {
        creatorUserId: req.dbUser.id,
      });
      return c.json({ withdrawals });
    } catch (error) {
      console.error('❌ List withdrawals error:', error.message);
      return c.json({ error: 'Failed to list withdrawals' }, 500);
    } finally {
      
    }
  });

  /**
   * Save/update creator's Stripe payout account.
   */
  router.post('/creator/stripe-account', requireFirebaseUser, requireCreator, async (c) => {
    const client = c.env.DB;
    try {
      return c.json({ error: 'Manual Stripe account linking is no longer supported. Use Stripe Connect onboarding.' }, 410);
    } catch (error) {
      console.error('❌ Save Stripe account error:', error.message);
      return c.json({ error: 'Failed to save Stripe account' }, 500);
    } finally {
      
    }
  });


  // ═══════════════════════════════════════════════════════════════
  // NOTIFICATIONS
  // ═══════════════════════════════════════════════════════════════

  router.get('/notifications', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const userResult = await client.query(
        'SELECT id FROM users WHERE firebase_uid = $1',
        [c.get('user').uid]
      );
      const userId = userResult.rows[0]?.id;
      if (!userId) return c.json({ error: 'User not found' }, 404);

      const unreadOnly = c.req.query('unread') === 'true';
      const result = await referralService.getNotifications(client, userId, { unreadOnly });
      return c.json(result);
    } catch (error) {
      console.error('❌ Get notifications error:', error.message);
      return c.json({ error: 'Failed to get notifications' }, 500);
    } finally {
      
    }
  });

  router.post('/notifications/read', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const userResult = await client.query(
        'SELECT id FROM users WHERE firebase_uid = $1',
        [c.get('user').uid]
      );
      const userId = userResult.rows[0]?.id;
      if (!userId) return c.json({ error: 'User not found' }, 404);

      const { notificationIds } = (await c.req.json().catch(()=>({})));
      await referralService.markNotificationsRead(client, userId, notificationIds);
      return c.json({ success: true });
    } catch (error) {
      console.error('❌ Mark notifications read error:', error.message);
      return c.json({ error: 'Failed to mark notifications read' }, 500);
    } finally {
      
    }
  });

  /**
   * Get user's role and profile info (for frontend to know creator status).
   */
  router.get('/profile', requireFirebaseUser, async (c) => {
    const client = c.env.DB;
    try {
      const userResult = await client.query(
        'SELECT id, role, display_name, email FROM users WHERE firebase_uid = $1',
        [c.get('user').uid]
      );
      const user = userResult.rows[0];
      if (!user) return c.json({ error: 'User not found' }, 404);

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

      return c.json({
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
      return c.json({ error: 'Failed to get profile' }, 500);
    } finally {
      
    }
  });

  export default router;



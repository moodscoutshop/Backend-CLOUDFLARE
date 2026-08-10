/**
 * Referral Service — Business logic for the referral system
 * 
 * Handles:
 * - User referral code preferences (get/set/history)
 * - Creator application management
 * - Creator referral code CRUD with uniqueness/cooldown
 * - Commission calculation from ePN transactions
 * - Withdrawal request management
 * - System settings (commission rate, min withdrawal, etc.)
 * - In-app notifications
 */

const DEFAULT_REFERRAL_CODE = 'moodscout';
const stripeService = require('./stripe-service');

function isValidConnectAccountId(value) {
  return typeof value === 'string' && /^acct_[A-Za-z0-9]+$/.test(value.trim());
}


// ============================================================================
// REFERRAL SETTINGS (for normal users — both logged-in and guest)
// ============================================================================

/**
 * Get or create referral settings for a user/guest.
 * @param {Client} client - pg client
 * @param {object} opts - { userId?, cookieUserId? }
 * @returns {object} referral settings row
 */
async function getReferralSettings(client, { userId, cookieUserId }) {
  let result;

  if (userId) {
    result = await client.query(
      'SELECT * FROM user_referral_settings WHERE user_id = $1',
      [userId]
    );
  } else if (cookieUserId) {
    result = await client.query(
      'SELECT * FROM user_referral_settings WHERE cookie_user_id = $1',
      [cookieUserId]
    );
  }

  if (result && result.rows.length > 0) {
    return result.rows[0];
  }

  // Create default settings
  const insertResult = await client.query(
    `INSERT INTO user_referral_settings (user_id, cookie_user_id, referral_code, has_seen_modal)
     VALUES ($1, $2, $3, FALSE)
     ON CONFLICT DO NOTHING
     RETURNING *`,
    [userId || null, cookieUserId || null, DEFAULT_REFERRAL_CODE]
  );

  if (insertResult.rows.length > 0) {
    return insertResult.rows[0];
  }

  // If ON CONFLICT hit, re-fetch
  if (userId) {
    result = await client.query(
      'SELECT * FROM user_referral_settings WHERE user_id = $1',
      [userId]
    );
  } else {
    result = await client.query(
      'SELECT * FROM user_referral_settings WHERE cookie_user_id = $1',
      [cookieUserId]
    );
  }
  return result.rows[0] || null;
}

/**
 * Update referral code for a user/guest.
 * Also records in history.
 */
async function setReferralCode(client, { userId, cookieUserId, referralCode }) {
  const code = (referralCode || '').trim() || DEFAULT_REFERRAL_CODE;

  // Upsert the active setting
  if (userId) {
    await client.query(
      `INSERT INTO user_referral_settings (user_id, referral_code, updated_at)
       VALUES ($1, $2, NOW())
       ON CONFLICT (user_id) DO UPDATE SET
         referral_code = $2,
         updated_at = NOW()`,
      [userId, code]
    );
  } else if (cookieUserId) {
    // Check if exists first
    const existing = await client.query(
      'SELECT id FROM user_referral_settings WHERE cookie_user_id = $1',
      [cookieUserId]
    );
    if (existing.rows.length > 0) {
      await client.query(
        'UPDATE user_referral_settings SET referral_code = $1, updated_at = NOW() WHERE cookie_user_id = $2',
        [code, cookieUserId]
      );
    } else {
      await client.query(
        'INSERT INTO user_referral_settings (cookie_user_id, referral_code) VALUES ($1, $2)',
        [cookieUserId, code]
      );
    }
  }

  // Record in history
  await client.query(
    'INSERT INTO referral_code_history (user_id, cookie_user_id, referral_code) VALUES ($1, $2, $3)',
    [userId || null, cookieUserId || null, code]
  );

  return { referral_code: code };
}

/**
 * Mark that a user has seen the referral modal (first-time purchase).
 */
async function markModalSeen(client, { userId, cookieUserId }) {
  if (userId) {
    await client.query(
      `INSERT INTO user_referral_settings (user_id, has_seen_modal, referral_code)
       VALUES ($1, TRUE, $2)
       ON CONFLICT (user_id) DO UPDATE SET has_seen_modal = TRUE`,
      [userId, DEFAULT_REFERRAL_CODE]
    );
  } else if (cookieUserId) {
    const existing = await client.query(
      'SELECT id FROM user_referral_settings WHERE cookie_user_id = $1',
      [cookieUserId]
    );
    if (existing.rows.length > 0) {
      await client.query(
        'UPDATE user_referral_settings SET has_seen_modal = TRUE WHERE cookie_user_id = $1',
        [cookieUserId]
      );
    } else {
      await client.query(
        'INSERT INTO user_referral_settings (cookie_user_id, has_seen_modal, referral_code) VALUES ($1, TRUE, $2)',
        [cookieUserId, DEFAULT_REFERRAL_CODE]
      );
    }
  }
}

/**
 * Migrate guest referral settings to a logged-in user.
 * Called when a guest logs in for the first time.
 */
async function migrateGuestSettings(client, { userId, cookieUserId }) {
  if (!userId || !cookieUserId) return;

  const guestSettings = await client.query(
    'SELECT * FROM user_referral_settings WHERE cookie_user_id = $1',
    [cookieUserId]
  );

  if (guestSettings.rows.length === 0) return;

  const guest = guestSettings.rows[0];

  // Check if user already has settings
  const userSettings = await client.query(
    'SELECT * FROM user_referral_settings WHERE user_id = $1',
    [userId]
  );

  if (userSettings.rows.length === 0) {
    // Transfer guest settings to user
    await client.query(
      `INSERT INTO user_referral_settings (user_id, referral_code, has_seen_modal, updated_at)
       VALUES ($1, $2, $3, NOW())`,
      [userId, guest.referral_code, guest.has_seen_modal]
    );
  }

  // Delete guest row
  await client.query(
    'DELETE FROM user_referral_settings WHERE cookie_user_id = $1 AND user_id IS NULL',
    [cookieUserId]
  );
}


// ============================================================================
// CREATOR APPLICATIONS
// ============================================================================

/**
 * Submit a creator application.
 */
async function submitCreatorApplication(client, { userId, fullName, email, socialLinks, audienceSize, reason }) {
  // Check for existing pending application
  const existing = await client.query(
    "SELECT id FROM creator_applications WHERE user_id = $1 AND status = 'pending'",
    [userId]
  );
  if (existing.rows.length > 0) {
    throw new Error('You already have a pending application.');
  }

  const result = await client.query(
    `INSERT INTO creator_applications (user_id, full_name, email, social_links, audience_size, reason)
     VALUES ($1, $2, $3, $4, $5, $6)
     RETURNING *`,
    [userId, fullName, email, socialLinks || null, audienceSize || null, reason]
  );

  return result.rows[0];
}

/**
 * Get application status for a user.
 */
async function getUserApplications(client, userId) {
  const result = await client.query(
    'SELECT * FROM creator_applications WHERE user_id = $1 ORDER BY created_at DESC',
    [userId]
  );
  return result.rows;
}

/**
 * List all applications (admin).
 */
async function listApplications(client, { status, limit = 50, offset = 0 }) {
  let query = `
    SELECT ca.*, u.display_name, u.email as user_email, u.photo_url
    FROM creator_applications ca
    JOIN users u ON u.id = ca.user_id
  `;
  const params = [];
  let paramIdx = 1;

  if (status) {
    query += ` WHERE ca.status = $${paramIdx}`;
    params.push(status);
    paramIdx++;
  }

  query += ` ORDER BY ca.created_at DESC LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`;
  params.push(limit, offset);

  const result = await client.query(query, params);

  // Count total
  let countQuery = 'SELECT COUNT(*) as total FROM creator_applications';
  const countParams = [];
  if (status) {
    countQuery += ' WHERE status = $1';
    countParams.push(status);
  }
  const countResult = await client.query(countQuery, countParams);

  return {
    applications: result.rows,
    total: parseInt(countResult.rows[0].total),
  };
}

/**
 * Approve or reject a creator application (admin).
 */
async function reviewApplication(client, { applicationId, status, adminNotes, adminUsername }) {
  if (!['approved', 'rejected'].includes(status)) {
    throw new Error('Status must be "approved" or "rejected"');
  }

  const appResult = await client.query(
    'SELECT * FROM creator_applications WHERE id = $1',
    [applicationId]
  );
  if (appResult.rows.length === 0) {
    throw new Error('Application not found');
  }

  const application = appResult.rows[0];

  // Update application status
  await client.query(
    `UPDATE creator_applications
     SET status = $1, admin_notes = $2, reviewed_at = NOW(), reviewed_by = $3
     WHERE id = $4`,
    [status, adminNotes || null, adminUsername, applicationId]
  );

  if (status === 'approved') {
    // Update user role to 'creator'
    await client.query(
      "UPDATE users SET role = 'creator' WHERE id = $1",
      [application.user_id]
    );
  }

  // Create in-app notification
  const notifType = status === 'approved' ? 'application_approved' : 'application_rejected';
  const notifTitle = status === 'approved'
    ? '🎉 Creator Application Approved!'
    : 'Creator Application Update';
  const notifMessage = status === 'approved'
    ? 'Congratulations! Your creator application has been approved. You can now create your own referral code in Settings.'
    : `Your creator application has been reviewed. ${adminNotes ? 'Admin notes: ' + adminNotes : 'Please contact support for more details.'}`;

  await client.query(
    `INSERT INTO notifications (user_id, type, title, message, metadata)
     VALUES ($1, $2, $3, $4, $5)`,
    [application.user_id, notifType, notifTitle, notifMessage, JSON.stringify({ application_id: applicationId })]
  );

  return { status, application_id: applicationId, user_id: application.user_id };
}


// ============================================================================
// CREATOR REFERRAL CODES
// ============================================================================

/**
 * Create or update a creator's referral code.
 * Enforces uniqueness and cooldown period.
 */
async function setCreatorReferralCode(client, { userId, referralCode }) {
  const code = (referralCode || '').trim().toLowerCase();

  if (!code || code.length < 3 || code.length > 50) {
    throw new Error('Referral code must be between 3 and 50 characters.');
  }

  if (!/^[a-z0-9_-]+$/.test(code)) {
    throw new Error('Referral code can only contain letters, numbers, hyphens, and underscores.');
  }

  // Reserved codes
  const reserved = ['moodscout', 'admin', 'system', 'default', 'test'];
  if (reserved.includes(code)) {
    throw new Error('This referral code is reserved.');
  }

  // Check uniqueness
  const existing = await client.query(
    'SELECT user_id FROM creator_referral_codes WHERE referral_code = $1 AND user_id != $2',
    [code, userId]
  );
  if (existing.rows.length > 0) {
    throw new Error('This referral code is already taken.');
  }

  // Check cooldown
  const current = await client.query(
    'SELECT * FROM creator_referral_codes WHERE user_id = $1',
    [userId]
  );

  if (current.rows.length > 0) {
    const row = current.rows[0];
    const cooldownDays = row.cooldown_days || 90;
    const lastChanged = new Date(row.last_changed_at);
    const now = new Date();
    const daysSince = Math.floor((now - lastChanged) / (1000 * 60 * 60 * 24));

    if (daysSince < cooldownDays && row.referral_code !== code) {
      const daysRemaining = cooldownDays - daysSince;
      throw new Error(`You can change your referral code in ${daysRemaining} days.`);
    }

    // Update existing
    await client.query(
      `UPDATE creator_referral_codes
       SET referral_code = $1, last_changed_at = NOW(), is_active = TRUE
       WHERE user_id = $2`,
      [code, userId]
    );
  } else {
    // Get cooldown from system settings
    const settingResult = await client.query(
      "SELECT value FROM system_settings WHERE key = 'referral_code_cooldown_days'"
    );
    const cooldown = settingResult.rows.length > 0 ? parseInt(settingResult.rows[0].value) : 90;

    await client.query(
      `INSERT INTO creator_referral_codes (user_id, referral_code, cooldown_days)
       VALUES ($1, $2, $3)`,
      [userId, code, cooldown]
    );
  }

  return { referral_code: code };
}

/**
 * Get a creator's referral code.
 */
async function getCreatorReferralCode(client, userId) {
  const result = await client.query(
    'SELECT * FROM creator_referral_codes WHERE user_id = $1',
    [userId]
  );
  return result.rows[0] || null;
}

/**
 * Verify a referral code exists and is active.
 */
async function verifyReferralCode(client, referralCode) {
  const code = (referralCode || '').trim().toLowerCase();

  if (code === DEFAULT_REFERRAL_CODE) {
    return { valid: true, type: 'default', code };
  }

  const result = await client.query(
    `SELECT crc.*, u.display_name, u.email
     FROM creator_referral_codes crc
     JOIN users u ON u.id = crc.user_id
     WHERE crc.referral_code = $1 AND crc.is_active = TRUE`,
    [code]
  );

  if (result.rows.length > 0) {
    return { valid: true, type: 'creator', code, creator: result.rows[0].display_name };
  }

  return { valid: false, type: 'unknown', code };
}


// ============================================================================
// NOTIFICATIONS
// ============================================================================

async function getNotifications(client, userId, { unreadOnly = false, limit = 20 } = {}) {
  let query = 'SELECT * FROM notifications WHERE user_id = $1';
  const params = [userId];

  if (unreadOnly) {
    query += ' AND is_read = FALSE';
  }

  query += ' ORDER BY created_at DESC LIMIT $2';
  params.push(limit);

  const result = await client.query(query, params);

  // Get unread count
  const countResult = await client.query(
    'SELECT COUNT(*) as count FROM notifications WHERE user_id = $1 AND is_read = FALSE',
    [userId]
  );

  return {
    notifications: result.rows,
    unread_count: parseInt(countResult.rows[0].count),
  };
}

async function markNotificationsRead(client, userId, notificationIds) {
  if (notificationIds && notificationIds.length > 0) {
    await client.query(
      'UPDATE notifications SET is_read = TRUE WHERE user_id = $1 AND id = ANY($2)',
      [userId, notificationIds]
    );
  } else {
    await client.query(
      'UPDATE notifications SET is_read = TRUE WHERE user_id = $1',
      [userId]
    );
  }
}


// ============================================================================
// COMMISSION & EARNINGS
// ============================================================================

/**
 * Calculate and record commissions for a creator based on new transactions.
 * Primary commission = 40% of ebay_commission for the creator whose code was used.
 * Secondary commission = 10% of ebay_commission for whoever's code the primary creator has set
 *   in their own user_referral_settings (if that code belongs to another active creator).
 */
async function processCommissions(client, creatorUserId) {
  // Get the creator's referral code
  const codeResult = await client.query(
    'SELECT referral_code FROM creator_referral_codes WHERE user_id = $1 AND is_active = TRUE',
    [creatorUserId]
  );
  if (codeResult.rows.length === 0) return { processed: 0 };

  const referralCode = codeResult.rows[0].referral_code;

  // Get both commission rates from system settings
  const ratesResult = await client.query(
    "SELECT key, value FROM system_settings WHERE key IN ('commission_rate', 'secondary_commission_rate')"
  );
  const ratesMap = {};
  for (const row of ratesResult.rows) ratesMap[row.key] = parseFloat(row.value);
  const primaryRate   = ratesMap['commission_rate']           ?? 0.40;
  const secondaryRate = ratesMap['secondary_commission_rate'] ?? 0.10;

  // Find transactions with this referral code that don't have a PRIMARY commission entry yet
  const txnResult = await client.query(
    `SELECT et.*
     FROM epn_transactions et
     WHERE et.custom_id = $1
       AND NOT EXISTS (
         SELECT 1 FROM commission_ledger cl
         WHERE cl.transaction_id = et.id
           AND cl.commission_type = 'primary'
           AND cl.creator_user_id = $2
       )`,
    [referralCode, creatorUserId]
  );

  if (txnResult.rows.length === 0) return { processed: 0, referral_code: referralCode };

  // Resolve secondary referrer: whose code does this creator currently use?
  let secondaryCreatorId = null;
  const settingsRow = await client.query(
    'SELECT referral_code FROM user_referral_settings WHERE user_id = $1',
    [creatorUserId]
  );
  if (settingsRow.rows.length > 0) {
    const myActiveCode = settingsRow.rows[0].referral_code;
    if (myActiveCode && myActiveCode !== DEFAULT_REFERRAL_CODE && myActiveCode !== referralCode) {
      const secResult = await client.query(
        'SELECT user_id FROM creator_referral_codes WHERE referral_code = $1 AND is_active = TRUE',
        [myActiveCode]
      );
      if (secResult.rows.length > 0) {
        secondaryCreatorId = secResult.rows[0].user_id;
      }
    }
  }

  let processed = 0;
  for (const txn of txnResult.rows) {
    const base = parseFloat(txn.ebay_commission || 0);

    // Insert primary commission
    await client.query(
      `INSERT INTO commission_ledger
         (creator_user_id, transaction_id, referral_code, sale_amount, commission_rate, commission_amount, commission_type)
       VALUES ($1, $2, $3, $4, $5, $6, 'primary')`,
      [creatorUserId, txn.id, referralCode, txn.sale_amount, primaryRate, base * primaryRate]
    );

    // Insert secondary commission if a secondary referrer exists
    if (secondaryCreatorId !== null) {
      const existingSec = await client.query(
        `SELECT id FROM commission_ledger
         WHERE transaction_id = $1 AND commission_type = 'secondary' AND creator_user_id = $2`,
        [txn.id, secondaryCreatorId]
      );
      if (existingSec.rows.length === 0) {
        await client.query(
          `INSERT INTO commission_ledger
             (creator_user_id, transaction_id, referral_code, sale_amount, commission_rate, commission_amount, commission_type)
           VALUES ($1, $2, $3, $4, $5, $6, 'secondary')`,
          [secondaryCreatorId, txn.id, referralCode, txn.sale_amount, secondaryRate, base * secondaryRate]
        );
      }
    }

    processed++;
  }

  return { processed, referral_code: referralCode, commission_rate: primaryRate, secondary_creator_id: secondaryCreatorId };
}

/**
 * Get creator earnings summary.
 */
async function getCreatorEarnings(client, creatorUserId) {
  const [settingsResult, userResult] = await Promise.all([
    client.query("SELECT value FROM system_settings WHERE key = 'min_withdrawal_amount'"),
    client.query('SELECT stripe_account_id FROM users WHERE id = $1', [creatorUserId]),
  ]);
  // Total earnings
  const earningsResult = await client.query(
    `SELECT
       COALESCE(SUM(commission_amount), 0) as total_earned,
       COALESCE(SUM(sale_amount), 0) as total_sales,
       COUNT(*) as total_transactions,
       MAX(commission_rate) as commission_rate
     FROM commission_ledger
     WHERE creator_user_id = $1`,
    [creatorUserId]
  );

  // Total withdrawn
  const withdrawnResult = await client.query(
    `SELECT COALESCE(SUM(amount), 0) as total_withdrawn
     FROM withdrawal_requests
     WHERE creator_user_id = $1 AND status IN ('approved', 'completed')`,
    [creatorUserId]
  );

  // Users using this referral code
  const codeResult = await client.query(
    'SELECT referral_code FROM creator_referral_codes WHERE user_id = $1',
    [creatorUserId]
  );
  const referralCode = codeResult.rows[0]?.referral_code;

  let activeUsers = 0;
  if (referralCode) {
    const usersResult = await client.query(
      'SELECT COUNT(DISTINCT COALESCE(user_id::text, cookie_user_id)) as count FROM user_referral_settings WHERE referral_code = $1',
      [referralCode]
    );
    activeUsers = parseInt(usersResult.rows[0].count);
  }

  // Monthly earnings (last 12 months)
  const monthlyResult = await client.query(
    `SELECT
       DATE_TRUNC('month', created_at) as month,
       SUM(commission_amount) as earned,
       SUM(sale_amount) as sales,
       COUNT(*) as transactions
     FROM commission_ledger
     WHERE creator_user_id = $1
       AND created_at >= NOW() - INTERVAL '12 months'
     GROUP BY DATE_TRUNC('month', created_at)
     ORDER BY month DESC`,
    [creatorUserId]
  );

  const earnings = earningsResult.rows[0];
  const totalWithdrawn = parseFloat(withdrawnResult.rows[0].total_withdrawn);
  const minWithdrawalAmount = Number.parseFloat(settingsResult.rows[0]?.value);
  const rawStripeAccountId = userResult.rows[0]?.stripe_account_id;
  const stripeAccountId = isValidConnectAccountId(rawStripeAccountId) ? rawStripeAccountId.trim() : null;

  return {
    total_earned: parseFloat(earnings.total_earned),
    total_sales: parseFloat(earnings.total_sales),
    total_transactions: parseInt(earnings.total_transactions),
    commission_rate: 0.40,
    total_withdrawn: totalWithdrawn,
    available_balance: parseFloat(earnings.total_earned) - totalWithdrawn,
    active_referral_users: activeUsers,
    referral_code: referralCode,
    min_withdrawal_amount: Number.isFinite(minWithdrawalAmount) ? minWithdrawalAmount : 50.00,
    stripe_account_id: stripeAccountId,
    has_connect_account: Boolean(stripeAccountId),
    monthly_earnings: monthlyResult.rows,
  };
}

/**
 * Get chart data for creator earnings (daily or monthly granularity).
 * Always returns a full series — buckets with zero earnings are filled in by the caller.
 * @param {Client} client
 * @param {number} creatorUserId
 * @param {object} opts - { granularity: 'daily'|'monthly', startDate?, endDate? }
 */
async function getCreatorChartData(client, creatorUserId, { granularity = 'monthly', startDate, endDate } = {}) {
  const dateTrunc  = granularity === 'daily' ? 'day' : 'month';
  const defaultInterval = granularity === 'daily' ? '90 days' : '24 months';

  const params = [creatorUserId];
  let dateClause = `AND created_at >= NOW() - INTERVAL '${defaultInterval}'`;
  let idx = 2;

  if (startDate) {
    dateClause = `AND created_at >= $${idx++}`;
    params.push(startDate);
  }
  if (endDate) {
    dateClause += ` AND created_at <= $${idx++}`;
    params.push(endDate);
  }

  const result = await client.query(
    `SELECT
       DATE_TRUNC('${dateTrunc}', created_at)                                                       AS period,
       COALESCE(SUM(CASE WHEN commission_type = 'primary'   THEN commission_amount ELSE 0 END), 0)  AS primary_earned,
       COALESCE(SUM(CASE WHEN commission_type = 'secondary' THEN commission_amount ELSE 0 END), 0)  AS secondary_earned,
       COALESCE(SUM(commission_amount), 0)                                                          AS total_earned,
       COUNT(*)                                                                                     AS transactions
     FROM commission_ledger
     WHERE creator_user_id = $1 ${dateClause}
     GROUP BY DATE_TRUNC('${dateTrunc}', created_at)
     ORDER BY period ASC`,
    params
  );

  return result.rows.map(r => ({
    period:           r.period,
    primary_earned:   parseFloat(r.primary_earned),
    secondary_earned: parseFloat(r.secondary_earned),
    total_earned:     parseFloat(r.total_earned),
    transactions:     parseInt(r.transactions),
  }));
}

/**
 * List all influencer users for the admin panel.
 * Returns each influencer with their code, cooldown status, commission rates,
 * and who their secondary referrer is (if any).
 */
async function listInfluencers(client) {
  // Fetch all creators with their referral code and active referral setting
  const result = await client.query(
    `SELECT
       u.id, u.display_name, u.email, u.created_at, u.withdrawal_approval_mode,
       u.stripe_account_id,
       crc.referral_code, crc.last_changed_at, crc.cooldown_days, crc.is_active,
       urs.referral_code AS active_referral_code
     FROM users u
     LEFT JOIN creator_referral_codes crc ON crc.user_id = u.id
     LEFT JOIN user_referral_settings urs ON urs.user_id = u.id
     WHERE u.role IN ('creator', 'admin')
     ORDER BY u.created_at DESC`
  );

  // Get system commission rates
  const ratesResult = await client.query(
    "SELECT key, value FROM system_settings WHERE key IN ('commission_rate', 'secondary_commission_rate')"
  );
  const ratesMap = {};
  for (const row of ratesResult.rows) ratesMap[row.key] = row.value;
  const primaryRate   = ratesMap['commission_rate']           ?? '0.40';
  const secondaryRate = ratesMap['secondary_commission_rate'] ?? '0.10';

  // Fetch total earnings per creator from ledger
  const earningsResult = await client.query(
    `SELECT creator_user_id,
       SUM(CASE WHEN commission_type = 'primary'   THEN commission_amount ELSE 0 END) AS primary_total,
       SUM(CASE WHEN commission_type = 'secondary' THEN commission_amount ELSE 0 END) AS secondary_total,
       SUM(commission_amount) AS grand_total
     FROM commission_ledger
     GROUP BY creator_user_id`
  );
  const earningsMap = {};
  for (const row of earningsResult.rows) earningsMap[row.creator_user_id] = row;

  const influencers = [];

  for (const row of result.rows) {
    // Determine secondary referrer
    let secondaryReferrer = null;
    if (
      row.active_referral_code &&
      row.active_referral_code !== DEFAULT_REFERRAL_CODE &&
      row.active_referral_code !== row.referral_code
    ) {
      const secResult = await client.query(
        `SELECT u2.id, u2.display_name, u2.email, crc2.referral_code
         FROM creator_referral_codes crc2
         JOIN users u2 ON u2.id = crc2.user_id
         WHERE crc2.referral_code = $1`,
        [row.active_referral_code]
      );
      if (secResult.rows.length > 0) {
        secondaryReferrer = {
          id:    secResult.rows[0].id,
          name:  secResult.rows[0].display_name,
          email: secResult.rows[0].email,
          code:  secResult.rows[0].referral_code,
        };
      }
    }

    // Cooldown remaining
    let cooldownDaysRemaining = 0;
    if (row.referral_code && row.last_changed_at) {
      const daysSince = Math.floor((Date.now() - new Date(row.last_changed_at)) / 86400000);
      cooldownDaysRemaining = Math.max(0, (row.cooldown_days || 90) - daysSince);
    }

    const e = earningsMap[row.id] || {};

    influencers.push({
      id:                      row.id,
      name:                    row.display_name,
      email:                   row.email,
      referral_code:           row.referral_code    || null,
      is_active:               row.is_active        ?? null,
      last_changed_at:         row.last_changed_at  || null,
      cooldown_days:           row.cooldown_days    || 90,
      cooldown_days_remaining: cooldownDaysRemaining,
      commission_rate:         primaryRate,
      secondary_commission_rate: secondaryRate,
      active_referral_code:    row.active_referral_code || null,
      secondary_referrer:      secondaryReferrer,
      primary_total:           parseFloat(e.primary_total   || 0),
      secondary_total:         parseFloat(e.secondary_total || 0),
      grand_total:             parseFloat(e.grand_total     || 0),
      joined_at:               row.created_at,
      withdrawal_approval_mode: row.withdrawal_approval_mode || 'default',
      has_connect_account:     isValidConnectAccountId(row.stripe_account_id),
    });
  }

  return influencers;
}


// ============================================================================
// STRIPE ACCOUNT & WITHDRAWAL APPROVAL MODES
// ============================================================================

async function saveStripeAccount(client, { userId, stripeAccountId }) {
  await client.query(
    'UPDATE users SET stripe_account_id = $1 WHERE id = $2',
    [stripeAccountId, userId]
  );
  return { userId, stripe_account_id: stripeAccountId };
}

async function updateUserWithdrawalMode(client, { userId, mode }) {
  if (!['default', 'auto', 'manual'].includes(mode)) {
    throw new Error('Invalid withdrawal mode. Must be default, auto, or manual.');
  }
  await client.query(
    'UPDATE users SET withdrawal_approval_mode = $1 WHERE id = $2',
    [mode, userId]
  );
  return { userId, withdrawal_approval_mode: mode };
}

// ============================================================================
// WITHDRAWAL REQUESTS
// ============================================================================

async function requestWithdrawal(client, { creatorUserId, amount }) {
  if (!Number.isFinite(amount) || amount <= 0) {
    throw new Error('A valid withdrawal amount is required.');
  }
  // Check minimum withdrawal amount
  const minResult = await client.query(
    "SELECT value FROM system_settings WHERE key = 'min_withdrawal_amount'"
  );
  const minAmount = minResult.rows.length > 0 ? parseFloat(minResult.rows[0].value) : 50.00;

  // Get available balance
  const earnings = await getCreatorEarnings(client, creatorUserId);

  if (earnings.available_balance < minAmount) {
    throw new Error(`Minimum withdrawal amount is $${minAmount.toFixed(2)}. Your available balance is $${earnings.available_balance.toFixed(2)}.`);
  }

  if (amount < minAmount) {
    throw new Error(`Minimum withdrawal amount is $${minAmount.toFixed(2)}.`);
  }

  if (amount > earnings.available_balance) {
    throw new Error(`Requested amount ($${amount.toFixed(2)}) exceeds available balance ($${earnings.available_balance.toFixed(2)}).`);
  }

  // Check for existing pending withdrawal
  const pendingResult = await client.query(
    "SELECT id FROM withdrawal_requests WHERE creator_user_id = $1 AND status = 'pending'",
    [creatorUserId]
  );
  if (pendingResult.rows.length > 0) {
    throw new Error('You already have a pending withdrawal request.');
  }

  // Determine effective withdrawal approval mode (User mode overrides Global mode if user mode != 'default')
  const userResult = await client.query(
    'SELECT withdrawal_approval_mode, stripe_account_id, email, display_name FROM users WHERE id = $1',
    [creatorUserId]
  );
  const userRow = userResult.rows[0] || {};
  if (!isValidConnectAccountId(userRow.stripe_account_id)) {
    const error = new Error('Set up a payout method before requesting a withdrawal.');
    error.code = 'payout_setup_required';
    throw error;
  }
  const connectStatus = await stripeService.getAccountStatus(userRow.stripe_account_id.trim());
  if (!connectStatus.payouts_enabled) {
    const error = new Error('Complete your payout method setup before requesting a withdrawal.');
    error.code = 'payout_setup_required';
    throw error;
  }
  let effectiveMode = userRow.withdrawal_approval_mode || 'default';

  if (effectiveMode === 'default') {
    const globalModeResult = await client.query(
      "SELECT value FROM system_settings WHERE key = 'withdrawal_approval_mode'"
    );
    effectiveMode = globalModeResult.rows[0]?.value === 'auto' ? 'auto' : 'manual';
  }

  let status = 'pending';
  let stripeTransferId = null;
  let stripePayoutId = null;
  let paymentReference = null;
  let processedAt = null;
  let processedBy = null;

  if (effectiveMode === 'auto') {
    // Process Stripe payout automatically
    const stripeRes = await stripeService.processStripeWithdrawal({
      amount,
      destinationAccount: userRow.stripe_account_id || null,
      metadata: {
        user_id: creatorUserId,
        user_email: userRow.email,
        user_name: userRow.display_name,
        auto_approved: true,
      },
      idempotencyKey: `withdraw_auto_${creatorUserId}_${Date.now()}`,
    });

    status = 'completed';
    stripeTransferId = stripeRes.transferId;
    stripePayoutId = stripeRes.payoutId;
    paymentReference = `Stripe Auto Payout: ${stripeRes.transferId}`;
    processedAt = new Date();
    processedBy = 'system_auto_approval';
  }

  const result = await client.query(
    `INSERT INTO withdrawal_requests
       (creator_user_id, amount, status, stripe_transfer_id, stripe_payout_id, payment_reference, processed_at, processed_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
    [creatorUserId, amount, status, stripeTransferId, stripePayoutId, paymentReference, processedAt, processedBy]
  );

  const wr = result.rows[0];

  // Send notification to user
  const notifTitle = status === 'completed' ? 'Withdrawal Auto-Processed' : 'Withdrawal Request Submitted';
  const notifMessage = status === 'completed'
    ? `Your withdrawal of $${amount.toFixed(2)} was automatically approved and processed via Stripe.`
    : `Your withdrawal request for $${amount.toFixed(2)} is pending admin approval.`;

  await client.query(
    `INSERT INTO notifications (user_id, type, title, message, metadata)
     VALUES ($1, $2, $3, $4, $5)`,
    [creatorUserId, `withdrawal_${status}`, notifTitle, notifMessage, JSON.stringify({ withdrawal_id: wr.id })]
  );

  return wr;
}

async function listWithdrawals(client, { creatorUserId, status, limit = 50, offset = 0 }) {
  let query = `
    SELECT wr.*, u.display_name AS creator_name, u.email AS creator_email, u.stripe_account_id, u.withdrawal_approval_mode
    FROM withdrawal_requests wr
    JOIN users u ON u.id = wr.creator_user_id
    WHERE 1=1`;
  const params = [];
  let paramIdx = 1;

  if (creatorUserId) {
    query += ` AND wr.creator_user_id = $${paramIdx}`;
    params.push(creatorUserId);
    paramIdx++;
  }
  if (status) {
    query += ` AND wr.status = $${paramIdx}`;
    params.push(status);
    paramIdx++;
  }

  query += ` ORDER BY wr.created_at DESC LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`;
  params.push(limit, offset);

  const result = await client.query(query, params);
  return result.rows;
}

async function processWithdrawal(client, { withdrawalId, status, adminNotes, adminUsername, paymentReference }) {
  if (!['approved', 'completed', 'rejected'].includes(status)) {
    throw new Error('Invalid status');
  }

  const wrResult = await client.query(
    `SELECT wr.*, u.stripe_account_id, u.email, u.display_name
     FROM withdrawal_requests wr
     JOIN users u ON u.id = wr.creator_user_id
     WHERE wr.id = $1`,
    [withdrawalId]
  );
  if (wrResult.rows.length === 0) throw new Error('Withdrawal request not found');

  const wr = wrResult.rows[0];
  let stripeTransferId = wr.stripe_transfer_id;
  let stripePayoutId = wr.stripe_payout_id;
  let finalPaymentRef = paymentReference || wr.payment_reference;
  let finalStatus = status;

  if ((status === 'approved' || status === 'completed') && !stripeTransferId) {
    // Process payment via Stripe
    const stripeRes = await stripeService.processStripeWithdrawal({
      amount: parseFloat(wr.amount),
      destinationAccount: wr.stripe_account_id || null,
      metadata: {
        withdrawal_id: wr.id,
        user_id: wr.creator_user_id,
        user_email: wr.email,
        admin_approved_by: adminUsername,
      },
      idempotencyKey: `withdraw_admin_${wr.id}_${Date.now()}`,
    });

    stripeTransferId = stripeRes.transferId;
    stripePayoutId = stripeRes.payoutId;
    finalStatus = 'completed';
    finalPaymentRef = finalPaymentRef || `Stripe Ref: ${stripeRes.transferId}`;
  }

  await client.query(
    `UPDATE withdrawal_requests
     SET status = $1, admin_notes = $2, processed_at = NOW(), processed_by = $3,
         payment_reference = $4, stripe_transfer_id = $5, stripe_payout_id = $6
     WHERE id = $7`,
    [finalStatus, adminNotes || null, adminUsername, finalPaymentRef || null, stripeTransferId, stripePayoutId, withdrawalId]
  );

  // Notify the creator
  const title = finalStatus === 'rejected'
    ? 'Withdrawal Request Rejected'
    : `Withdrawal ${finalStatus === 'completed' ? 'Completed' : 'Approved'}`;
  const message = finalStatus === 'rejected'
    ? `Your withdrawal request for $${wr.amount} has been rejected. ${adminNotes || ''}`
    : `Your withdrawal request for $${wr.amount} has been ${finalStatus} via Stripe. ${finalPaymentRef ? 'Reference: ' + finalPaymentRef : ''}`;

  await client.query(
    `INSERT INTO notifications (user_id, type, title, message, metadata)
     VALUES ($1, $2, $3, $4, $5)`,
    [wr.creator_user_id, `withdrawal_${finalStatus}`, title, message, JSON.stringify({ withdrawal_id: withdrawalId })]
  );

  return { withdrawal_id: withdrawalId, status: finalStatus, stripe_transfer_id: stripeTransferId };
}

/**
 * Batch approve all (or specific) pending withdrawal requests via Stripe.
 */
async function processBatchWithdrawals(client, { withdrawalIds = null, adminUsername = 'admin', adminNotes = 'Batch approved by admin' }) {
  let pendingQuery = "SELECT id FROM withdrawal_requests WHERE status = 'pending'";
  const params = [];

  if (Array.isArray(withdrawalIds) && withdrawalIds.length > 0) {
    pendingQuery += ' AND id = ANY($1::int[])';
    params.push(withdrawalIds);
  }

  const pendingResult = await client.query(pendingQuery, params);
  const results = [];

  for (const row of pendingResult.rows) {
    try {
      const res = await processWithdrawal(client, {
        withdrawalId: row.id,
        status: 'completed',
        adminNotes,
        adminUsername,
      });
      results.push({ id: row.id, success: true, ...res });
    } catch (err) {
      results.push({ id: row.id, success: false, error: err.message });
    }
  }

  return {
    total_processed: results.length,
    successful: results.filter(r => r.success).length,
    failed: results.filter(r => !r.success).length,
    details: results,
  };
}



// ============================================================================
// SYSTEM SETTINGS
// ============================================================================

async function getSystemSettings(client) {
  const result = await client.query('SELECT * FROM system_settings ORDER BY key');
  const settings = {};
  for (const row of result.rows) {
    settings[row.key] = { value: row.value, description: row.description, updated_at: row.updated_at };
  }
  return settings;
}

async function updateSystemSetting(client, { key, value, adminUsername }) {
  await client.query(
    `INSERT INTO system_settings (key, value, updated_at, updated_by)
     VALUES ($1, $2, NOW(), $3)
     ON CONFLICT (key) DO UPDATE SET value = $2, updated_at = NOW(), updated_by = $3`,
    [key, value, adminUsername]
  );
  return { key, value };
}


// ============================================================================
// EXPORTS
// ============================================================================

module.exports = {
  DEFAULT_REFERRAL_CODE,
  // Referral settings
  getReferralSettings,
  setReferralCode,
  markModalSeen,
  migrateGuestSettings,
  // Creator applications
  submitCreatorApplication,
  getUserApplications,
  listApplications,
  reviewApplication,
  // Creator referral codes
  setCreatorReferralCode,
  getCreatorReferralCode,
  verifyReferralCode,
  // Notifications
  getNotifications,
  markNotificationsRead,
  // Commission & earnings
  processCommissions,
  getCreatorEarnings,
  getCreatorChartData,
  listInfluencers,
  // Withdrawals
  requestWithdrawal,
  listWithdrawals,
  processWithdrawal,
  processBatchWithdrawals,
  saveStripeAccount,
  updateUserWithdrawalMode,
  // System settings
  getSystemSettings,
  updateSystemSetting,
};

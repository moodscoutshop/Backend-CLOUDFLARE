const DEFAULT_COMMISSION_RATE = 0.20;
const RESERVED_CODES = new Set(['moodscout', 'admin', 'system', 'default', 'test', 'shopify']);
const stripeService = require('./stripe-service');

function isValidConnectAccountId(value) {
  return typeof value === 'string' && /^acct_[A-Za-z0-9]+$/.test(value.trim());
}

function normalizeCode(value) {
  return String(value || '').trim().toLowerCase();
}

function normalizePlan(value) {
  return value === 'yearly' ? 'yearly' : value === 'monthly' ? 'monthly' : 'free';
}

function parseMoney(value) {
  const parsed = Number.parseFloat(String(value ?? '0'));
  return Number.isFinite(parsed) ? parsed : 0;
}

async function getSetting(client, key, fallback) {
  const result = await client.query(
    'SELECT value FROM shopify_affiliate_settings WHERE key = $1',
    [key],
  );
  return result.rows[0]?.value ?? fallback;
}

async function getDefaultCommissionRate(client) {
  const raw = await getSetting(client, 'default_shopify_developer_commission_rate', String(DEFAULT_COMMISSION_RATE));
  const parsed = Number.parseFloat(raw);
  return Number.isFinite(parsed) ? parsed : DEFAULT_COMMISSION_RATE;
}

async function getUserByFirebaseUid(client, firebaseUid) {
  const result = await client.query(
    'SELECT id, firebase_uid, email, display_name, photo_url, role FROM users WHERE firebase_uid = $1',
    [firebaseUid],
  );
  return result.rows[0] || null;
}

async function submitApplication(client, { userId, fullName, email, companyName, websiteUrl, appOrAudience, reason }) {
  const existing = await client.query(
    "SELECT id FROM shopify_developer_applications WHERE user_id = $1 AND status = 'pending'",
    [userId],
  );
  if (existing.rows.length > 0) {
    throw new Error('You already have a pending Shopify developer affiliate application.');
  }

  const result = await client.query(
    `INSERT INTO shopify_developer_applications
       (user_id, full_name, email, company_name, website_url, app_or_audience, reason)
     VALUES ($1, $2, $3, $4, $5, $6, $7)
     RETURNING *`,
    [userId, fullName, email, companyName || null, websiteUrl || null, appOrAudience || null, reason],
  );
  return result.rows[0];
}

async function getUserApplications(client, userId) {
  const result = await client.query(
    'SELECT * FROM shopify_developer_applications WHERE user_id = $1 ORDER BY created_at DESC',
    [userId],
  );
  return result.rows;
}

async function getDeveloperCode(client, userId) {
  const result = await client.query(
    'SELECT * FROM shopify_developer_codes WHERE user_id = $1',
    [userId],
  );
  return result.rows[0] || null;
}

async function assertApprovedDeveloper(client, userId) {
  const result = await client.query(
    "SELECT id FROM shopify_developer_applications WHERE user_id = $1 AND status = 'approved' LIMIT 1",
    [userId],
  );
  if (result.rows.length === 0) {
    throw new Error('Approved Shopify developer affiliate access is required.');
  }
}

async function setDeveloperCode(client, { userId, referralCode }) {
  await assertApprovedDeveloper(client, userId);
  const code = normalizeCode(referralCode);
  if (!code || code.length < 3 || code.length > 50) {
    throw new Error('Referral code must be between 3 and 50 characters.');
  }
  if (!/^[a-z0-9_-]+$/.test(code)) {
    throw new Error('Referral code can only contain letters, numbers, hyphens, and underscores.');
  }
  if (RESERVED_CODES.has(code)) {
    throw new Error('This referral code is reserved.');
  }

  const conflict = await client.query(
    'SELECT user_id FROM shopify_developer_codes WHERE referral_code = $1 AND user_id != $2',
    [code, userId],
  );
  if (conflict.rows.length > 0) {
    throw new Error('This Shopify developer referral code is already taken.');
  }

  const current = await getDeveloperCode(client, userId);
  if (current) {
    const result = await client.query(
      `UPDATE shopify_developer_codes
       SET referral_code = $1, is_active = TRUE, last_changed_at = NOW(), updated_at = NOW()
       WHERE user_id = $2
       RETURNING *`,
      [code, userId],
    );
    return result.rows[0];
  }

  const commissionRate = await getDefaultCommissionRate(client);
  const result = await client.query(
    `INSERT INTO shopify_developer_codes (user_id, referral_code, commission_rate)
     VALUES ($1, $2, $3)
     RETURNING *`,
    [userId, code, commissionRate],
  );
  return result.rows[0];
}

async function validateReferralCode(client, referralCode) {
  const code = normalizeCode(referralCode);
  if (!code) {
    return { valid: true, empty: true, code: '', developer: null };
  }

  const result = await client.query(
    `SELECT sdc.*, u.display_name, u.email
     FROM shopify_developer_codes sdc
     JOIN users u ON u.id = sdc.user_id
     WHERE sdc.referral_code = $1 AND sdc.is_active = TRUE`,
    [code],
  );

  if (result.rows.length === 0) {
    return { valid: false, empty: false, code, error: 'Invalid Shopify developer referral code.' };
  }

  const row = result.rows[0];
  return {
    valid: true,
    empty: false,
    code,
    developer: {
      user_id: row.user_id,
      display_name: row.display_name,
      email: row.email,
      commission_rate: parseMoney(row.commission_rate),
    },
  };
}

async function getCurrentAttribution(client, shopDomain) {
  const result = await client.query(
    `SELECT sra.*, u.display_name, u.email
     FROM shopify_referral_attributions sra
     LEFT JOIN users u ON u.id = sra.developer_user_id
     WHERE sra.shop_domain = $1`,
    [shopDomain],
  );
  const attribution = result.rows[0] || null;
  return {
    attribution,
    currentCode: attribution?.referral_code || '',
    lastValidReferralCode: attribution?.last_valid_referral_code || '',
    editable: true,
  };
}

async function saveAttribution(client, { shopDomain, referralCode, plan = 'free' }) {
  const normalizedShop = String(shopDomain || '').trim().toLowerCase();
  if (!normalizedShop) throw new Error('shopDomain is required');

  const code = normalizeCode(referralCode);
  const currentPlan = normalizePlan(plan);

  if (!code) {
    const result = await client.query(
      `INSERT INTO shopify_referral_attributions
         (shop_domain, developer_user_id, referral_code, last_valid_referral_code, plan, status, removed_at)
       VALUES ($1, NULL, NULL, NULL, $2, 'removed', NOW())
       ON CONFLICT (shop_domain) DO UPDATE SET
         developer_user_id = NULL,
         referral_code = NULL,
         plan = EXCLUDED.plan,
         status = 'removed',
         removed_at = NOW(),
         updated_at = NOW()
       RETURNING *`,
      [normalizedShop, currentPlan],
    );
    return { attribution: result.rows[0], validation: { valid: true, empty: true, code: '' } };
  }

  const validation = await validateReferralCode(client, code);
  if (!validation.valid) {
    const error = new Error(validation.error || 'Invalid Shopify developer referral code.');
    error.status = 400;
    throw error;
  }

  const developerUserId = validation.developer.user_id;
  const result = await client.query(
    `INSERT INTO shopify_referral_attributions
       (shop_domain, developer_user_id, referral_code, last_valid_referral_code, plan, status,
        first_attributed_at, last_attributed_at)
     VALUES ($1, $2, $3, $3, $4, 'pending', NOW(), NOW())
     ON CONFLICT (shop_domain) DO UPDATE SET
       developer_user_id = EXCLUDED.developer_user_id,
       referral_code = EXCLUDED.referral_code,
       last_valid_referral_code = EXCLUDED.last_valid_referral_code,
       plan = EXCLUDED.plan,
       status = CASE
         WHEN shopify_referral_attributions.status = 'active' THEN 'active'
         ELSE 'pending'
       END,
       first_attributed_at = COALESCE(shopify_referral_attributions.first_attributed_at, NOW()),
       last_attributed_at = NOW(),
       removed_at = NULL,
       updated_at = NOW()
     RETURNING *`,
    [normalizedShop, developerUserId, code, currentPlan],
  );

  return { attribution: result.rows[0], validation };
}

async function markBillingState(client, { shopDomain, plan, billingStatus, billingCycle }) {
  const normalizedShop = String(shopDomain || '').trim().toLowerCase();
  if (!normalizedShop) return null;

  const nextPlan = plan === 'pro' ? 'pro' : 'free';
  const isActive = nextPlan === 'pro' && billingStatus === 'active';
  const nextStatus = isActive ? 'active' : 'inactive';

  const result = await client.query(
    `UPDATE shopify_referral_attributions
     SET plan = $2,
         billing_cycle = COALESCE($3, billing_cycle),
         status = CASE
           WHEN referral_code IS NULL THEN status
           ELSE $4
         END,
         activated_at = CASE
           WHEN $4 = 'active' AND referral_code IS NOT NULL THEN COALESCE(activated_at, NOW())
           ELSE activated_at
         END,
         updated_at = NOW()
     WHERE shop_domain = $1
     RETURNING *`,
    [normalizedShop, nextPlan, billingCycle || null, nextStatus],
  );
  return result.rows[0] || null;
}

async function recordSubscriptionCommission(client, {
  shopDomain,
  billingCycle = 'monthly',
  subscriptionId,
  chargeId,
  baseAmount,
  source = 'callback',
  periodStart,
  periodEnd,
}) {
  const attribution = (await getCurrentAttribution(client, shopDomain)).attribution;
  if (!attribution?.developer_user_id || !attribution?.referral_code || attribution.status !== 'active') {
    return { skipped: true, reason: 'No active Shopify affiliate attribution' };
  }

  const codeResult = await client.query(
    'SELECT commission_rate FROM shopify_developer_codes WHERE user_id = $1 AND referral_code = $2',
    [attribution.developer_user_id, attribution.referral_code],
  );
  const commissionRate = parseMoney(codeResult.rows[0]?.commission_rate ?? DEFAULT_COMMISSION_RATE);
  const amount = parseMoney(baseAmount);
  const commissionAmount = amount * commissionRate;
  const keyParts = [
    String(shopDomain).toLowerCase(),
    billingCycle || 'unknown',
    subscriptionId || chargeId || new Date().toISOString().slice(0, 10),
    source,
  ];
  const idempotencyKey = keyParts.join(':');

  const result = await client.query(
    `INSERT INTO shopify_commission_ledger
       (idempotency_key, shop_domain, developer_user_id, referral_code, billing_cycle,
        subscription_id, charge_id, base_amount, commission_rate, commission_amount,
        status, source, period_start, period_end)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, 'earned', $11, $12, $13)
     ON CONFLICT (idempotency_key) DO UPDATE SET
       updated_at = NOW()
     RETURNING *`,
    [
      idempotencyKey,
      String(shopDomain).toLowerCase(),
      attribution.developer_user_id,
      attribution.referral_code,
      billingCycle,
      subscriptionId || null,
      chargeId || null,
      amount,
      commissionRate,
      commissionAmount,
      source,
      periodStart || null,
      periodEnd || null,
    ],
  );

  return { skipped: false, ledger: result.rows[0] };
}

async function getDeveloperDashboard(client, userId) {
  const [code, apps] = await Promise.all([
    getDeveloperCode(client, userId),
    getUserApplications(client, userId),
  ]);

  const statsResult = await client.query(
    `SELECT
       COUNT(DISTINCT shop_domain) FILTER (WHERE status = 'active') AS active_shops,
       COUNT(DISTINCT shop_domain) FILTER (WHERE status = 'pending') AS pending_shops
     FROM shopify_referral_attributions
     WHERE developer_user_id = $1`,
    [userId],
  );

  const ledgerResult = await client.query(
    `SELECT
       COALESCE(SUM(commission_amount), 0) AS total_commission,
       COUNT(*) AS ledger_entries
     FROM shopify_commission_ledger
     WHERE developer_user_id = $1 AND status != 'void'`,
    [userId],
  );

  const timelineResult = await client.query(
    `SELECT DATE_TRUNC('month', created_at) AS period,
            COALESCE(SUM(commission_amount), 0) AS commission,
            COUNT(*) AS entries
     FROM shopify_commission_ledger
     WHERE developer_user_id = $1 AND status != 'void'
     GROUP BY DATE_TRUNC('month', created_at)
     ORDER BY period ASC`,
    [userId],
  );

  const shopsResult = await client.query(
    `SELECT shop_domain, referral_code, last_valid_referral_code, plan, billing_cycle, status, updated_at
     FROM shopify_referral_attributions
     WHERE developer_user_id = $1
     ORDER BY updated_at DESC
     LIMIT 50`,
    [userId],
  );

  const withdrawal = await getDeveloperWithdrawalSummary(client, userId);
  return {
    code,
    applications: apps,
    stats: {
      active_shops: Number(statsResult.rows[0]?.active_shops || 0),
      pending_shops: Number(statsResult.rows[0]?.pending_shops || 0),
      total_commission: parseMoney(ledgerResult.rows[0]?.total_commission),
      ledger_entries: Number(ledgerResult.rows[0]?.ledger_entries || 0),
    },
    timeline: timelineResult.rows.map((row) => ({
      period: row.period,
      commission: parseMoney(row.commission),
      entries: Number(row.entries || 0),
    })),
    shops: shopsResult.rows,
    withdrawal,
  };
}

async function getDeveloperWithdrawalSummary(client, userId) {
  const [earningsResult, withdrawnResult, settingResult, userResult] = await Promise.all([
    client.query(`SELECT COALESCE(SUM(commission_amount), 0) AS total_earned FROM shopify_commission_ledger WHERE developer_user_id = $1 AND status != 'void'`, [userId]),
    client.query(`SELECT COALESCE(SUM(amount), 0) AS total_withdrawn FROM shopify_developer_withdrawal_requests WHERE developer_user_id = $1 AND status IN ('approved', 'completed')`, [userId]),
    client.query("SELECT value FROM shopify_affiliate_settings WHERE key = 'shopify_developer_min_withdrawal_amount'"),
    client.query('SELECT stripe_account_id FROM users WHERE id = $1', [userId]),
  ]);
  const totalEarned = parseMoney(earningsResult.rows[0]?.total_earned);
  const totalWithdrawn = parseMoney(withdrawnResult.rows[0]?.total_withdrawn);
  const min = Number.parseFloat(settingResult.rows[0]?.value);
  return {
    total_earned: totalEarned,
    total_withdrawn: totalWithdrawn,
    available_balance: totalEarned - totalWithdrawn,
    min_withdrawal_amount: Number.isFinite(min) ? min : 50,
    has_connect_account: isValidConnectAccountId(userResult.rows[0]?.stripe_account_id),
  };
}

async function requestDeveloperWithdrawal(client, { userId, amount }) {
  if (!Number.isFinite(amount) || amount <= 0) throw new Error('A valid withdrawal amount is required.');
  await assertApprovedDeveloper(client, userId);
  const summary = await getDeveloperWithdrawalSummary(client, userId);
  if (summary.available_balance < summary.min_withdrawal_amount) throw new Error(`Minimum withdrawal amount is $${summary.min_withdrawal_amount.toFixed(2)}. Your available balance is $${summary.available_balance.toFixed(2)}.`);
  if (amount < summary.min_withdrawal_amount) throw new Error(`Minimum withdrawal amount is $${summary.min_withdrawal_amount.toFixed(2)}.`);
  if (amount > summary.available_balance) throw new Error(`Requested amount ($${amount.toFixed(2)}) exceeds available balance ($${summary.available_balance.toFixed(2)}).`);

  const pending = await client.query("SELECT id FROM shopify_developer_withdrawal_requests WHERE developer_user_id = $1 AND status = 'pending'", [userId]);
  if (pending.rows.length) throw new Error('You already have a pending Shopify developer withdrawal request.');

  const userResult = await client.query('SELECT withdrawal_approval_mode, stripe_account_id, email, display_name FROM users WHERE id = $1', [userId]);
  const user = userResult.rows[0] || {};
  if (!isValidConnectAccountId(user.stripe_account_id)) {
    const error = new Error('Set up a payout method before requesting a withdrawal.'); error.code = 'payout_setup_required'; throw error;
  }
  const connectStatus = await stripeService.getAccountStatus(user.stripe_account_id.trim());
  if (!connectStatus.payouts_enabled) {
    const error = new Error('Complete your payout method setup before requesting a withdrawal.'); error.code = 'payout_setup_required'; throw error;
  }
  let mode = user.withdrawal_approval_mode || 'default';
  if (mode === 'default') {
    const global = await client.query("SELECT value FROM system_settings WHERE key = 'withdrawal_approval_mode'");
    mode = global.rows[0]?.value === 'auto' ? 'auto' : 'manual';
  }
  let status = 'pending'; let transferId = null; let payoutId = null; let reference = null; let processedAt = null; let processedBy = null;
  if (mode === 'auto') {
    const payout = await stripeService.processStripeWithdrawal({ amount, destinationAccount: user.stripe_account_id.trim(), metadata: { program: 'shopify_developer', user_id: userId, user_email: user.email }, idempotencyKey: `shopify_developer_withdraw_${userId}_${Date.now()}` });
    status = 'completed'; transferId = payout.transferId; payoutId = payout.payoutId; reference = `Stripe Auto Payout: ${payout.transferId}`; processedAt = new Date(); processedBy = 'system_auto_approval';
  }
  const result = await client.query(`INSERT INTO shopify_developer_withdrawal_requests (developer_user_id, amount, status, stripe_transfer_id, stripe_payout_id, payment_reference, processed_at, processed_by) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`, [userId, amount, status, transferId, payoutId, reference, processedAt, processedBy]);
  const withdrawal = result.rows[0];
  await client.query(`INSERT INTO notifications (user_id, type, title, message, metadata) VALUES ($1,$2,$3,$4,$5)`, [userId, `shopify_developer_withdrawal_${status}`, status === 'completed' ? 'Developer Withdrawal Auto-Processed' : 'Developer Withdrawal Request Submitted', status === 'completed' ? `Your Shopify developer withdrawal of $${amount.toFixed(2)} was processed via Stripe.` : `Your Shopify developer withdrawal request for $${amount.toFixed(2)} is pending admin approval.`, JSON.stringify({ developer_withdrawal_id: withdrawal.id })]);
  return withdrawal;
}

async function listDeveloperWithdrawals(client, { userId, status, limit = 50, offset = 0 } = {}) {
  const params = []; let where = 'WHERE 1=1';
  if (userId) { params.push(userId); where += ` AND wr.developer_user_id = $${params.length}`; }
  if (status) { params.push(status); where += ` AND wr.status = $${params.length}`; }
  params.push(limit, offset);
  const result = await client.query(`SELECT wr.*, u.display_name AS developer_name, u.email AS developer_email, u.stripe_account_id FROM shopify_developer_withdrawal_requests wr JOIN users u ON u.id = wr.developer_user_id ${where} ORDER BY wr.created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`, params);
  return result.rows;
}

async function processDeveloperWithdrawal(client, { withdrawalId, status, adminNotes, adminUsername, paymentReference }) {
  if (!['approved', 'completed', 'rejected'].includes(status)) throw new Error('Invalid status');
  const result = await client.query(`SELECT wr.*, u.stripe_account_id, u.email FROM shopify_developer_withdrawal_requests wr JOIN users u ON u.id = wr.developer_user_id WHERE wr.id = $1`, [withdrawalId]);
  if (!result.rows.length) throw new Error('Shopify developer withdrawal request not found.');
  const withdrawal = result.rows[0];
  let transferId = withdrawal.stripe_transfer_id;
  let payoutId = withdrawal.stripe_payout_id;
  let finalStatus = status;
  let reference = paymentReference || withdrawal.payment_reference;
  if ((status === 'approved' || status === 'completed') && !transferId) {
    const payout = await stripeService.processStripeWithdrawal({ amount: parseMoney(withdrawal.amount), destinationAccount: withdrawal.stripe_account_id, metadata: { program: 'shopify_developer', withdrawal_id: withdrawal.id, user_id: withdrawal.developer_user_id, user_email: withdrawal.email, admin_approved_by: adminUsername }, idempotencyKey: `shopify_developer_withdraw_admin_${withdrawal.id}_${Date.now()}` });
    transferId = payout.transferId; payoutId = payout.payoutId; finalStatus = 'completed'; reference = reference || `Stripe Ref: ${payout.transferId}`;
  }
  await client.query(`UPDATE shopify_developer_withdrawal_requests SET status = $1, admin_notes = $2, processed_at = NOW(), processed_by = $3, payment_reference = $4, stripe_transfer_id = $5, stripe_payout_id = $6, updated_at = NOW() WHERE id = $7`, [finalStatus, adminNotes || null, adminUsername, reference || null, transferId, payoutId, withdrawalId]);
  await client.query(`INSERT INTO notifications (user_id, type, title, message, metadata) VALUES ($1,$2,$3,$4,$5)`, [withdrawal.developer_user_id, `shopify_developer_withdrawal_${finalStatus}`, finalStatus === 'rejected' ? 'Developer Withdrawal Request Rejected' : 'Developer Withdrawal Completed', finalStatus === 'rejected' ? `Your Shopify developer withdrawal request for $${withdrawal.amount} was rejected. ${adminNotes || ''}` : `Your Shopify developer withdrawal of $${withdrawal.amount} was processed via Stripe. ${reference ? `Reference: ${reference}` : ''}`, JSON.stringify({ developer_withdrawal_id: withdrawalId })]);
  return { withdrawal_id: withdrawalId, status: finalStatus, stripe_transfer_id: transferId };
}

async function listApplications(client, { status } = {}) {
  const params = [];
  let where = '';
  if (status) {
    params.push(status);
    where = 'WHERE sda.status = $1';
  }
  const result = await client.query(
    `SELECT sda.*, u.display_name, u.email AS user_email
     FROM shopify_developer_applications sda
     JOIN users u ON u.id = sda.user_id
     ${where}
     ORDER BY sda.created_at DESC`,
    params,
  );
  return result.rows;
}

async function reviewApplication(client, { applicationId, status, adminNotes, adminUsername }) {
  if (!['approved', 'rejected'].includes(status)) {
    throw new Error('Status must be approved or rejected.');
  }
  const result = await client.query(
    `UPDATE shopify_developer_applications
     SET status = $1, admin_notes = $2, reviewed_at = NOW(), reviewed_by = $3, updated_at = NOW()
     WHERE id = $4
     RETURNING *`,
    [status, adminNotes || null, adminUsername || 'admin', applicationId],
  );
  if (result.rows.length === 0) {
    throw new Error('Application not found.');
  }
  return result.rows[0];
}

async function listDevelopers(client) {
  const result = await client.query(
    `SELECT u.id, u.display_name, u.email, sdc.referral_code, sdc.is_active,
            sdc.commission_rate, sdc.created_at, sdc.updated_at,
            COALESCE(attr.active_shops, 0) AS active_shops,
            COALESCE(ledger.total_commission, 0) AS total_commission
     FROM shopify_developer_codes sdc
     JOIN users u ON u.id = sdc.user_id
     LEFT JOIN (
       SELECT developer_user_id, COUNT(DISTINCT shop_domain) AS active_shops
       FROM shopify_referral_attributions
       WHERE status = 'active'
       GROUP BY developer_user_id
     ) attr ON attr.developer_user_id = sdc.user_id
     LEFT JOIN (
       SELECT developer_user_id, SUM(commission_amount) AS total_commission
       FROM shopify_commission_ledger
       WHERE status != 'void'
       GROUP BY developer_user_id
     ) ledger ON ledger.developer_user_id = sdc.user_id
     ORDER BY sdc.created_at DESC`,
  );
  return result.rows.map((row) => ({
    ...row,
    active_shops: Number(row.active_shops || 0),
    total_commission: parseMoney(row.total_commission),
    commission_rate: parseMoney(row.commission_rate),
  }));
}

async function updateDeveloperCommission(client, { userId, commissionRate }) {
  const rate = Number.parseFloat(commissionRate);
  if (!Number.isFinite(rate) || rate < 0 || rate > 1) {
    throw new Error('Commission rate must be a decimal between 0 and 1.');
  }
  const result = await client.query(
    `UPDATE shopify_developer_codes
     SET commission_rate = $1, updated_at = NOW()
     WHERE user_id = $2
     RETURNING *`,
    [rate, userId],
  );
  if (result.rows.length === 0) throw new Error('Developer code not found.');
  return result.rows[0];
}

async function listAttributions(client) {
  const result = await client.query(
    `SELECT sra.*, u.display_name, u.email
     FROM shopify_referral_attributions sra
     LEFT JOIN users u ON u.id = sra.developer_user_id
     ORDER BY sra.updated_at DESC
     LIMIT 200`,
  );
  return result.rows;
}

async function listLedger(client) {
  const result = await client.query(
    `SELECT scl.*, u.display_name, u.email
     FROM shopify_commission_ledger scl
     LEFT JOIN users u ON u.id = scl.developer_user_id
     ORDER BY scl.created_at DESC
     LIMIT 200`,
  );
  return result.rows;
}

async function addManualLedgerEntry(client, {
  shopDomain,
  developerUserId,
  referralCode,
  baseAmount,
  commissionRate,
  commissionAmount,
  notes,
}) {
  const code = normalizeCode(referralCode);
  const amount = parseMoney(baseAmount);
  const rate = commissionRate === undefined || commissionRate === null
    ? DEFAULT_COMMISSION_RATE
    : parseMoney(commissionRate);
  const computedCommission = commissionAmount === undefined || commissionAmount === null
    ? amount * rate
    : parseMoney(commissionAmount);

  const result = await client.query(
    `INSERT INTO shopify_commission_ledger
       (shop_domain, developer_user_id, referral_code, base_amount, commission_rate,
        commission_amount, status, source, notes)
     VALUES ($1, $2, $3, $4, $5, $6, 'earned', 'manual', $7)
     RETURNING *`,
    [String(shopDomain || '').trim().toLowerCase(), developerUserId, code, amount, rate, computedCommission, notes || null],
  );
  return result.rows[0];
}

module.exports = {
  DEFAULT_COMMISSION_RATE,
  normalizeCode,
  normalizePlan,
  getUserByFirebaseUid,
  submitApplication,
  getUserApplications,
  getDeveloperCode,
  setDeveloperCode,
  validateReferralCode,
  getCurrentAttribution,
  saveAttribution,
  markBillingState,
  recordSubscriptionCommission,
  getDeveloperDashboard,
  getDeveloperWithdrawalSummary,
  requestDeveloperWithdrawal,
  listDeveloperWithdrawals,
  processDeveloperWithdrawal,
  listApplications,
  reviewApplication,
  listDevelopers,
  updateDeveloperCommission,
  listAttributions,
  listLedger,
  addManualLedgerEntry,
};

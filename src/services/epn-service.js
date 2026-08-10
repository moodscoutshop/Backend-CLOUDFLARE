/**
 * ePN Service — eBay Partner Network Reporting via Impact.com API
 * 
 * The eBay Partner Network (ePN) runs on Impact.com's platform.
 * This service fetches the "Performance by Custom ID" report
 * to track earnings per referral code (customid).
 * 
 * API Docs: https://integrations.impact.com/impact-publisher/reference
 * Auth Docs: https://integrations.impact.com/impact-publisher/reference/authentication
 * 
 * Two endpoints are supported:
 *   1. Run Report (sync, deprecation planned) — returns records directly
 *   2. ReportExport (async) — queues a job, polls, then downloads results
 * 
 * We try the sync endpoint first; if it 404s/410s, we fall back to ReportExport.
 * 
 * Environment variables required:
 *   EPN_ACCOUNT_SID  — Impact Account SID (e.g. IRB2...)
 *   EPN_AUTH_TOKEN   — Impact Auth Token
 * 
 * Report handle (from ePN dashboard URL):
 *   ebay_partner_perf_by_customid_v2
 */

// import fetch from "node-fetch"; // Native fetch is used

const IMPACT_BASE = 'https://api.impact.com';
const REPORT_HANDLE = 'ebay_partner_perf_by_customid_v2';

/**
 * Build Basic Auth header from Account SID + Auth Token.
 */
function getAuthHeader() {
  const sid = process.env.EPN_ACCOUNT_SID;
  const token = process.env.EPN_AUTH_TOKEN;

  if (!sid || !token) {
    throw new Error('EPN_ACCOUNT_SID and EPN_AUTH_TOKEN must be set in .env');
  }

  const encoded = Buffer.from(`${sid}:${token}`).toString('base64');
  return `Basic ${encoded}`;
}

function getAccountSID() {
  const sid = process.env.EPN_ACCOUNT_SID;
  if (!sid) throw new Error('EPN_ACCOUNT_SID must be set in .env');
  return sid;
}

/**
 * Helper: make an authenticated GET request to the Impact API.
 */
async function impactGet(path, expectJson = true) {
  const url = path.startsWith('http') ? path : `${IMPACT_BASE}${path}`;
  console.log(`   → GET ${url}`);

  const response = await fetch(url, {
    headers: {
      Authorization: getAuthHeader(),
      Accept: 'application/json',
    },
  });

  const text = await response.text();

  if (!response.ok) {
    console.error(`❌ Impact API ${response.status}: ${text.substring(0, 500)}`);
    const err = new Error(`Impact API ${response.status}: ${text.substring(0, 300)}`);
    err.status = response.status;
    throw err;
  }

  if (!expectJson) return text;

  try {
    return JSON.parse(text);
  } catch {
    console.error('❌ Impact response not JSON:', text.substring(0, 500));
    throw new Error('Impact response was not valid JSON');
  }
}

/**
 * Sleep helper for polling.
 */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ═══════════════════════════════════════════════════════════════════
//  Approach 1 — Synchronous "Run Report" (deprecation planned)
// ═══════════════════════════════════════════════════════════════════
async function fetchViaSyncReport(sid, startDate, endDate) {
  // Impact API requires START_DATE / END_DATE (uppercase with underscores)
  const params = new URLSearchParams({ START_DATE: startDate, END_DATE: endDate });
  const url = `/Mediapartners/${sid}/Reports/${REPORT_HANDLE}?${params}`;

  console.log('📊 Trying sync Run Report endpoint...');
  const data = await impactGet(url);

  // Impact returns { Records: [ ... ] }
  const records = data.Records || data.records || [];
  console.log(`📊 Sync report returned ${records.length} records`);

  if (records.length > 0) {
    console.log('📊 First record keys:', Object.keys(records[0]));
    console.log('📊 First record:', JSON.stringify(records[0]).substring(0, 600));
  }

  return records;
}

// ═══════════════════════════════════════════════════════════════════
//  Approach 2 — Async "ReportExport" (recommended by Impact)
// ═══════════════════════════════════════════════════════════════════
async function fetchViaReportExport(sid, startDate, endDate) {
  const params = new URLSearchParams({
    START_DATE: startDate,
    END_DATE: endDate,
    ResultFormat: 'JSON',
  });
  const url = `/Mediapartners/${sid}/ReportExport/${REPORT_HANDLE}?${params}`;

  console.log('📊 Submitting async ReportExport...');
  const job = await impactGet(url);

  console.log(`📊 Job status: ${job.Status}`);
  console.log(`📊 QueuedUri : ${job.QueuedUri}`);
  console.log(`📊 ResultUri : ${job.ResultUri}`);

  if (!job.QueuedUri) {
    throw new Error('ReportExport did not return a QueuedUri');
  }

  // Poll until COMPLETED (max ~2 minutes)
  const MAX_POLLS = 24;
  const POLL_INTERVAL = 5000; // 5 seconds

  for (let i = 0; i < MAX_POLLS; i++) {
    await sleep(POLL_INTERVAL);
    const status = await impactGet(job.QueuedUri);
    console.log(`📊 Poll ${i + 1}/${MAX_POLLS}: Status = ${status.Status}`);

    if (status.Status === 'COMPLETED' || status.Status === 'Completed') {
      // Download the result
      const downloadUri = status.ResultUri || job.ResultUri;
      console.log('📊 Downloading completed report...');
      const resultText = await impactGet(downloadUri, false);

      // Try parsing as JSON
      try {
        const data = JSON.parse(resultText);
        const records = data.Records || data.records || (Array.isArray(data) ? data : []);
        console.log(`📊 ReportExport returned ${records.length} records`);
        if (records.length > 0) {
          console.log('📊 First record keys:', Object.keys(records[0]));
        }
        return records;
      } catch {
        // Might be CSV — parse it
        console.log('📊 Result is not JSON, attempting CSV parse...');
        return parseCSV(resultText);
      }
    }

    if (status.Status === 'FAILED' || status.Status === 'CANCELLED') {
      throw new Error(`ReportExport job ${status.Status}`);
    }
  }

  throw new Error('ReportExport timed out after polling');
}

/**
 * Simple CSV parser for Impact report downloads.
 */
function parseCSV(text) {
  const lines = text.trim().split('\n');
  if (lines.length < 2) return [];

  const headers = lines[0].split(',').map(h => h.replace(/^"|"$/g, '').trim());
  const rows = [];

  for (let i = 1; i < lines.length; i++) {
    const vals = lines[i].split(',').map(v => v.replace(/^"|"$/g, '').trim());
    const row = {};
    headers.forEach((h, idx) => { row[h] = vals[idx] || ''; });
    rows.push(row);
  }

  console.log(`📊 Parsed ${rows.length} rows from CSV. Headers: ${headers.join(', ')}`);
  return rows;
}

/**
 * Fetch "Performance by Custom ID" report from ePN/Impact.
 * Tries the sync endpoint first, falls back to async ReportExport.
 * 
 * @param {object} opts
 * @param {string} opts.startDate - Start date (YYYY-MM-DD)
 * @param {string} opts.endDate   - End date (YYYY-MM-DD)
 * @returns {Array} Array of performance rows
 */
async function fetchCustomIdPerformance({ startDate, endDate }) {
  const sid = getAccountSID();

  console.log(`📊 ePN/Impact: Fetching Performance by Custom ID`);
  console.log(`   Date range: ${startDate} → ${endDate}`);
  console.log(`   Account SID: ${sid.substring(0, 6)}...`);
  console.log(`   Report handle: ${REPORT_HANDLE}`);

  try {
    // Try sync endpoint first (simpler, faster)
    return await fetchViaSyncReport(sid, startDate, endDate);
  } catch (syncErr) {
    console.log(`⚠️ Sync report failed (${syncErr.status || 'network'}): ${syncErr.message}`);

    // If the sync endpoint is deprecated/removed (404, 410), use async
    if (syncErr.status === 404 || syncErr.status === 410 || syncErr.status === 405) {
      console.log('📊 Falling back to async ReportExport...');
      return await fetchViaReportExport(sid, startDate, endDate);
    }

    // For other errors (401, 403, network), don't retry with a different method
    throw syncErr;
  }
}

/**
 * Normalize a single Impact API performance row to our DB schema.
 * 
 * Known field names from ebay_partner_perf_by_customid_v2:
 *   CustomId, Clicks, Sales, ItemsOrdered, Transactions,
 *   Earnings, ClickEarnings, EPC, PctOfSales, CR, AIV,
 *   OtherEarnings, TotalEarnings, Impressions, CheckoutSite
 */
function normalizeRow(row) {
  // Helper to find a value from multiple possible keys (case-insensitive)
  const get = (keys, fallback = '') => {
    for (const k of keys) {
      if (row[k] !== undefined && row[k] !== null) return row[k];
      const found = Object.entries(row).find(([rk]) => rk.toLowerCase() === k.toLowerCase());
      if (found && found[1] !== undefined && found[1] !== null) return found[1];
    }
    return fallback;
  };

  return {
    customId:       get(['CustomId', 'customId', 'custom_id', 'CUSTOM_ID'], ''),
    clicks:         parseInt(parseFloat(get(['Clicks', 'clicks', 'CLICKS'], 0))) || 0,
    sales:          parseFloat(get(['Sales', 'sales', 'SALES', 'sale_amount'], 0)) || 0,
    itemsOrdered:   parseInt(parseFloat(get(['ItemsOrdered', 'itemsOrdered', 'items_ordered'], 0))) || 0,
    transactions:   parseInt(parseFloat(get(['Transactions', 'transactions', 'Actions'], 0))) || 0,
    actionEarnings: parseFloat(get(['Earnings', 'earnings', 'ACTION_EARNINGS'], 0)) || 0,
    epc:            parseFloat(get(['EPC', 'epc', 'EzzzPzzzC'], 0)) || 0,
    pctOfSales:     parseFloat(get(['PctOfSales', 'pct_of_sales', 'CR'], 0)) || 0,
    aiv:            parseFloat(get(['AIV', 'aiv', 'AOV'], 0)) || 0,
    otherEarnings:  parseFloat(get(['OtherEarnings', 'otherEarnings', 'other_earnings', 'Other_Cost'], 0)) || 0,
    totalEarnings:  parseFloat(get(['TotalEarnings', 'totalEarnings', 'total_earnings', 'Total_Cost'], 0)) || 0,
  };
}

/**
 * Import "Performance by Custom ID" data from ePN into the local database.
 * Uses UPSERT to handle re-imports for the same date range.
 * 
 * @param {Client} client - pg client
 * @param {object} opts - { startDate, endDate }
 * @returns {object} { imported, skipped, errors, total_fetched }
 */
async function importCustomIdPerformance(client, { startDate, endDate }) {
  const rows = await fetchCustomIdPerformance({ startDate, endDate });

  let imported = 0;
  let skipped = 0;
  const errors = [];

  for (const row of rows) {
    try {
      const n = normalizeRow(row);

      // Skip rows with empty or placeholder custom_id
      if (!n.customId || n.customId === 'No Custom ID') {
        skipped++;
        continue;
      }

      await client.query(
        `INSERT INTO epn_custom_id_performance
           (report_start_date, report_end_date, custom_id,
            clicks, sales, items_ordered, transactions,
            action_earnings, epc, pct_of_sales, aiv,
            other_earnings, total_earnings, raw_data)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
         ON CONFLICT (report_start_date, report_end_date, custom_id) DO UPDATE SET
           clicks          = EXCLUDED.clicks,
           sales           = EXCLUDED.sales,
           items_ordered   = EXCLUDED.items_ordered,
           transactions    = EXCLUDED.transactions,
           action_earnings = EXCLUDED.action_earnings,
           epc             = EXCLUDED.epc,
           pct_of_sales    = EXCLUDED.pct_of_sales,
           aiv             = EXCLUDED.aiv,
           other_earnings  = EXCLUDED.other_earnings,
           total_earnings  = EXCLUDED.total_earnings,
           raw_data        = EXCLUDED.raw_data,
           imported_at     = NOW()
         RETURNING id`,
        [
          startDate,
          endDate,
          n.customId,
          n.clicks,
          n.sales,
          n.itemsOrdered,
          n.transactions,
          n.actionEarnings,
          n.epc,
          n.pctOfSales,
          n.aiv,
          n.otherEarnings,
          n.totalEarnings,
          JSON.stringify(row),
        ]
      );

      imported++;
    } catch (err) {
      console.error(`❌ ePN import row error:`, err.message);
      errors.push({ row, error: err.message });
    }
  }

  console.log(`📊 ePN Import: ${imported} imported/updated, ${skipped} skipped, ${errors.length} errors`);

  return { imported, skipped, errors: errors.length, total_fetched: rows.length };
}

/**
 * Get performance summary grouped by custom_id from local DB.
 * Aggregates across all imported report periods.
 */
async function getPerformanceSummary(client, { startDate, endDate } = {}) {
  let query = `
    SELECT
      custom_id,
      SUM(clicks) as total_clicks,
      SUM(sales) as total_sales,
      SUM(items_ordered) as total_items_ordered,
      SUM(transactions) as total_transactions,
      SUM(action_earnings) as total_action_earnings,
      SUM(other_earnings) as total_other_earnings,
      SUM(total_earnings) as total_earnings,
      MIN(report_start_date) as earliest_report,
      MAX(report_end_date) as latest_report,
      COUNT(*) as report_periods
    FROM epn_custom_id_performance
    WHERE 1=1
  `;
  const params = [];
  let paramIdx = 1;

  if (startDate) {
    query += ` AND report_start_date >= $${paramIdx}`;
    params.push(startDate);
    paramIdx++;
  }
  if (endDate) {
    query += ` AND report_end_date <= $${paramIdx}`;
    params.push(endDate);
    paramIdx++;
  }

  query += ' GROUP BY custom_id ORDER BY total_earnings DESC';

  const result = await client.query(query, params);
  return result.rows;
}

/**
 * Get raw performance rows for admin debugging.
 */
async function getRawPerformance(client, { limit = 50, offset = 0, customId } = {}) {
  let query = 'SELECT * FROM epn_custom_id_performance';
  const params = [];
  let paramIdx = 1;

  if (customId) {
    query += ` WHERE custom_id = $${paramIdx}`;
    params.push(customId);
    paramIdx++;
  }

  query += ` ORDER BY report_end_date DESC, total_earnings DESC LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`;
  params.push(limit, offset);

  const result = await client.query(query, params);

  const countQuery = customId
    ? 'SELECT COUNT(*) as total FROM epn_custom_id_performance WHERE custom_id = $1'
    : 'SELECT COUNT(*) as total FROM epn_custom_id_performance';
  const countResult = await client.query(countQuery, customId ? [customId] : []);

  return {
    rows: result.rows,
    total: parseInt(countResult.rows[0].total),
  };
}

/**
 * Get earnings for a specific custom_id (used for creator dashboard).
 */
async function getEarningsForCustomId(client, customId) {
  const result = await client.query(
    `SELECT
       SUM(total_earnings) as total_earnings,
       SUM(clicks) as total_clicks,
       SUM(sales) as total_sales,
       SUM(items_ordered) as total_items_ordered,
       SUM(transactions) as total_transactions,
       SUM(action_earnings) as total_action_earnings,
       SUM(other_earnings) as total_other_earnings
     FROM epn_custom_id_performance
     WHERE custom_id = $1`,
    [customId]
  );
  return result.rows[0] || null;
}

// ============================================================================
// Legacy compatibility — keep old export names working for admin routes
// ============================================================================

/**
 * importTransactions — wraps importCustomIdPerformance for backward compat.
 * Now accepts startDate/endDate (required) or auto-defaults to last 30 days.
 */
async function importTransactions(client, { startDate, endDate } = {}) {
  // Auto-default dates if not provided
  if (!startDate || !endDate) {
    const end = new Date();
    const start = new Date();
    start.setDate(start.getDate() - 30);
    startDate = start.toISOString().split('T')[0];
    endDate = end.toISOString().split('T')[0];
  }
  return importCustomIdPerformance(client, { startDate, endDate });
}

/**
 * getTransactionSummary — wraps getPerformanceSummary.
 */
async function getTransactionSummary(client, opts = {}) {
  return getPerformanceSummary(client, opts);
}

/**
 * getRawTransactions — wraps getRawPerformance, maps to old shape.
 */
async function getRawTransactions(client, opts = {}) {
  const result = await getRawPerformance(client, opts);
  return { transactions: result.rows, total: result.total };
}

/**
 * List all available reports for debugging — helps confirm which report handles
 * exist on this Impact account.
 */
async function listAvailableReports() {
  const sid = getAccountSID();
  const data = await impactGet(`/Mediapartners/${sid}/Reports`);
  const reports = data.Reports || [];
  return reports.map(r => ({
    name: r.Name,
    id: r.Id,
    category: r.Category,
    apiAccessible: r.ApiAccessible,
    apiRunUri: r.ApiRunUri || null,
  }));
}

export { 
  // New API
  fetchCustomIdPerformance,
  importCustomIdPerformance,
  getPerformanceSummary,
  getRawPerformance,
  getEarningsForCustomId,
  normalizeRow,
  listAvailableReports,

  // Legacy compat (used by admin routes)
  importTransactions,
  getTransactionSummary,
  getRawTransactions,
 };

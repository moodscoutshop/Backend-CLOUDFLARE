/**
 * Cache Service — In-memory data cache with async write-through to Neon PostgreSQL
 *
 * Eliminates repeated database round-trips by caching frequently-read data:
 *   - Active creator referral codes (used for verification on every product click)
 *   - System settings (commission rates, cooldown days — rarely change)
 *   - User referral settings (per-session lookups)
 *
 * Write-through strategy:
 *   1. Update the in-memory cache immediately (instant response to frontend)
 *   2. Commit to Neon DB asynchronously (don't block the client)
 *   3. On DB write failure, log the error — cache stays in sync on next warmup
 *
 * The cache is warmed up once on server start and refreshed periodically.
 */

const DEFAULT_REFERRAL_CODE = 'moodscout';

class DataCache {
  constructor() {
    // code (lowercase) -> { userId, displayName, email, isActive }
    this.creatorCodes = new Map();

    // key -> { value, description, updated_at }
    this.systemSettings = new Map();

    // "user:<id>" or "cookie:<cookieId>" -> settings row object
    this.userSettings = new Map();

    this._pool = null;
    this._warmupInterval = null;
    this._ready = false;
  }

  /**
   * Bind to a pg.Pool so background writes can use it.
   */
  init(pool) {
    this._pool = pool;
  }

  /**
   * Load frequently-read data from DB into cache.
   * Called once on server start and then periodically.
   */
  async warmup(pool) {
    const p = pool || this._pool;
    if (!p) return;

    try {
      // 1. Load all active creator referral codes
      const codesResult = await p.query(
        `SELECT crc.referral_code, crc.user_id, crc.is_active, u.display_name, u.email
         FROM creator_referral_codes crc
         JOIN users u ON u.id = crc.user_id
         WHERE crc.is_active = TRUE`
      );
      this.creatorCodes.clear();
      for (const row of codesResult.rows) {
        this.creatorCodes.set(row.referral_code, {
          userId: row.user_id,
          displayName: row.display_name,
          email: row.email,
          isActive: true,
        });
      }

      // 2. Load system settings
      const settingsResult = await p.query('SELECT * FROM system_settings ORDER BY key');
      this.systemSettings.clear();
      for (const row of settingsResult.rows) {
        this.systemSettings.set(row.key, {
          value: row.value,
          description: row.description,
          updated_at: row.updated_at,
        });
      }

      this._ready = true;
      console.log(
        `✅ Cache warmed: ${this.creatorCodes.size} creator codes, ${this.systemSettings.size} settings`
      );
    } catch (err) {
      console.error('❌ Cache warmup failed:', err.message);
    }
  }

  /**
   * Start periodic cache refresh (default: every 5 minutes).
   */
  startAutoRefresh(intervalMs = 5 * 60 * 1000) {
    if (this._warmupInterval) clearInterval(this._warmupInterval);
    this._warmupInterval = setInterval(() => this.warmup(), intervalMs);
  }

  stopAutoRefresh() {
    if (this._warmupInterval) {
      clearInterval(this._warmupInterval);
      this._warmupInterval = null;
    }
  }

  // ══════════════════════════════════════════════════════════════
  // READS — served from cache (zero DB queries)
  // ══════════════════════════════════════════════════════════════

  /**
   * Verify a referral code without hitting the database.
   * Returns { valid, type, code, creator? }
   */
  verifyCode(referralCode) {
    const code = (referralCode || '').trim().toLowerCase();

    if (!code || code === DEFAULT_REFERRAL_CODE) {
      return { valid: true, type: 'default', code: code || DEFAULT_REFERRAL_CODE };
    }

    const entry = this.creatorCodes.get(code);
    if (entry && entry.isActive) {
      return { valid: true, type: 'creator', code, creator: entry.displayName };
    }

    return { valid: false, type: 'unknown', code };
  }

  /**
   * Get a system setting value from cache.
   */
  getSetting(key) {
    const entry = this.systemSettings.get(key);
    return entry ? entry.value : null;
  }

  /**
   * Get all system settings from cache as { key: { value, description, updated_at } }.
   */
  getAllSettings() {
    const settings = {};
    for (const [key, val] of this.systemSettings) {
      settings[key] = val;
    }
    return settings;
  }

  /**
   * Get cached user referral settings.
   * Returns the settings object or null if not cached.
   */
  getUserSettings(userId, cookieUserId) {
    const cacheKey = userId ? `user:${userId}` : `cookie:${cookieUserId}`;
    return this.userSettings.get(cacheKey) || null;
  }

  // ══════════════════════════════════════════════════════════════
  // CACHE UPDATES (called alongside or instead of DB writes)
  // ══════════════════════════════════════════════════════════════

  /**
   * Update a creator code in cache.
   */
  setCreatorCode(code, { userId, displayName, email, isActive = true }) {
    this.creatorCodes.set(code, { userId, displayName, email, isActive });
  }

  /**
   * Remove a creator code from cache (e.g., deactivated).
   */
  removeCreatorCode(code) {
    this.creatorCodes.delete(code);
  }

  /**
   * Update a system setting in cache.
   */
  updateSetting(key, value, description) {
    this.systemSettings.set(key, {
      value,
      description: description || this.systemSettings.get(key)?.description,
      updated_at: new Date(),
    });
  }

  /**
   * Cache user referral settings.
   */
  setUserSettings(userId, cookieUserId, settings) {
    const cacheKey = userId ? `user:${userId}` : `cookie:${cookieUserId}`;
    this.userSettings.set(cacheKey, settings);
  }

  /**
   * Remove user settings from cache (e.g., on migration).
   */
  removeUserSettings(userId, cookieUserId) {
    if (userId) this.userSettings.delete(`user:${userId}`);
    if (cookieUserId) this.userSettings.delete(`cookie:${cookieUserId}`);
  }

  // ══════════════════════════════════════════════════════════════
  // ASYNC WRITE-THROUGH — fire-and-forget DB writes
  // ══════════════════════════════════════════════════════════════

  /**
   * Queue a DB write without blocking the caller.
   * Updates cache immediately; writes to DB in background.
   *
   * @param {Function} writeFn - async (pool) => { ... } — the DB write logic
   */
  asyncWrite(writeFn) {
    if (!this._pool) {
      console.warn('⚠ Cache asyncWrite called without pool — skipping DB write');
      return;
    }

    // Fire and forget
    setImmediate(async () => {
      try {
        await writeFn(this._pool);
      } catch (err) {
        console.error('❌ Async DB write failed:', err.message);
      }
    });
  }

  get isReady() {
    return this._ready;
  }
}

// Singleton
const dataCache = new DataCache();

module.exports = dataCache;

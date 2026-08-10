/**
 * Cache Service — In-memory data cache with async write-through to Neon PostgreSQL
 * Cloudflare Workers Edition
 *
 * Eliminates repeated database round-trips by caching frequently-read data:
 *   - Active creator referral codes (used for verification on every product click)
 *   - System settings (commission rates, cooldown days — rarely change)
 *   - User referral settings (per-session lookups)
 *
 * Write-through strategy:
 *   1. Update the in-memory cache immediately (instant response to frontend)
 *   2. Commit to Neon DB asynchronously via ctx.waitUntil()
 *
 * Workers do not have a persistent setInterval. Cache warmup happens lazy
 * per-request with a 5-minute TTL check.
 */

const DEFAULT_REFERRAL_CODE = 'moodscout';
const CACHE_TTL_MS = 5 * 60 * 1000;

class DataCache {
  constructor() {
    this.creatorCodes = new Map();
    this.systemSettings = new Map();
    this.userSettings = new Map();

    this._pool = null;
    this._lastWarmup = 0;
    this._warmupPromise = null;
  }

  /**
   * Bind to a pg.Pool equivalent (getClient factory).
   */
  init(pool) {
    this._pool = pool;
  }

  /**
   * Load frequently-read data from DB into cache.
   * Uses a TTL to avoid hammering the DB on every request in a busy worker.
   */
  async warmup(pool) {
    const p = pool || this._pool;
    if (!p) return;

    // Only warmup if TTL expired
    if (Date.now() - this._lastWarmup < CACHE_TTL_MS) {
      return;
    }

    // Deduplicate concurrent warmup requests
    if (this._warmupPromise) {
      return this._warmupPromise;
    }

    this._warmupPromise = (async () => {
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

        this._lastWarmup = Date.now();
        console.log(`✅ Cache warmed: ${this.creatorCodes.size} creator codes, ${this.systemSettings.size} settings`);
      } catch (err) {
        console.error('❌ Cache warmup failed:', err.message);
      } finally {
        this._warmupPromise = null;
      }
    })();

    return this._warmupPromise;
  }

  // ══════════════════════════════════════════════════════════════
  // READS — served from cache
  // ══════════════════════════════════════════════════════════════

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

  getSetting(key) {
    const entry = this.systemSettings.get(key);
    return entry ? entry.value : null;
  }

  getAllSettings() {
    const settings = {};
    for (const [key, val] of this.systemSettings) {
      settings[key] = val;
    }
    return settings;
  }

  getUserSettings(userId, cookieUserId) {
    const cacheKey = userId ? `user:${userId}` : `cookie:${cookieUserId}`;
    return this.userSettings.get(cacheKey) || null;
  }

  // ══════════════════════════════════════════════════════════════
  // CACHE UPDATES
  // ══════════════════════════════════════════════════════════════

  setCreatorCode(code, { userId, displayName, email, isActive = true }) {
    this.creatorCodes.set(code, { userId, displayName, email, isActive });
  }

  removeCreatorCode(code) {
    this.creatorCodes.delete(code);
  }

  updateSetting(key, value, description) {
    this.systemSettings.set(key, {
      value,
      description: description || this.systemSettings.get(key)?.description,
      updated_at: new Date(),
    });
  }

  setUserSettings(userId, cookieUserId, settings) {
    const cacheKey = userId ? `user:${userId}` : `cookie:${cookieUserId}`;
    this.userSettings.set(cacheKey, settings);
  }

  removeUserSettings(userId, cookieUserId) {
    if (userId) this.userSettings.delete(`user:${userId}`);
    if (cookieUserId) this.userSettings.delete(`cookie:${cookieUserId}`);
  }

  // ══════════════════════════════════════════════════════════════
  // ASYNC WRITE-THROUGH — fire-and-forget DB writes via waitUntil
  // ══════════════════════════════════════════════════════════════

  /**
   * Queue a DB write without blocking the caller.
   * Updates cache immediately; writes to DB in background using ctx.waitUntil()
   *
   * @param {object} c - Hono context
   * @param {Function} writeFn - async (pool) => { ... }
   */
  asyncWrite(c, writeFn) {
    if (!this._pool) {
      console.warn('⚠ Cache asyncWrite called without pool — skipping DB write');
      return;
    }

    if (c && c.executionCtx && c.executionCtx.waitUntil) {
      c.executionCtx.waitUntil(
        writeFn(this._pool).catch(err => {
          console.error('❌ Async DB write failed:', err.message);
        })
      );
    } else {
      // Fallback if no context provided
      writeFn(this._pool).catch(err => {
        console.error('❌ Async DB write failed:', err.message);
      });
    }
  }

  get isReady() {
    return this._lastWarmup > 0;
  }
}

// Singleton
const dataCache = new DataCache();

export default dataCache;

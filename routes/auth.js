/**
 * Auth Routes — User sync + Admin login
 * 
 * POST /api/auth/sync         — Sync Firebase user to PostgreSQL (called after login)
 * POST /api/auth/admin/login  — Admin credential login (separate from Firebase)
 * GET  /api/auth/admin/verify — Verify admin session
 * GET  /api/auth/me           — Get current user profile
 */
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcrypt');
const { requireFirebaseUser } = require('../middleware/verifyFirebaseUser');
const { verifyAdmin, ADMIN_JWT_SECRET } = require('../middleware/verifyAdmin');

const router = express.Router();

/**
 * Initialize auth routes with a database client factory
 * @param {Function} getClient - async function that returns a connected pg Client
 */
function createAuthRoutes(getClient) {

  // ─── Sync Firebase user to PostgreSQL ───────────────────────────
  router.post('/sync', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const { uid, email, name, picture } = req.user;
      const displayName = name || req.body.displayName || email?.split('@')[0] || 'User';

      const result = await client.query(
        `INSERT INTO users (firebase_uid, email, display_name, photo_url, last_login)
         VALUES ($1, $2, $3, $4, NOW())
         ON CONFLICT (firebase_uid)
         DO UPDATE SET
           email = EXCLUDED.email,
           display_name = EXCLUDED.display_name,
           photo_url = EXCLUDED.photo_url,
           last_login = NOW()
         RETURNING id, firebase_uid, email, display_name, photo_url, created_at, last_login, role`,
        [uid, email || null, displayName, picture || null]
      );

      res.json({ user: result.rows[0] });
    } catch (error) {
      console.error('❌ User sync error:', error.message);
      res.status(500).json({ error: 'Failed to sync user' });
    } finally {
      await client.end();
    }
  });

  // ─── Get current user profile ───────────────────────────────────
  router.get('/me', requireFirebaseUser, async (req, res) => {
    const client = await getClient();
    try {
      const result = await client.query(
        'SELECT id, firebase_uid, email, display_name, photo_url, created_at, last_login, role FROM users WHERE firebase_uid = $1',
        [req.user.uid]
      );
      if (result.rows.length === 0) {
        return res.status(404).json({ error: 'User not found. Please sync first.' });
      }
      res.json({ user: result.rows[0] });
    } catch (error) {
      console.error('❌ Get user error:', error.message);
      res.status(500).json({ error: 'Failed to get user' });
    } finally {
      await client.end();
    }
  });

  // ─── Admin Login (NOT Firebase) ─────────────────────────────────
  router.post('/admin/login', async (req, res) => {
    const { username, password } = req.body;

    if (!username || !password) {
      return res.status(400).json({ error: 'Username and password required' });
    }

    // Validate against env vars
    const adminUsername = process.env.ADMIN_USERNAME || 'admin';
    const adminPasswordHash = process.env.ADMIN_PASSWORD_HASH;

    if (username !== adminUsername) {
      return res.status(401).json({ error: 'Invalid credentials' });
    }

    try {
      const passwordValid = await bcrypt.compare(password, adminPasswordHash);
      if (!passwordValid) {
        return res.status(401).json({ error: 'Invalid credentials' });
      }

      // Issue admin JWT (expires in 24h)
      const token = jwt.sign(
        { username: adminUsername, role: 'admin' },
        ADMIN_JWT_SECRET,
        { expiresIn: '24h' }
      );

      res.json({ token, message: 'Admin login successful' });
    } catch (error) {
      console.error('❌ Admin login error:', error.message);
      res.status(500).json({ error: 'Login failed' });
    }
  });

  // ─── Verify Admin Session ──────────────────────────────────────
  router.get('/admin/verify', verifyAdmin, (req, res) => {
    res.json({ valid: true, admin: req.admin });
  });

  return router;
}

module.exports = createAuthRoutes;

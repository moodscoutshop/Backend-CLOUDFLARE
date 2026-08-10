import { Hono } from 'hono';
import bcrypt from 'bcryptjs';
import { SignJWT } from 'jose';
import { requireFirebaseUser } from '../middleware/verifyFirebaseUser.js';
import { verifyAdmin } from '../middleware/verifyAdmin.js';

const auth = new Hono();

// POST /api/auth/sync — Sync Firebase user to PostgreSQL
auth.post('/sync', requireFirebaseUser, async (c) => {
  const client = c.env.DB;
  const user = c.get('user');
  
  if (!user) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  try {
    const { uid, email, name, picture } = user;
    const body = await c.req.json().catch(() => ({}));
    const displayName = name || body.displayName || email?.split('@')[0] || 'User';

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

    return c.json({ user: result.rows[0] });
  } catch (error) {
    console.error('❌ User sync error:', error.message);
    return c.json({ error: 'Failed to sync user' }, 500);
  }
});

// GET /api/auth/me — Get current user profile
auth.get('/me', requireFirebaseUser, async (c) => {
  const client = c.env.DB;
  const user = c.get('user');
  
  if (!user) {
    return c.json({ error: 'Unauthorized' }, 401);
  }

  try {
    const result = await client.query(
      'SELECT id, firebase_uid, email, display_name, photo_url, created_at, last_login, role FROM users WHERE firebase_uid = $1',
      [user.uid]
    );
    if (result.rows.length === 0) {
      return c.json({ error: 'User not found. Please sync first.' }, 404);
    }
    return c.json({ user: result.rows[0] });
  } catch (error) {
    console.error('❌ Get user error:', error.message);
    return c.json({ error: 'Failed to get user' }, 500);
  }
});

// POST /api/auth/admin/login — Admin credential login (NOT Firebase)
auth.post('/admin/login', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { username, password } = body;

  if (!username || !password) {
    return c.json({ error: 'Username and password required' }, 400);
  }

  const adminUsername = c.env.ADMIN_USERNAME || 'admin';
  const adminPasswordHash = c.env.ADMIN_PASSWORD_HASH;

  if (username !== adminUsername) {
    return c.json({ error: 'Invalid credentials' }, 401);
  }

  if (!adminPasswordHash) {
    console.error('❌ Missing ADMIN_PASSWORD_HASH in environment');
    return c.json({ error: 'Server configuration error' }, 500);
  }

  try {
    const passwordValid = await bcrypt.compare(password, adminPasswordHash);
    if (!passwordValid) {
      return c.json({ error: 'Invalid credentials' }, 401);
    }

    const secret = c.env.ADMIN_JWT_SECRET || 'moodscout-admin-secret-change-me';
    const secretKey = new TextEncoder().encode(secret);

    // Issue admin JWT (expires in 24h) using jose
    const token = await new SignJWT({ username: adminUsername, role: 'admin' })
      .setProtectedHeader({ alg: 'HS256' })
      .setExpirationTime('24h')
      .sign(secretKey);

    return c.json({ token, message: 'Admin login successful' });
  } catch (error) {
    console.error('❌ Admin login error:', error.message);
    return c.json({ error: 'Login failed' }, 500);
  }
});

// GET /api/auth/admin/verify — Verify admin session
auth.get('/admin/verify', verifyAdmin, (c) => {
  const admin = c.get('admin');
  return c.json({ valid: true, admin });
});

export default auth;

/**
 * Admin Verification Middleware (Hono / Cloudflare Workers Edition)
 * 
 * Validates admin JWT tokens issued by the admin login endpoint.
 * Replaces `jsonwebtoken` with `jose` (Web Crypto API).
 */

import { jwtVerify } from 'jose';

/**
 * Hono middleware to verify admin token.
 * 
 * @param {object} c - Hono context
 * @param {Function} next - Next middleware
 */
export async function verifyAdmin(c, next) {
  let token = null;

  // Check for admin token in Authorization header
  const authHeader = c.req.header('authorization');
  if (authHeader && authHeader.startsWith('Admin ')) {
    token = authHeader.split('Admin ')[1];
  }

  // Fallback: check cookie (using Hono's cookie parser if available, or manual)
  if (!token) {
    const cookieHeader = c.req.header('cookie');
    if (cookieHeader) {
      const cookies = cookieHeader.split(';').reduce((acc, cStr) => {
        const [key, val] = cStr.trim().split('=');
        acc[key] = val;
        return acc;
      }, {});
      token = cookies['admin_token'];
    }
  }

  if (!token) {
    return c.json({ error: 'Admin authentication required' }, 401);
  }

  const secret = c.env.ADMIN_JWT_SECRET || 'moodscout-admin-secret-change-me';

  try {
    const encoder = new TextEncoder();
    const { payload } = await jwtVerify(token, encoder.encode(secret));
    
    if (payload.role !== 'admin') {
      return c.json({ error: 'Insufficient permissions' }, 403);
    }
    
    // Store admin info in Hono context
    c.set('admin', payload);
    await next();
  } catch (error) {
    console.warn('⚠️ Admin token verification failed:', error.message);
    return c.json({ error: 'Invalid or expired admin token' }, 401);
  }
}

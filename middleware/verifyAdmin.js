/**
 * Admin Verification Middleware
 * 
 * Validates admin JWT tokens issued by the admin login endpoint.
 * Admin auth is SEPARATE from Firebase — uses its own JWT system.
 */
const jwt = require('jsonwebtoken');

const ADMIN_JWT_SECRET = process.env.ADMIN_JWT_SECRET || 'moodscout-admin-secret-change-me';

function verifyAdmin(req, res, next) {
  // Check for admin token in Authorization header or cookie
  let token = null;

  const authHeader = req.headers.authorization;
  if (authHeader && authHeader.startsWith('Admin ')) {
    token = authHeader.split('Admin ')[1];
  }

  // Fallback: check cookie
  if (!token && req.headers.cookie) {
    const cookies = req.headers.cookie.split(';').reduce((acc, c) => {
      const [key, val] = c.trim().split('=');
      acc[key] = val;
      return acc;
    }, {});
    token = cookies['admin_token'];
  }

  if (!token) {
    return res.status(401).json({ error: 'Admin authentication required' });
  }

  try {
    const decoded = jwt.verify(token, ADMIN_JWT_SECRET);
    if (decoded.role !== 'admin') {
      return res.status(403).json({ error: 'Insufficient permissions' });
    }
    req.admin = decoded;
    next();
  } catch (error) {
    console.warn('⚠️ Admin token verification failed:', error.message);
    return res.status(401).json({ error: 'Invalid or expired admin token' });
  }
}

module.exports = { verifyAdmin, ADMIN_JWT_SECRET };

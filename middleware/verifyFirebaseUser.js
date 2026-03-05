/**
 * Firebase User Verification Middleware
 * 
 * Verifies Firebase ID tokens from the Authorization header.
 * If valid → attaches req.user with decoded token.
 * If missing/invalid → continues WITHOUT blocking (public access allowed).
 */
const admin = require('../services/firebase-admin');

async function verifyFirebaseUser(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    // No token → anonymous user, continue normally
    req.user = null;
    return next();
  }

  const idToken = authHeader.split('Bearer ')[1];

  try {
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    req.user = decodedToken;
  } catch (error) {
    console.warn('⚠️ Firebase token verification failed:', error.message);
    req.user = null;
  }

  next();
}

/**
 * Require authentication middleware
 * Unlike verifyFirebaseUser, this BLOCKS unauthenticated requests.
 */
async function requireFirebaseUser(req, res, next) {
  const authHeader = req.headers.authorization;

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Authentication required' });
  }

  const idToken = authHeader.split('Bearer ')[1];

  try {
    const decodedToken = await admin.auth().verifyIdToken(idToken);
    req.user = decodedToken;
    next();
  } catch (error) {
    console.warn('⚠️ Firebase token verification failed:', error.message);
    return res.status(401).json({ error: 'Invalid or expired token' });
  }
}

module.exports = { verifyFirebaseUser, requireFirebaseUser };

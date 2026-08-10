/**
 * Firebase User Verification Middleware (Hono / Cloudflare Workers Edition)
 *
 * Verifies Firebase ID tokens from the Authorization header using the REST API.
 * If valid → attaches c.set('user', decodedToken).
 * If missing/invalid → continues WITHOUT blocking (public access allowed).
 */

import { verifyFirebaseIdToken, isFirebaseConfigured } from '../services/firebase-auth.js';

/**
 * Optional authentication middleware
 */
export async function verifyFirebaseUser(c, next) {
  const authHeader = c.req.header('authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    // No token → anonymous user, continue normally
    c.set('user', null);
    return next();
  }

  if (!isFirebaseConfigured(c.env)) {
    console.warn('⚠️ Firebase is not configured (missing FIREBASE_PROJECT_ID); treating request as anonymous');
    c.set('user', null);
    return next();
  }

  const idToken = authHeader.split('Bearer ')[1];
  const projectId = c.env.FIREBASE_PROJECT_ID;

  try {
    const decodedToken = await verifyFirebaseIdToken(idToken, projectId);
    c.set('user', decodedToken);
  } catch (error) {
    console.warn('⚠️ Firebase token verification failed:', error.message);
    c.set('user', null);
  }

  await next();
}

/**
 * Require authentication middleware
 * Unlike verifyFirebaseUser, this BLOCKS unauthenticated requests.
 */
export async function requireFirebaseUser(c, next) {
  if (!isFirebaseConfigured(c.env)) {
    return c.json({
      error: 'Authentication service unavailable',
      detail: 'Firebase is not configured. Set FIREBASE_PROJECT_ID in env.',
    }, 503);
  }

  const authHeader = c.req.header('authorization');

  if (!authHeader || !authHeader.startsWith('Bearer ')) {
    return c.json({ error: 'Authentication required' }, 401);
  }

  const idToken = authHeader.split('Bearer ')[1];
  const projectId = c.env.FIREBASE_PROJECT_ID;

  try {
    const decodedToken = await verifyFirebaseIdToken(idToken, projectId);
    c.set('user', decodedToken);
    await next();
  } catch (error) {
    console.warn('⚠️ Firebase token verification failed:', error.message);
    return c.json({ error: 'Invalid or expired token' }, 401);
  }
}

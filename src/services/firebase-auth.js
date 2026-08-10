/**
 * Firebase ID Token Verification for Cloudflare Workers.
 *
 * Replaces firebase-admin SDK with REST-based verification using
 * Google's public keys and Web Crypto API.
 *
 * The verification flow:
 * 1. Fetch Google public certificates (cached with TTL)
 * 2. Decode JWT header to find the key ID (kid)
 * 3. Import the matching public key via Web Crypto
 * 4. Verify the JWT signature
 * 5. Validate claims (iss, aud, exp, iat, sub)
 */

const GOOGLE_CERTS_URL = 'https://www.googleapis.com/robot/v1/metadata/x509/securetoken@system.gserviceaccount.com';

// In-memory cache for Google public keys
let cachedCerts = null;
let certsExpiry = 0;

/**
 * Fetch Google's public signing certificates, with caching.
 * @returns {Promise<Object>} Map of kid -> PEM certificate
 */
async function getGoogleCerts() {
  if (cachedCerts && Date.now() < certsExpiry) {
    return cachedCerts;
  }

  const response = await fetch(GOOGLE_CERTS_URL);
  if (!response.ok) {
    throw new Error(`Failed to fetch Google certs: ${response.status}`);
  }

  // Parse Cache-Control for max-age
  const cacheControl = response.headers.get('cache-control') || '';
  const maxAgeMatch = cacheControl.match(/max-age=(\d+)/);
  const maxAge = maxAgeMatch ? parseInt(maxAgeMatch[1]) * 1000 : 3600000; // default 1 hour

  cachedCerts = await response.json();
  certsExpiry = Date.now() + maxAge;

  return cachedCerts;
}

/**
 * Convert PEM certificate to CryptoKey for verification.
 * @param {string} pem - PEM-encoded X.509 certificate
 * @returns {Promise<CryptoKey>}
 */
async function pemToCryptoKey(pem) {
  // Extract the base64 content between BEGIN/END markers
  const pemBody = pem
    .replace(/-----BEGIN CERTIFICATE-----/g, '')
    .replace(/-----END CERTIFICATE-----/g, '')
    .replace(/\s/g, '');

  const binaryDer = Uint8Array.from(atob(pemBody), c => c.charCodeAt(0));

  // Import as X.509 certificate — we need to extract the public key
  // Workers support importing SPKI keys. We need to extract SPKI from X.509.
  // However, the Web Crypto API in Workers doesn't directly parse X.509 certs.
  // We'll use the jose library for this instead.
  //
  // Actually, let's use jose's createRemoteJWKSet or import the key.
  // For simplicity and reliability, we'll use jose for JWT verification.
  throw new Error('Use jose-based verification instead');
}

/**
 * Verify a Firebase ID token.
 *
 * @param {string} idToken - The Firebase ID token (JWT)
 * @param {string} projectId - Firebase project ID
 * @returns {Promise<Object>} Decoded token payload
 * @throws {Error} If verification fails
 */
export async function verifyFirebaseIdToken(idToken, projectId) {
  if (!idToken || !projectId) {
    throw new Error('idToken and projectId are required');
  }

  // Use jose for JWT verification
  const { jwtVerify, createRemoteJWKSet, importX509, decodeProtectedHeader } = await import('jose');

  // Decode header to get kid
  const header = decodeProtectedHeader(idToken);
  if (header.alg !== 'RS256') {
    throw new Error(`Unexpected algorithm: ${header.alg}`);
  }

  // Fetch Google public certs
  const certs = await getGoogleCerts();
  const certPem = certs[header.kid];
  if (!certPem) {
    throw new Error(`No matching certificate for kid: ${header.kid}`);
  }

  // Import the X.509 certificate as a CryptoKey
  const publicKey = await importX509(certPem, 'RS256');

  // Verify the token
  const { payload } = await jwtVerify(idToken, publicKey, {
    issuer: `https://securetoken.google.com/${projectId}`,
    audience: projectId,
  });

  // Additional Firebase-specific validations
  if (!payload.sub || typeof payload.sub !== 'string' || payload.sub.length === 0) {
    throw new Error('Token must contain a non-empty sub (subject) claim');
  }

  // Return decoded token in firebase-admin compatible format
  return {
    uid: payload.sub,
    email: payload.email || null,
    email_verified: payload.email_verified || false,
    name: payload.name || null,
    picture: payload.picture || null,
    auth_time: payload.auth_time,
    iss: payload.iss,
    aud: payload.aud,
    exp: payload.exp,
    iat: payload.iat,
    sub: payload.sub,
    firebase: payload.firebase || {},
  };
}

/**
 * Check if Firebase auth is configured (i.e., project ID is available).
 * @param {object} env - Cloudflare Worker env bindings
 * @returns {boolean}
 */
export function isFirebaseConfigured(env) {
  return !!(env?.FIREBASE_PROJECT_ID);
}

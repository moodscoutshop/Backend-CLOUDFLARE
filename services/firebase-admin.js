/**
 * Firebase Admin SDK initialization
 *
 * Credentials (in order of preference):
 * 1. FIREBASE_SERVICE_ACCOUNT env var — full JSON string (optional override)
 * 2. GOOGLE_APPLICATION_CREDENTIALS path (if set)
 * 3. Bundled/local service-account.json (same approach as prior Vercel deploys
 *    on version-5* branches, which shipped this file in the repo)
 *
 * Important: do NOT throw at module load time. A hard require() of a missing
 * JSON file crashes the whole Vercel function before CORS headers are set,
 * which browsers surface as a misleading CORS / Network Error on public
 * routes like /api/blog.
 */
const admin = require('firebase-admin');
const fs = require('fs');
const path = require('path');

function normalizeServiceAccount(parsed) {
  if (parsed && typeof parsed.private_key === 'string') {
    // Vercel / dotenv often store private_key with literal \n sequences
    parsed.private_key = parsed.private_key.replace(/\\n/g, '\n');
  }
  return parsed;
}

function loadServiceAccount() {
  // 1) Prefer env var JSON (optional production override)
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (raw && String(raw).trim()) {
    try {
      return normalizeServiceAccount(JSON.parse(raw));
    } catch (err) {
      throw new Error(
        `FIREBASE_SERVICE_ACCOUNT is set but is not valid JSON: ${err.message}`
      );
    }
  }

  // 2) Standard Google credentials path, if provided
  const gacPath = process.env.GOOGLE_APPLICATION_CREDENTIALS;
  if (gacPath && fs.existsSync(gacPath)) {
    return normalizeServiceAccount(
      JSON.parse(fs.readFileSync(gacPath, 'utf8'))
    );
  }

  // 3) Bundled/local file (prior Vercel deploys relied on this being present)
  const candidates = [
    path.join(__dirname, '..', 'service-account.json'),
    path.join(process.cwd(), 'service-account.json'),
  ];
  for (const serviceAccountPath of candidates) {
    if (fs.existsSync(serviceAccountPath)) {
      return normalizeServiceAccount(
        JSON.parse(fs.readFileSync(serviceAccountPath, 'utf8'))
      );
    }
  }

  throw new Error(
    'Firebase Admin credentials not found. Provide FIREBASE_SERVICE_ACCOUNT, ' +
      'GOOGLE_APPLICATION_CREDENTIALS, or service-account.json in the Backend root.'
  );
}

if (!admin.apps.length) {
  try {
    const serviceAccount = loadServiceAccount();
    admin.initializeApp({
      credential: admin.credential.cert(serviceAccount),
    });
    console.log('✅ Firebase Admin initialized');
  } catch (err) {
    // Do not crash the whole process on boot — public routes (blog, health, etc.)
    // should still work. Auth middleware will return 503 if admin was never init'd.
    console.error('❌ Firebase Admin failed to initialize:', err.message);
  }
}

module.exports = admin;

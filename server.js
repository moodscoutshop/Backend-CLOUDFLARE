const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { Pool } = require('pg');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
require('dotenv').config();
const fetch = require('node-fetch');
const dataCache = require('./services/cache-service');
const logger = require('./utils/logger');

// ─── Debug mode gate ──────────────────────────────────────────────
// When DEBUG_MODE is not 'true', silence verbose console output (log/info/debug)
// across the whole backend so debug noise stays off the terminal. warn/error
// always remain visible. Server logs never reach the client regardless.
if (!logger.enabled) {
  console.log = () => {};
  console.info = () => {};
  console.debug = () => {};
}

const { PLANS } = require('./config/plans.config');
const { getRequestContext } = require('./middleware/requestContext');
const SubscriptionService = require('./services/subscription-service');
const { configureShopifyProductSync } = require('./services/shopifyProductSync');
const { configureDBProductSearch, searchProductsFromDB } = require('./services/dbProductSearch');

// Import custom services - Node.js only (no Python dependency)
const { analyzeImageWithGemini, analyzeImageBufferWithGemini, explainProductRelevance } = require('./services/gemini-service');
const { createGridFromDirectory, createImageGridFromBuffers, isVercel } = require('./services/image-grid-service');
const { scoreAndRankProducts, calculateProductScore } = require('./services/scoring-service');
const { scrapePinterestBoard, isPinterestUrl } = require('./services/pinterest-scraper');
const scrapeWithRetry = require('./services/scrapeWithRetry');

// ===========================================================================
// ZART SCRAPE
// ============================================================================
// const { 
//   searchZart, 
//   searchZartCombinedParallel, 
//   searchZartBatchedParallel, 
//   enrichProductsWithStream,
//   enrichSingleProduct,
//   NO_IMAGE_PLACEHOLDER,
//   DEFAULT_CONCURRENCY 
// } = require('./services/zart-scraper');

// ============================================================================
// eBay API Service (New)
// ============================================================================
const {
  searchEbay,
  searchEbayWithKeywords,
  getItemDetails,
  enrichProductsWithDetails,
  generateEbayWidgetEmbed,
  getEbayCategories,
  getAccessToken,
} = require('./services/ebay-service');

// Placeholder image for products without images
const NO_IMAGE_PLACEHOLDER = 'https://www.freeiconspng.com/uploads/no-image-icon-6.png';

const { getBrowser, closeBrowser } = require('./services/puppeteer-service');
const multer = require('multer');

const app = express();

// Multer for multipart image uploads (memory storage for visual search)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 10 * 1024 * 1024 }, // 10MB per file
  fileFilter: (req, file, cb) => {
    const allowed = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
    if (allowed.includes(file.mimetype)) {
      cb(null, true);
    } else {
      cb(new Error('Invalid file type. Use JPEG, PNG, WebP or GIF.'), false);
    }
  }
});
const PORT = process.env.PORT || 5000;

// Middleware
// Explicit origins so browser CORS works even if a route errors mid-flight.
// When the process crashes on boot (e.g. missing Firebase creds), no CORS
// headers are sent at all — that is what browsers report as a "CORS error".
const allowedOrigins = [
  'https://www.moodscout.shop',
  'https://moodscout.shop',
  'http://localhost:3000',
  'http://127.0.0.1:3000',
];
if (process.env.FRONTEND_URL) {
  allowedOrigins.push(String(process.env.FRONTEND_URL).replace(/\/$/, ''));
}
app.use(cors({
  origin(origin, callback) {
    // Allow non-browser clients (no Origin) and known frontends
    if (!origin || allowedOrigins.includes(origin) || process.env.NODE_ENV !== 'production') {
      return callback(null, true);
    }
    return callback(null, allowedOrigins.includes(origin));
  },
  credentials: true,
}));
app.use('/webhooks', bodyParser.raw({ type: '*/*' }));
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ limit: '50mb', extended: true }));

// Serve static files from pinterest_downloads directory
app.use('/pinterest_downloads', express.static('pinterest_downloads'));

// ============================================================================
// DATABASE CONNECTION POOL + IN-MEMORY CACHE
// ============================================================================
// Uses a shared pg.Pool instead of per-request Client connections.
// Eliminates TCP/SSL handshake overhead on every request (critical for Neon).
// getClient() returns a pool client whose .end() calls .release() for
// backward compatibility with all existing route code.
// ============================================================================
const poolConfig = (() => {
  let config = {};
  if (process.env.DB_CONNECTION_STRING && process.env.DB_CONNECTION_STRING.trim()) {
    config.connectionString = process.env.DB_CONNECTION_STRING;
    config.ssl = { rejectUnauthorized: false };
  } else {
    config.user = process.env.DB_USER || 'postgres';
    config.password = process.env.DB_PASSWORD || 'postgres';
    config.host = process.env.DB_HOST || 'localhost';
    config.port = parseInt(process.env.DB_PORT || '5432');
    config.database = process.env.DB_NAME || 'my_app_db';
    if (config.host !== 'localhost' && config.host !== '127.0.0.1') {
      config.ssl = { rejectUnauthorized: false };
    }
  }
  config.max = 10;                // max pooled connections
  config.idleTimeoutMillis = 30000; // close idle connections after 30s
  config.connectionTimeoutMillis = 10000;
  return config;
})();

const pool = new Pool(poolConfig);

// Bind the cache to the pool so it can do background writes
dataCache.init(pool);

/**
 * Get a database client from the pool.
 * Returns a lightweight wrapper so existing route code (try/finally { await client.end() })
 * keeps working — wrapper.end() calls pgClient.release() once.
 *
 * Crucially, we do NOT mutate pgClient.end itself.  pg-pool calls pgClient.end()
 * internally during idle-timeout cleanup to close the TCP connection; if we had
 * replaced that method with release(), the pool would double-release and crash.
 */
const getClient = async () => {
  const pgClient = await pool.connect();
  let released = false;
  return {
    query: (...args) => pgClient.query(...args),
    end: () => {
      if (!released) {
        released = true;
        pgClient.release();
      }
    },
  };
};

configureShopifyProductSync({ getClient });
configureDBProductSearch({ getClient });

const subscriptionService = new SubscriptionService(getClient);

// Test database connection + warm the cache
let connectionTested = false;
const testConnection = async () => {
  if (connectionTested) return;
  try {
    const res = await pool.query('SELECT 1');
    console.log('✅ Connected to PostgreSQL database: neondb (pooled)');
    connectionTested = true;

    // Warm the in-memory cache with creator codes & system settings
    await dataCache.warmup(pool);
    dataCache.startAutoRefresh(); // refresh every 5 min
  } catch (err) {
    console.error('❌ Error connecting to PostgreSQL:', err.message);
  }
};

// ============================================================================
// SSE HELPER FUNCTIONS
// ============================================================================

/**
 * Send SSE event to client
 */
function sendSSE(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

/**
 * Send progress update to client
 * @param {Response} res - Express response
 * @param {string} phase - Current phase (pinterest, grid, analysis, products, enriching)
 * @param {number} progress - Progress percentage (0-100)
 * @param {string} subStep - Detailed sub-step message
 * @param {Object} extra - Additional data (e.g., current/total for items)
 */
function sendProgress(res, phase, progress, subStep, extra = {}) {
  sendSSE(res, 'progress', {
    phase,
    progress: Math.min(100, Math.max(0, progress)),
    subStep,
    ...extra
  });
}

function buildLimitReachedPayload() {
  return {
    success: false,
    code: 'LIMIT_REACHED',
    upgradeRequired: true,
    error: 'LIMIT_REACHED',
    message: `You have reached your ${PLANS.FREE.usageLimit} searches/month limit. Upgrade to continue.`,
  };
}

function isUsageLimitDisabled() {
  const raw = String(process.env.DISABLE_USAGE_LIMITS || '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

async function enforceShopifySearchAccess(req) {
  const auth = resolveAuthenticatedShop(req, { allowWebsite: true });
  if (!auth.ok) {
    return {
      context: { source: 'shopify', shopId: null },
      allowed: false,
      usage: null,
      status: auth.status || 401,
      response: {
        success: false,
        code: 'UNAUTHORIZED_SHOP',
        message: auth.error || 'Unauthorized shop request',
      },
    };
  }

  if (auth.source === 'website') {
    return { context: { source: 'website' }, allowed: true, usage: null };
  }

  const shopId = auth.shopId;
  const context = { source: 'shopify', shopId };
  const usage = await subscriptionService.ensureBillingStatus(shopId);

  if (!isUsageLimitDisabled() && subscriptionService.isLimitReached(usage)) {
    return {
      context,
      allowed: false,
      usage,
      response: buildLimitReachedPayload(),
    };
  }

  return {
    context,
    allowed: true,
    usage,
  };
}

async function recordShopifySearchUsage(access) {
  if (!access || access.context?.source !== 'shopify') {
    return;
  }
  try {
    await subscriptionService.incrementUsage(access.context.shopId);
  } catch (error) {
    console.warn(`[Subscription] Usage tracking skipped for ${access.context.shopId}: ${error.message}`);
  }
}

function hasValidInternalToken(req) {
  const expected = process.env.MOODSCOUT_INTERNAL_API_TOKEN;
  if (!expected) {
    return false;
  }

  const incoming = String(req.headers['x-moodscout-internal-token'] || '').trim();
  return incoming && incoming === expected;
}

function getRawRequestedShop(req) {
  const fromHeader = String(
    req.headers['x-shopify-shop-domain'] ||
    req.headers['x-shop-domain'] ||
    req.headers['x-shop-domain-id'] ||
    ''
  ).trim();
  const fromQuery = String(req.query?.shopDomain || req.query?.shop || '').trim();
  const fromBody = String(req.body?.shopDomain || req.body?.shop || '').trim();
  return fromHeader || fromQuery || fromBody || '';
}

function verifySignedShopHeaders(req) {
  const expectedToken = process.env.MOODSCOUT_INTERNAL_API_TOKEN;
  const shopDomain = String(req.headers['x-moodscout-shop-domain'] || '').trim();
  const timestamp = String(req.headers['x-moodscout-shop-ts'] || '').trim();
  const signature = String(req.headers['x-moodscout-shop-sig'] || '').trim();
  const hasSignedHeaders = !!(shopDomain || timestamp || signature);

  if (!hasSignedHeaders) {
    return { hasSignedHeaders: false, valid: false, shopDomain: null, reason: null };
  }

  if (!expectedToken) {
    return { hasSignedHeaders: true, valid: false, shopDomain: null, reason: 'Internal token not configured' };
  }
  if (!hasValidInternalToken(req)) {
    return { hasSignedHeaders: true, valid: false, shopDomain: null, reason: 'Invalid internal token' };
  }
  if (!shopDomain || !timestamp || !signature) {
    return { hasSignedHeaders: true, valid: false, shopDomain: null, reason: 'Missing signed shop headers' };
  }

  const tsMs = Number(timestamp);
  if (!Number.isFinite(tsMs)) {
    return { hasSignedHeaders: true, valid: false, shopDomain: null, reason: 'Invalid timestamp' };
  }

  const maxAgeMs = 5 * 60 * 1000;
  if (Math.abs(Date.now() - tsMs) > maxAgeMs) {
    return { hasSignedHeaders: true, valid: false, shopDomain: null, reason: 'Expired signed shop assertion' };
  }

  const payload = `${shopDomain}:${timestamp}`;
  const expectedSignature = crypto.createHmac('sha256', expectedToken).update(payload).digest('hex');
  const incomingSig = Buffer.from(signature, 'hex');
  const expectedSig = Buffer.from(expectedSignature, 'hex');
  const sigValid = incomingSig.length === expectedSig.length && crypto.timingSafeEqual(incomingSig, expectedSig);

  if (!sigValid) {
    return { hasSignedHeaders: true, valid: false, shopDomain: null, reason: 'Invalid signed shop signature' };
  }

  return { hasSignedHeaders: true, valid: true, shopDomain, reason: null };
}

function resolveAuthenticatedShop(req, { allowWebsite = false } = {}) {
  const context = getRequestContext(req);
  const sessionShop = context.source === 'shopify' ? String(context.shopId || '').trim() : '';
  const signed = verifySignedShopHeaders(req);
  const untrustedRequestedShop = getRawRequestedShop(req);

  const authenticatedShop = sessionShop || (signed.valid ? signed.shopDomain : '');

  if (!authenticatedShop) {
    if (signed.hasSignedHeaders && !signed.valid) {
      return { ok: false, status: 401, error: signed.reason || 'Unauthorized shop request' };
    }
    if (allowWebsite) {
      return { ok: true, source: 'website', shopId: null };
    }
    return { ok: false, status: 401, error: 'Authenticated shop context is required' };
  }

  if (untrustedRequestedShop && untrustedRequestedShop !== authenticatedShop) {
    return { ok: false, status: 403, error: 'Shop mismatch: request target does not match authenticated shop' };
  }

  return {
    ok: true,
    source: sessionShop ? 'session' : 'signed-internal',
    shopId: authenticatedShop,
  };
}

function isShopifyDbSearchEnabled() {
  const raw = String(process.env.USE_SHOPIFY_DB || '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

function normalizeSearchKeywords(keywords) {
  if (!Array.isArray(keywords)) {
    return [];
  }

  return keywords
    .map((keyword) => String(keyword || '').trim())
    .filter(Boolean);
}

function getKeywordOffset(keywordOffsetMap, keyword) {
  const rawOffset = keywordOffsetMap && Object.prototype.hasOwnProperty.call(keywordOffsetMap, keyword)
    ? Number(keywordOffsetMap[keyword])
    : 0;
  if (!Number.isFinite(rawOffset)) {
    return 0;
  }
  return Math.max(0, Math.floor(rawOffset));
}

async function searchProductsHybridByKeywords({
  shop,
  keywords,
  productsPerKeyword = 4,
  keywordOffsetMap = {},
}) {
  const normalizedKeywords = normalizeSearchKeywords(keywords);
  const perKeywordLimit = Number.isFinite(Number(productsPerKeyword))
    ? Math.max(1, Number(productsPerKeyword))
    : 4;

  if (normalizedKeywords.length === 0) {
    return { success: false, total: 0, products: [], error: 'No keywords provided' };
  }

  const normalizedShop = String(shop || '').trim().toLowerCase();
  const canUseDb = isShopifyDbSearchEnabled() && !!normalizedShop;

  // Keep the existing eBay pipeline unchanged whenever DB mode is off.
  if (!canUseDb) {
    return searchEbayWithKeywords(normalizedKeywords, perKeywordLimit);
  }

  const allProducts = [];
  const seenIds = new Set();
  const keywordResults = {};

  for (const keyword of normalizedKeywords) {
    const offset = getKeywordOffset(keywordOffsetMap, keyword);
    let dbResults = [];

    try {
      dbResults = await searchProductsFromDB({
        shop: normalizedShop,
        keywords: [keyword],
        limit: perKeywordLimit,
        offset,
      });
    } catch (error) {
      console.warn(`[Search] DB search failed for "${keyword}": ${error.message}`);
      dbResults = [];
    }

    let keywordProducts = dbResults.map((product) => ({
      ...product,
      search_query: product.search_query || keyword,
    }));

    if (dbResults.length > 0) {
      console.log('[Search] Using DB results', {
        keyword,
        count: dbResults.length,
        offset,
      });
    }

    const fallbackNeeded = dbResults.length < perKeywordLimit;
    if (fallbackNeeded) {
      console.log('[Search] Falling back to original pipeline', {
        keyword,
        reason: dbResults.length === 0 ? 'empty_db' : 'insufficient_db',
        dbCount: dbResults.length,
        requested: perKeywordLimit,
      });

      const fallbackLimit = perKeywordLimit - dbResults.length;
      if (fallbackLimit > 0) {
        const fallbackResult = await searchEbay(keyword, fallbackLimit);
        if (fallbackResult.success) {
          const existingKeywordKeys = new Set(
            keywordProducts
              .map((product) => product.id || product.url)
              .filter(Boolean),
          );

          for (const product of (fallbackResult.products || [])) {
            const productKey = product.id || product.url;
            if (productKey && existingKeywordKeys.has(productKey)) {
              continue;
            }

            if (productKey) {
              existingKeywordKeys.add(productKey);
            }

            keywordProducts.push({
              ...product,
              search_query: product.search_query || keyword,
            });

            if (keywordProducts.length >= perKeywordLimit) {
              break;
            }
          }
        }
      }
    }

    keywordResults[keyword] = {
      success: keywordProducts.length > 0,
      count: keywordProducts.length,
      source: dbResults.length === 0
        ? 'fallback'
        : (fallbackNeeded ? 'hybrid' : 'db'),
    };

    for (const product of keywordProducts) {
      const productKey = product.id || product.url;
      if (productKey && seenIds.has(productKey)) {
        continue;
      }
      if (productKey) {
        seenIds.add(productKey);
      }
      allProducts.push(product);
    }
  }

  return {
    success: true,
    total: allProducts.length,
    products: allProducts,
    keywordResults,
  };
}

// ============================================================================
// SSE STREAMING SEARCH ENDPOINT
// ============================================================================

app.get('/api/search/stream', async (req, res) => {
  const { query } = req.query;
  const precisionSearch = (() => {
    const raw = String(req.query?.precision || '').toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
  })();
  
  console.log('\n' + '='.repeat(60));
  console.log('🔄 SSE Stream Search initiated');
  console.log('='.repeat(60));
  console.log(`Query: ${query}`);

  const access = await enforceShopifySearchAccess(req);
  if (!access.allowed) {
    return res.status(access.status || 429).json(access.response);
  }
  
  // Set SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();
  
  // Handle client disconnect
  req.on('close', () => {
    console.log('📴 Client disconnected');
  });
  
  if (!query || !query.trim()) {
    sendSSE(res, 'error', { message: 'Search query cannot be empty' });
    res.end();
    return;
  }
  
  const startTime = Date.now();
  let browserLaunched = false;
  
  try {
    // Detect search type first (before launching browser)
    const isPinterest = isPinterestUrl(query);
    // Note: Browser is NOT needed for:
    // - Keyword searches (use eBay API directly, no browser needed)
    // - Pinterest fast scraping (uses fetch, no browser needed)
    // Browser will only be launched if Pinterest fast scraping fails and falls back to Puppeteer
    
    // Note: Browser is NOT needed for:
    // - Keyword searches (use eBay API directly, no browser needed)
    // - Pinterest fast scraping (uses fetch, no browser needed)
    // Browser will only be launched if Pinterest fast scraping fails and falls back to Puppeteer
    
    if (isPinterest) {
      // ============================================
      // PINTEREST URL FLOW (In-Memory for Vercel)
      // ============================================
      console.log('📌 Detected Pinterest URL');
      console.log(`   Mode: ${isVercel() ? 'In-Memory (Vercel)' : 'Local (File System)'}`);
      sendSSE(res, 'status', { step: 'pinterest', message: 'Fetching Pinterest images...' });
      sendProgress(res, 'pinterest', 2, 'Initializing Pinterest scraper...');
      
      // Step 1: Scrape Pinterest (returns buffers for in-memory processing)
      sendProgress(res, 'pinterest', 5, 'Launching browser...');
      const scrapeResult = await scrapeWithRetry(scrapePinterestBoard, [query, 16]);
      sendProgress(res, 'pinterest', 20, `Downloaded ${scrapeResult.total_images} images`);
      
      if (!scrapeResult.success || scrapeResult.images.length === 0) {
        const instructionMessage = "Failed to scrape Pinterest board.\n\n" +
          "Please make sure:\n" +
          "1. The URL is for a PUBLIC Pinterest Board (not a single pin or private board).\n" +
          "2. The board contains at least one image.\n" +
          "3. The URL looks like: pinterest.com/username/board-name/";
          
        sendSSE(res, 'error', { message: instructionMessage });
        res.end();
        return;
      }
      
      // Send Pinterest images immediately
      sendProgress(res, 'pinterest', 25, 'Pinterest images ready!');
      sendSSE(res, 'pinterest_images', {
        board_name: scrapeResult.board_name,
        total_images: scrapeResult.total_images,
        images: scrapeResult.images.map(img => ({
          index: img.index,
          url: img.url,
          localUrl: img.localUrl,
        }))
      });
      
      // Step 2: Create grid and analyze with AI
      sendSSE(res, 'status', { step: 'analysis', message: 'Analyzing images with AI...' });
      sendProgress(res, 'grid', 27, 'Creating image grid...');
      
      let imageForAnalysis;
      let useBuffer = isVercel() || scrapeResult.images[0]?.buffer;
      
      // Skip grid creation if only 1 image - use it directly
      if (scrapeResult.images.length === 1) {
        console.log('\n📷 Single image detected, using directly for analysis...');
        sendProgress(res, 'grid', 30, 'Single image detected, skipping grid...');
        if (useBuffer && scrapeResult.images[0].buffer) {
          imageForAnalysis = scrapeResult.images[0].buffer;
        } else {
          imageForAnalysis = scrapeResult.images[0].path;
        }
      } else {
        // Create grid for multiple images
        console.log('\n📐 Creating image grid...');
        sendProgress(res, 'grid', 28, `Combining ${scrapeResult.images.length} images into grid...`);
        
        try {
          if (useBuffer) {
            // In-memory grid creation for Vercel
            const imageBuffers = scrapeResult.images.map(img => img.buffer).filter(b => b);
            const gridResult = await createImageGridFromBuffers(imageBuffers);
            console.log(`   ✅ Grid created in memory: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            sendProgress(res, 'grid', 30, `Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            imageForAnalysis = gridResult.gridBuffer;
          } else {
            // File-based grid creation for local
            const gridOutputPath = path.join(scrapeResult.board_dir, 'combined_grid.jpg');
            const gridResult = await createGridFromDirectory(scrapeResult.board_dir, gridOutputPath, 16);
            console.log(`   ✅ Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            sendProgress(res, 'grid', 30, `Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            imageForAnalysis = gridResult.gridPath;
          }
        } catch (gridError) {
          console.error('   ⚠️ Grid creation failed:', gridError.message);
          sendProgress(res, 'grid', 30, 'Grid failed, using first image...');
          // Fallback: use first image
          if (useBuffer && scrapeResult.images[0]?.buffer) {
            imageForAnalysis = scrapeResult.images[0].buffer;
          } else {
            imageForAnalysis = scrapeResult.images[0]?.path;
          }
        }
      }
      
      // Analyze with Gemini Vision
      console.log('\n🤖 Analyzing with Gemini Vision...');
      sendProgress(res, 'analysis', 32, 'Sending image to AI model...');
      let analysis;
      if (Buffer.isBuffer(imageForAnalysis)) {
        // Use buffer-based analysis for Vercel
        sendProgress(res, 'analysis', 35, 'AI is analyzing your mood board...');
        analysis = await analyzeImageBufferWithGemini(imageForAnalysis, { precisionSearch });
      } else {
        // Use file-based analysis for local
        sendProgress(res, 'analysis', 35, 'AI is analyzing your mood board...');
        analysis = await analyzeImageWithGemini(imageForAnalysis, { precisionSearch });
      }
      
      sendProgress(res, 'analysis', 45, `Found ${analysis.contents?.length || 0} product keywords`);
      
      console.log(`   ✅ Category: ${analysis.category}`);
      console.log(`   ✅ Theme: ${analysis.theme}`);
      console.log(`   ✅ Contents: ${analysis.contents?.join(', ')}`);
      console.log(`   ✅ Colors: ${analysis.color_palette?.join(', ')}`);
      
      // Send analysis immediately
      sendSSE(res, 'analysis', {
        category: analysis.category,
        theme: analysis.theme,
        contents: analysis.contents || [],
        color_palette: analysis.color_palette || [],
        summary: analysis.summary,
        model_used: analysis.model_used
      });
      
      // ============================================================================
      // ZART SEARCH - COMMENTED OUT (Replaced with eBay API)
      // ============================================================================
      /*
      // Step 3: Search ZART with combined keywords (PARALLEL)
      // Product count based on CONTENTS only (not colors)
      const searchKeywords = [...(analysis.contents || [])];
      const contentsCount = searchKeywords.length;
      
      if (contentsCount === 0) {
        console.log('\n⚠️ No content keywords extracted from analysis');
        sendProgress(res, 'products', 70, 'No keywords found for search');
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No product keywords could be extracted from the images.'
        });
      } else {
        sendSSE(res, 'status', { 
          step: 'products', 
          message: `Finding matching products on ZART (${contentsCount} keywords)...` 
        });
        sendProgress(res, 'products', 47, `Searching ZART with ${contentsCount} keywords...`);
        
        console.log(`\n🛍️ Searching ZART with ${contentsCount} keywords (parallel strategy)`);
        
        // Use parallel search strategy
        sendProgress(res, 'products', 50, 'Launching product search...');
        let products = await searchZartCombinedParallel(searchKeywords);
        sendProgress(res, 'products', 65, `Found ${products.length} products`);
        
        // Filter out generic results
        const isGenericResult = (p) => {
          const genericTerms = ['gift card', 'gift cards', 'voucher', 'e-gift'];
          const name = (p.name || '').toLowerCase();
          return genericTerms.some(term => name.includes(term));
        };
        products = products.filter(p => !isGenericResult(p));
        sendProgress(res, 'products', 70, `${products.length} products after filtering`);
        
        // Handle no results
        if (products.length === 0) {
          console.log('\n❌ No products found after search');
          sendSSE(res, 'products_basic', {
            products: [],
            total_products: 0,
            message: 'No matching products found on ZART.'
          });
        } else {
          // Ensure valid images and search_query on all products
          const combinedQuery = searchKeywords.join(' ');
          const productsWithQuery = products.map((p, index) => ({
            ...p,
            _index: index, // Track original index for streaming
            search_query: p.search_query || combinedQuery,
            image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
          }));
          
          // Send basic product info IMMEDIATELY (without descriptions/scores)
          console.log(`\n📤 Sending ${productsWithQuery.length} products (basic info)...`);
          sendSSE(res, 'products_basic', {
            products: productsWithQuery.map(p => ({
              name: p.name,
              url: p.url,
              image: p.image,
              price: p.price,
              originalPrice: p.originalPrice || null,
              originalPriceValue: p.originalPriceValue ?? null,
              originalPriceCurrency: p.originalPriceCurrency || null,
              discountPercentage: p.discountPercentage || null,
              priceTreatment: p.priceTreatment || null,
              search_query: p.search_query,
              // Placeholders - will be updated via streaming
              description: p.description || '',
              match_score: null,
              score_breakdown: null
            })),
            total_products: productsWithQuery.length
          });
          
          // Stream descriptions and scores in PARALLEL
          sendSSE(res, 'status', { 
            step: 'enriching', 
            message: `Fetching details for ${productsWithQuery.length} products...` 
          });
          sendProgress(res, 'enriching', 72, `Starting enrichment for ${productsWithQuery.length} products...`, { current: 0, total: productsWithQuery.length });
          
          console.log(`\n📝 Streaming descriptions and scores (parallel, concurrency: ${DEFAULT_CONCURRENCY || 'unlimited'})...`);
          
          let enrichedCount = 0;
          // Use streaming enrichment with callback for each product
          await enrichProductsWithStream(
            productsWithQuery,
            (enrichedProduct, index) => {
              // Calculate score using FULL description
              const scoring = calculateProductScore(enrichedProduct, analysis);
              
              // Trim description for display (500 chars max)
              let displayDescription = enrichedProduct.description || '';
              if (displayDescription.length > 500) {
                displayDescription = displayDescription.substring(0, 500) + '...';
              }
              
              // Stream this product's TRIMMED description for display
              sendSSE(res, 'product_description', {
                index: index,
                url: enrichedProduct.url,
                description: displayDescription
              });
              
              // Stream this product's score immediately after
              sendSSE(res, 'product_score', {
                index: index,
                url: enrichedProduct.url,
                match_score: scoring.finalScore,
                score_breakdown: scoring.breakdown
              });
              
              enrichedCount++;
              // Progress from 72% to 95% during enrichment
              const enrichProgress = 72 + Math.round((enrichedCount / productsWithQuery.length) * 23);
              sendProgress(res, 'enriching', enrichProgress, `Scored ${enrichedCount}/${productsWithQuery.length} products`, { current: enrichedCount, total: productsWithQuery.length });
              
              console.log(`   ✅ [${index + 1}/${productsWithQuery.length}] Streamed: ${enrichedProduct.name?.substring(0, 30)}... (score: ${scoring.finalScore})`);
            },
            DEFAULT_CONCURRENCY
          );
          
          sendProgress(res, 'enriching', 95, 'All products scored!');
          console.log('\n📊 All descriptions and scores streamed');
        }
      }
      */ // END ZART SEARCH COMMENTED OUT
      
      // ============================================================================
      // eBay API Search (New Implementation)
      // ============================================================================
      // Step 3: Search eBay with ALL content keywords (no limit)
      const searchKeywords = [...(analysis.contents || [])];
      const contentsCount = searchKeywords.length;
      
      if (contentsCount === 0) {
        console.log('\n⚠️ No content keywords extracted from analysis');
        sendProgress(res, 'products', 70, 'No keywords found for search');
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No product keywords could be extracted from the images.'
        });
      } else {
        sendSSE(res, 'status', { 
          step: 'products', 
          message: `Finding matching products on eBay (${contentsCount} keywords)...` 
        });
        sendProgress(res, 'products', 47, `Searching eBay with ${contentsCount} keywords...`);
        
        console.log(`\n🛍️ Searching eBay with ALL ${contentsCount} keywords (no limit)`);
        
        // Search eBay with ALL keywords - 4 products per keyword
        sendProgress(res, 'products', 50, 'Launching eBay search...');
        const ebayResult = await searchProductsHybridByKeywords({
          shop: access.context?.shopId,
          keywords: searchKeywords,
          productsPerKeyword: 4,
        }); // 4 products per keyword
        let products = ebayResult.products || [];
        sendProgress(res, 'products', 65, `Found ${products.length} products on eBay`);
        
        // Filter out generic results
        const isGenericResult = (p) => {
          const genericTerms = ['gift card', 'gift cards', 'voucher', 'e-gift'];
          const name = (p.name || '').toLowerCase();
          return genericTerms.some(term => name.includes(term));
        };
        products = products.filter(p => !isGenericResult(p));
        sendProgress(res, 'products', 70, `${products.length} products after filtering`);
        
        // Handle no results
        if (products.length === 0) {
          console.log('\n❌ No products found after search');
          sendSSE(res, 'products_basic', {
            products: [],
            total_products: 0,
            message: 'No matching products found on eBay.'
          });
        } else {
          // Ensure valid images and search_query on all products
          const combinedQuery = searchKeywords.join(' ');
          const productsWithQuery = products.map((p, index) => ({
            ...p,
            _index: index,
            search_query: p.search_query || combinedQuery,
            image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
          }));
          
          // DEBUG: Log product images being sent
          console.log('\n🔍 DEBUG: Products being sent to frontend (Pinterest flow):');
          productsWithQuery.forEach((p, i) => {
            console.log(`   [${i + 1}] ${p.name?.substring(0, 40)}`);
            console.log(`       Image: ${p.image?.substring(0, 80) || 'NO IMAGE'}...`);
          });
          
          // Send basic product info IMMEDIATELY
          console.log(`\n📤 Sending ${productsWithQuery.length} eBay products...`);
          sendSSE(res, 'products_basic', {
            products: productsWithQuery.map(p => ({
              id: p.id,
              name: p.name,
              url: p.url,
              image: p.image,
              price: p.price,
              priceValue: p.priceValue,
              priceCurrency: p.priceCurrency,
              originalPrice: p.originalPrice || null,
              originalPriceValue: p.originalPriceValue ?? null,
              originalPriceCurrency: p.originalPriceCurrency || null,
              discountPercentage: p.discountPercentage || null,
              priceTreatment: p.priceTreatment || null,
              condition: p.condition,
              seller: p.seller,
              search_query: p.search_query,
              description: p.description || '',
              categories: p.categories || [], // Include categories for filtering
              match_score: null,
              score_breakdown: null
            })),
            total_products: productsWithQuery.length,
            // Include eBay widget data for frontend
            ebay_widget: generateEbayWidgetEmbed(productsWithQuery)
          });
          
          // Score products using AI analysis
          sendSSE(res, 'status', { 
            step: 'search', 
            message: `Scoring ${productsWithQuery.length} products...` 
          });
          sendProgress(res, 'search', 72, `Scoring products...`, { current: 0, total: productsWithQuery.length });
          
          console.log(`\n📝 Scoring eBay products based on AI analysis...`);
          
          // Score each product based on AI analysis
          for (let index = 0; index < productsWithQuery.length; index++) {
            const product = productsWithQuery[index];
            
            // Calculate score using product info
            const scoring = calculateProductScore(product, analysis);
            
            // Stream this product's score
            sendSSE(res, 'product_score', {
              index: index,
              url: product.url,
              id: product.id,
              match_score: scoring.finalScore,
              score_breakdown: scoring.breakdown
            });
            
            // Progress from 72% to 95% during scoring
            const scoringProgress = 72 + Math.round(((index + 1) / productsWithQuery.length) * 23);
            sendProgress(res, 'search', scoringProgress, `Scored ${index + 1}/${productsWithQuery.length} products`, { current: index + 1, total: productsWithQuery.length });
            
            console.log(`   ✅ [${index + 1}/${productsWithQuery.length}] Scored: ${product.name?.substring(0, 30)}... (score: ${scoring.finalScore})`);
          }
          
          sendProgress(res, 'search', 95, 'All products scored!');
          console.log('\n📊 All eBay products scored');
        }
      }
      
      // Send completion
      await recordShopifySearchUsage(access);
      sendProgress(res, 'complete', 100, 'Search complete!');
      const processingTime = ((Date.now() - startTime) / 1000).toFixed(2);
      sendSSE(res, 'complete', {
        success: true,
        searchType: 'pinterest',
        processing_time: parseFloat(processingTime)
      });
      
    } else {
      // ============================================================================
      // KEYWORD SEARCH FLOW - ZART COMMENTED OUT (Replaced with eBay)
      // ============================================================================
      /*
      // ZART KEYWORD SEARCH - COMMENTED OUT
      console.log('🔤 Detected keyword search');
      sendSSE(res, 'status', { step: 'products', message: `Searching ZART for "${query}"...` });
      sendProgress(res, 'products', 10, `Searching for "${query}"...`);
      
      // Search ZART directly with keyword
      console.log(`\n🛍️ Direct ZART search: "${query}"`);
      sendProgress(res, 'products', 20, 'Launching browser...');
      let products = await searchZart(query, 8); // Get more products for keyword search
      sendProgress(res, 'products', 50, `Found ${products.length} products`);
      
      // Handle no results
      if (products.length === 0) {
        console.log('\n❌ No products found for keyword search');
        sendProgress(res, 'products', 70, 'No products found');
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No results found'
        });
      } else {
        // Add index and ensure valid image
        const productsWithIndex = products.map((p, index) => ({
          ...p,
          _index: index,
          search_query: query,
          image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
        }));
        
        // Send basic product info IMMEDIATELY
        console.log(`\n📤 Sending ${productsWithIndex.length} products (basic info)...`);
        sendProgress(res, 'products', 55, `Sending ${productsWithIndex.length} products...`);
        sendSSE(res, 'products_basic', {
          products: productsWithIndex.map(p => ({
            name: p.name,
            url: p.url,
            image: p.image,
            price: p.price,
            originalPrice: p.originalPrice || null,
            originalPriceValue: p.originalPriceValue ?? null,
            originalPriceCurrency: p.originalPriceCurrency || null,
            discountPercentage: p.discountPercentage || null,
            priceTreatment: p.priceTreatment || null,
            search_query: p.search_query,
            description: p.description || '',
            match_score: null,
            score_breakdown: null
          })),
          total_products: productsWithIndex.length
        });
        
        // Stream descriptions in parallel
        sendSSE(res, 'status', { 
          step: 'enriching', 
          message: `Fetching details for ${productsWithIndex.length} products...` 
        });
        sendProgress(res, 'enriching', 60, `Starting enrichment for ${productsWithIndex.length} products...`, { current: 0, total: productsWithIndex.length });
        
        console.log(`\n📝 Streaming descriptions (parallel)...`);
        
        let enrichedCount = 0;
        await enrichProductsWithStream(
          productsWithIndex,
          (enrichedProduct, index) => {
            // For keyword search, simple scoring based on result order
            const score = Math.max(50, 100 - (index * 5));
            
            // Trim description for display (500 chars max)
            let displayDescription = enrichedProduct.description || '';
            if (displayDescription.length > 500) {
              displayDescription = displayDescription.substring(0, 500) + '...';
            }
            
            sendSSE(res, 'product_description', {
              index: index,
              url: enrichedProduct.url,
              description: displayDescription
            });
            
            sendSSE(res, 'product_score', {
              index: index,
              url: enrichedProduct.url,
              match_score: score,
              score_breakdown: {
                content: score,
                color: 0,
                category: 0,
                theme: 0
              }
            });
            
            enrichedCount++;
            // Progress from 60% to 95% during enrichment
            const enrichProgress = 60 + Math.round((enrichedCount / productsWithIndex.length) * 35);
            sendProgress(res, 'enriching', enrichProgress, `Scored ${enrichedCount}/${productsWithIndex.length} products`, { current: enrichedCount, total: productsWithIndex.length });
            
            console.log(`   ✅ [${index + 1}/${productsWithIndex.length}] Streamed: ${enrichedProduct.name?.substring(0, 30)}...`);
          },
          DEFAULT_CONCURRENCY
        );
        
        sendProgress(res, 'enriching', 95, 'All products scored!');
        console.log('\n📊 All descriptions streamed');
      }
      */ // END ZART KEYWORD SEARCH COMMENTED OUT
      
      // ============================================================================
      // eBay KEYWORD SEARCH (New Implementation)
      // ============================================================================
      console.log('🔤 Detected keyword search');
      sendSSE(res, 'status', { step: 'search', message: `Searching eBay for "${query}"...` });
      sendProgress(res, 'search', 10, `Searching for "${query}"...`);
      
      // Search eBay directly with keyword
      console.log(`\n🛍️ Direct eBay search: "${query}"`);
      sendProgress(res, 'search', 20, 'Connecting to eBay...');
      const ebayResult = await searchProductsHybridByKeywords({
        shop: access.context?.shopId,
        keywords: [query],
        productsPerKeyword: 12,
      });
      let products = ebayResult.products || [];
      sendProgress(res, 'search', 50, `Found ${products.length} products`);
      
      // Handle no results
      if (products.length === 0) {
        console.log('\n❌ No products found for keyword search');
        sendProgress(res, 'search', 70, 'No products found');
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No results found on eBay'
        });
      } else {
        // Add index and ensure valid image
        const productsWithIndex = products.map((p, index) => ({
          ...p,
          _index: index,
          search_query: query,
          image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
        }));
        
        // DEBUG: Log product images being sent
        console.log('\n🔍 DEBUG: Products being sent to frontend:');
        productsWithIndex.forEach((p, i) => {
          console.log(`   [${i + 1}] ${p.name?.substring(0, 40)}`);
          console.log(`       Image: ${p.image?.substring(0, 80) || 'NO IMAGE'}...`);
        });
        
        // Send basic product info IMMEDIATELY
        console.log(`\n📤 Sending ${productsWithIndex.length} eBay products...`);
        sendProgress(res, 'search', 55, `Sending ${productsWithIndex.length} products...`);
        sendSSE(res, 'products_basic', {
          products: productsWithIndex.map(p => ({
            id: p.id,
            name: p.name,
            url: p.url,
            image: p.image,
            price: p.price,
            priceValue: p.priceValue,
            priceCurrency: p.priceCurrency,
            originalPrice: p.originalPrice || null,
            originalPriceValue: p.originalPriceValue ?? null,
            originalPriceCurrency: p.originalPriceCurrency || null,
            discountPercentage: p.discountPercentage || null,
            priceTreatment: p.priceTreatment || null,
            condition: p.condition,
            seller: p.seller,
            search_query: p.search_query,
            description: p.description || '',
            match_score: null,
            score_breakdown: null
          })),
          total_products: productsWithIndex.length,
          // Include eBay widget data for frontend
          ebay_widget: generateEbayWidgetEmbed(productsWithIndex)
        });
        
        // Score products (simple scoring for keyword search)
        sendSSE(res, 'status', { 
          step: 'search', 
          message: `Scoring ${productsWithIndex.length} products...` 
        });
        sendProgress(res, 'search', 60, `Scoring products...`, { current: 0, total: productsWithIndex.length });
        
        console.log(`\n📝 Scoring eBay products...`);
        
        for (let index = 0; index < productsWithIndex.length; index++) {
          const product = productsWithIndex[index];
          
          // For keyword search, simple scoring based on result order
          const score = Math.max(50, 100 - (index * 5));
          
          sendSSE(res, 'product_score', {
            index: index,
            url: product.url,
            id: product.id,
            match_score: score,
            score_breakdown: {
              content: score,
              color: 0,
              category: 0,
              theme: 0
            }
          });
          
          // Progress from 60% to 95% during scoring
          const scoringProgress = 60 + Math.round(((index + 1) / productsWithIndex.length) * 35);
          sendProgress(res, 'search', scoringProgress, `Scored ${index + 1}/${productsWithIndex.length} products`, { current: index + 1, total: productsWithIndex.length });
          
          console.log(`   ✅ [${index + 1}/${productsWithIndex.length}] Scored: ${product.name?.substring(0, 30)}...`);
        }
        
        sendProgress(res, 'search', 95, 'All products scored!');
        console.log('\n📊 All descriptions streamed');
      }
      
      // Send completion
      await recordShopifySearchUsage(access);
      sendProgress(res, 'complete', 100, 'Search complete!');
      const processingTime = ((Date.now() - startTime) / 1000).toFixed(2);
      sendSSE(res, 'complete', {
        success: true,
        searchType: 'keyword',
        processing_time: parseFloat(processingTime)
      });
    }
    
  } catch (error) {
    console.error('\n❌ Stream error:', error.message);
    
    let displayMessage = error.message;
    if (displayMessage === 'EMPTY_RESULT') {
      displayMessage = "We couldn't find any images on that Pinterest board.\n\n" +
        "Please make sure:\n" +
        "1. The URL is for a PUBLIC Pinterest Board (not a single pin or private board).\n" +
        "2. The board contains at least one image.\n" +
        "3. The URL looks like: pinterest.com/username/board-name/";
    }
    
    sendSSE(res, 'error', { message: displayMessage });
  } finally {
    // Close browser after search completes or fails (if it was launched)
    // Note: Browser may have been launched during Pinterest Puppeteer fallback
    try {
      console.log('🔒 Closing browser...');
      await closeBrowser();
      console.log('✅ Browser closed');
    } catch (closeError) {
      console.warn('⚠️ Error closing browser (may not have been launched):', closeError.message);
    }
  }
  
  res.end();
});

// ============================================================================
// SSE STREAMING IMAGE SEARCH (Visual search - upload/camera)
// ============================================================================
// POST multipart/form-data with field "images" (multiple files).
// Same downstream flow as Pinterest: grid -> analysis -> eBay.
app.post('/api/search/stream-images', (req, res, next) => {
  upload.array('images', 16)(req, res, (err) => {
    if (err) {
      res.setHeader('Content-Type', 'text/event-stream');
      res.setHeader('Cache-Control', 'no-cache');
      res.setHeader('Connection', 'keep-alive');
      res.setHeader('Access-Control-Allow-Origin', '*');
      res.flushHeaders();
      sendSSE(res, 'error', { message: err.message || 'Upload failed.' });
      res.end();
      return;
    }
    next();
  });
}, async (req, res) => {
  const startTime = Date.now();
  const precisionSearch = (() => {
    const raw = String(req.body?.precision || '').toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
  })();

  const setSSEHeaders = () => {
    res.setHeader('Content-Type', 'text/event-stream');
    res.setHeader('Cache-Control', 'no-cache');
    res.setHeader('Connection', 'keep-alive');
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.flushHeaders();
  };

  if (!req.files || req.files.length === 0) {
    setSSEHeaders();
    sendSSE(res, 'error', { message: 'Please upload at least one image.' });
    res.end();
    return;
  }

  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const files = req.files.filter(f => f.buffer && allowedTypes.includes(f.mimetype));
  if (files.length === 0) {
    setSSEHeaders();
    sendSSE(res, 'error', { message: 'No valid images. Use JPEG, PNG, WebP or GIF.' });
    res.end();
    return;
  }

  const access = await enforceShopifySearchAccess(req);
  if (!access.allowed) {
    return res.status(access.status || 429).json(access.response);
  }

  setSSEHeaders();
  req.on('close', () => console.log('📴 Client disconnected (image search)'));

  console.log('\n' + '='.repeat(60));
  console.log('📷 SSE Image Search (visual search)');
  console.log('='.repeat(60));
  console.log(`Images: ${files.length}`);

  try {
    const buffers = files.map(f => f.buffer);
    sendSSE(res, 'status', { step: 'pinterest', message: 'Processing your images...' });
    sendProgress(res, 'pinterest', 5, `Received ${files.length} image(s)`);

    const dataUrls = buffers.map((buf, i) => {
      const mime = files[i].mimetype || 'image/jpeg';
      return `data:${mime};base64,${buf.toString('base64')}`;
    });

    sendProgress(res, 'pinterest', 20, 'Images ready');
    sendSSE(res, 'pinterest_images', {
      board_name: 'Your photos',
      total_images: files.length,
      images: dataUrls.map((url, index) => ({ index, url, localUrl: url }))
    });

    sendSSE(res, 'status', { step: 'analysis', message: 'Analyzing images with AI...' });
    sendProgress(res, 'grid', 25, 'Creating image grid...');

    let imageForAnalysis;
    if (buffers.length === 1) {
      sendProgress(res, 'grid', 28, 'Single image, using directly...');
      imageForAnalysis = buffers[0];
    } else {
      const gridResult = await createImageGridFromBuffers(buffers);
      sendProgress(res, 'grid', 30, `Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
      imageForAnalysis = gridResult.gridBuffer;
    }

    sendProgress(res, 'analysis', 32, 'AI is analyzing your images...');
    const analysis = await analyzeImageBufferWithGemini(imageForAnalysis, { precisionSearch });
    sendProgress(res, 'analysis', 45, `Found ${analysis.contents?.length || 0} product keywords`);

    sendSSE(res, 'analysis', {
      category: analysis.category,
      theme: analysis.theme,
      contents: analysis.contents || [],
      color_palette: analysis.color_palette || [],
      summary: analysis.summary,
      model_used: analysis.model_used
    });

    const searchKeywords = [...(analysis.contents || [])];
    const contentsCount = searchKeywords.length;

    if (contentsCount === 0) {
      sendProgress(res, 'products', 70, 'No keywords found for search');
      sendSSE(res, 'products_basic', {
        products: [],
        total_products: 0,
        message: 'No product keywords could be extracted from the images.'
      });
    } else {
      sendSSE(res, 'status', { step: 'products', message: `Finding matching products on eBay (${contentsCount} keywords)...` });
      sendProgress(res, 'products', 47, `Searching eBay with ${contentsCount} keywords...`);

      const ebayResult = await searchProductsHybridByKeywords({
        shop: access.context?.shopId,
        keywords: searchKeywords,
        productsPerKeyword: 4,
      });
      let products = ebayResult.products || [];
      sendProgress(res, 'products', 65, `Found ${products.length} products on eBay`);

      const isGenericResult = (p) => {
        const genericTerms = ['gift card', 'gift cards', 'voucher', 'e-gift'];
        const name = (p.name || '').toLowerCase();
        return genericTerms.some(term => name.includes(term));
      };
      products = products.filter(p => !isGenericResult(p));
      sendProgress(res, 'products', 70, `${products.length} products after filtering`);

      if (products.length === 0) {
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No matching products found on eBay.'
        });
      } else {
        const combinedQuery = searchKeywords.join(' ');
        const productsWithQuery = products.map((p, index) => ({
          ...p,
          _index: index,
          search_query: p.search_query || combinedQuery,
          image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
        }));

        sendSSE(res, 'products_basic', {
          products: productsWithQuery.map(p => ({
            id: p.id,
            name: p.name,
            url: p.url,
            image: p.image,
            price: p.price,
            priceValue: p.priceValue,
            priceCurrency: p.priceCurrency,
            originalPrice: p.originalPrice || null,
            originalPriceValue: p.originalPriceValue ?? null,
            originalPriceCurrency: p.originalPriceCurrency || null,
            discountPercentage: p.discountPercentage || null,
            priceTreatment: p.priceTreatment || null,
            condition: p.condition,
            seller: p.seller,
            search_query: p.search_query,
            description: p.description || '',
            categories: p.categories || [],
            match_score: null,
            score_breakdown: null
          })),
          total_products: productsWithQuery.length,
          ebay_widget: generateEbayWidgetEmbed(productsWithQuery)
        });

        sendSSE(res, 'status', { step: 'search', message: `Scoring ${productsWithQuery.length} products...` });
        sendProgress(res, 'search', 72, 'Scoring products...', { current: 0, total: productsWithQuery.length });

        for (let index = 0; index < productsWithQuery.length; index++) {
          const product = productsWithQuery[index];
          const scoring = calculateProductScore(product, analysis);
          sendSSE(res, 'product_score', {
            index,
            url: product.url,
            id: product.id,
            match_score: scoring.finalScore,
            score_breakdown: scoring.breakdown
          });
          const scoringProgress = 72 + Math.round(((index + 1) / productsWithQuery.length) * 23);
          sendProgress(res, 'search', scoringProgress, `Scored ${index + 1}/${productsWithQuery.length} products`, { current: index + 1, total: productsWithQuery.length });
        }
        sendProgress(res, 'search', 95, 'All products scored!');
      }
    }

    await recordShopifySearchUsage(access);
    sendProgress(res, 'complete', 100, 'Search complete!');
    const processingTime = ((Date.now() - startTime) / 1000).toFixed(2);
    sendSSE(res, 'complete', {
      success: true,
      searchType: 'pinterest',
      processing_time: parseFloat(processingTime)
    });
  } catch (error) {
    console.error('\n❌ Image search error:', error.message);
    sendSSE(res, 'error', { message: error.message || 'Image search failed.' });
  }
  res.end();
});

// ============================================================================
// RE-ANALYZE FROM SELECTED IMAGES (SSE)
// ============================================================================
/**
 * POST /api/search/from-images
 * Accepts an array of image URLs from the existing search results,
 * downloads them, creates a grid, re-analyzes with AI, then searches products.
 * Reuses existing service modules (image-grid, gemini, ebay).
 * Body (JSON): { imageUrls: string[], precision?: boolean }
 */
app.post('/api/search/from-images', async (req, res) => {
  const startTime = Date.now();
  const { imageUrls, precision } = req.body || {};
  const precisionSearch = precision === true || precision === '1' || precision === 'true';

  const access = await enforceShopifySearchAccess(req);
  if (!access.allowed) {
    return res.status(access.status || 429).json(access.response);
  }

  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();
  req.on('close', () => console.log('📴 Client disconnected (from-images)'));

  if (!Array.isArray(imageUrls) || imageUrls.length === 0) {
    sendSSE(res, 'error', { message: 'imageUrls array is required.' });
    res.end();
    return;
  }

  console.log('\n' + '='.repeat(60));
  console.log('🔄 Re-analyze from selected images');
  console.log('='.repeat(60));
  console.log(`   Images: ${imageUrls.length}`);

  try {
    // Step 1: Download images into buffers
    sendSSE(res, 'status', { step: 'analysis', message: 'Processing selected images...' });
    sendProgress(res, 'analysis', 5, `Downloading ${imageUrls.length} image(s)...`);

    const downloadedBuffers = [];
    for (let i = 0; i < imageUrls.length; i++) {
      try {
        const url = imageUrls[i];
        let buf;
        if (url.startsWith('data:')) {
          // data URL - extract base64
          const base64 = url.split(',')[1];
          buf = Buffer.from(base64, 'base64');
        } else {
          const resp = await fetch(url);
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          buf = Buffer.from(await resp.arrayBuffer());
        }
        downloadedBuffers.push(buf);
      } catch (dlErr) {
        console.warn(`   ⚠️ Failed to download image ${i}: ${dlErr.message}`);
      }
    }

    if (downloadedBuffers.length === 0) {
      sendSSE(res, 'error', { message: 'Could not download any of the selected images.' });
      res.end();
      return;
    }

    sendProgress(res, 'analysis', 15, `Downloaded ${downloadedBuffers.length} image(s)`);

    // Step 2: Create grid (reuse image-grid-service)
    let imageForAnalysis;
    if (downloadedBuffers.length === 1) {
      sendProgress(res, 'analysis', 20, 'Single image, using directly...');
      imageForAnalysis = downloadedBuffers[0];
    } else {
      sendProgress(res, 'analysis', 18, `Creating grid from ${downloadedBuffers.length} images...`);
      const gridResult = await createImageGridFromBuffers(downloadedBuffers);
      sendProgress(res, 'analysis', 25, `Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
      imageForAnalysis = gridResult.gridBuffer;
    }

    // Step 3: Analyze with Gemini (reuse gemini-service)
    sendProgress(res, 'analysis', 30, 'AI is analyzing selected images...');
    const analysis = await analyzeImageBufferWithGemini(imageForAnalysis, { precisionSearch });
    sendProgress(res, 'analysis', 50, `Found ${analysis.contents?.length || 0} product keywords`);

    sendSSE(res, 'analysis', {
      category: analysis.category,
      theme: analysis.theme,
      contents: analysis.contents || [],
      color_palette: analysis.color_palette || [],
      summary: analysis.summary,
      model_used: analysis.model_used
    });

    // Step 4: Search eBay (reuse ebay-service)
    const searchKeywords = [...(analysis.contents || [])];
    const contentsCount = searchKeywords.length;

    if (contentsCount === 0) {
      sendProgress(res, 'search', 70, 'No keywords found for search');
      sendSSE(res, 'products_basic', { products: [], total_products: 0, message: 'No product keywords from analysis.' });
    } else {
      sendSSE(res, 'status', { step: 'products', message: `Searching eBay with ${contentsCount} keywords...` });
      sendProgress(res, 'search', 55, `Searching eBay with ${contentsCount} keywords...`);

      const ebayResult = await searchProductsHybridByKeywords({
        shop: access.context?.shopId,
        keywords: searchKeywords,
        productsPerKeyword: 4,
      });
      let products = (ebayResult.products || []).filter(p => {
        const name = (p.name || '').toLowerCase();
        return !['gift card', 'gift cards', 'voucher', 'e-gift'].some(t => name.includes(t));
      });
      sendProgress(res, 'search', 70, `${products.length} products after filtering`);

      if (products.length === 0) {
        sendSSE(res, 'products_basic', { products: [], total_products: 0, message: 'No matching products found on eBay.' });
      } else {
        const combinedQuery = searchKeywords.join(' ');
        const productsWithQuery = products.map((p, index) => ({
          ...p, _index: index,
          search_query: p.search_query || combinedQuery,
          image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
        }));

        sendSSE(res, 'products_basic', {
          products: productsWithQuery.map(p => ({
            id: p.id, name: p.name, url: p.url, image: p.image, price: p.price,
            priceValue: p.priceValue, priceCurrency: p.priceCurrency, condition: p.condition,
            originalPrice: p.originalPrice || null,
            originalPriceValue: p.originalPriceValue ?? null,
            originalPriceCurrency: p.originalPriceCurrency || null,
            discountPercentage: p.discountPercentage || null,
            priceTreatment: p.priceTreatment || null,
            seller: p.seller, search_query: p.search_query, description: p.description || '',
            categories: p.categories || [], match_score: null, score_breakdown: null
          })),
          total_products: productsWithQuery.length,
          ebay_widget: generateEbayWidgetEmbed(productsWithQuery)
        });

        sendProgress(res, 'search', 72, 'Scoring products...', { current: 0, total: productsWithQuery.length });
        for (let i = 0; i < productsWithQuery.length; i++) {
          const scoring = calculateProductScore(productsWithQuery[i], analysis);
          sendSSE(res, 'product_score', {
            index: i, url: productsWithQuery[i].url, id: productsWithQuery[i].id,
            match_score: scoring.finalScore, score_breakdown: scoring.breakdown
          });
          sendProgress(res, 'search', 72 + Math.round(((i + 1) / productsWithQuery.length) * 23),
            `Scored ${i + 1}/${productsWithQuery.length}`, { current: i + 1, total: productsWithQuery.length });
        }
        sendProgress(res, 'search', 95, 'All products scored!');
      }
    }

    await recordShopifySearchUsage(access);
    sendProgress(res, 'complete', 100, 'Search complete!');
    sendSSE(res, 'complete', {
      success: true, searchType: 'from-images',
      processing_time: parseFloat(((Date.now() - startTime) / 1000).toFixed(2))
    });
  } catch (error) {
    console.error('❌ from-images error:', error.message);
    sendSSE(res, 'error', { message: error.message || 'Re-analysis failed.' });
  }
  res.end();
});

// ============================================================================
// SEARCH PRODUCTS FROM KEYWORDS (SSE)
// ============================================================================
/**
 * POST /api/search/from-keywords
 * Accepts an array of keywords, searches eBay directly, returns products via SSE.
 * Reuses existing ebay-service and scoring-service.
 * Body (JSON): { keywords: string[], analysisData?: object }
 */
app.post('/api/search/from-keywords', async (req, res) => {
  const startTime = Date.now();
  const { keywords, analysisData } = req.body || {};

  const access = await enforceShopifySearchAccess(req);
  if (!access.allowed) {
    return res.status(access.status || 429).json(access.response);
  }

  // SSE headers
  res.setHeader('Content-Type', 'text/event-stream');
  res.setHeader('Cache-Control', 'no-cache');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('Access-Control-Allow-Origin', '*');
  res.flushHeaders();
  req.on('close', () => console.log('📴 Client disconnected (from-keywords)'));

  if (!Array.isArray(keywords) || keywords.length === 0) {
    sendSSE(res, 'error', { message: 'keywords array is required.' });
    res.end();
    return;
  }

  console.log('\n' + '='.repeat(60));
  console.log('🔤 Search products from keywords');
  console.log('='.repeat(60));
  console.log(`   Keywords: ${keywords.join(', ')}`);

  try {
    sendSSE(res, 'status', { step: 'search', message: `Searching eBay with ${keywords.length} keywords...` });
    sendProgress(res, 'search', 10, `Searching with ${keywords.length} keywords...`);

    const ebayResult = await searchProductsHybridByKeywords({
      shop: access.context?.shopId,
      keywords,
      productsPerKeyword: 4,
    });
    let products = (ebayResult.products || []).filter(p => {
      const name = (p.name || '').toLowerCase();
      return !['gift card', 'gift cards', 'voucher', 'e-gift'].some(t => name.includes(t));
    });
    sendProgress(res, 'search', 50, `Found ${products.length} products on eBay`);

    if (products.length === 0) {
      sendSSE(res, 'products_basic', { products: [], total_products: 0, message: 'No matching products found.' });
    } else {
      const combinedQuery = keywords.join(' ');
      const productsWithQuery = products.map((p, index) => ({
        ...p, _index: index,
        search_query: p.search_query || combinedQuery,
        image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
      }));

      sendSSE(res, 'products_basic', {
        products: productsWithQuery.map(p => ({
          id: p.id, name: p.name, url: p.url, image: p.image, price: p.price,
          priceValue: p.priceValue, priceCurrency: p.priceCurrency, condition: p.condition,
          originalPrice: p.originalPrice || null,
          originalPriceValue: p.originalPriceValue ?? null,
          originalPriceCurrency: p.originalPriceCurrency || null,
          discountPercentage: p.discountPercentage || null,
          priceTreatment: p.priceTreatment || null,
          seller: p.seller, search_query: p.search_query, description: p.description || '',
          categories: p.categories || [], match_score: null, score_breakdown: null
        })),
        total_products: productsWithQuery.length,
        ebay_widget: generateEbayWidgetEmbed(productsWithQuery)
      });

      sendProgress(res, 'search', 55, 'Scoring products...', { current: 0, total: productsWithQuery.length });

      for (let i = 0; i < productsWithQuery.length; i++) {
        const product = productsWithQuery[i];
        // Use provided analysisData for scoring if available, otherwise simple order-based scoring
        let scoring;
        if (analysisData && analysisData.contents) {
          scoring = calculateProductScore(product, analysisData);
        } else {
          const score = Math.max(50, 100 - (i * 5));
          scoring = { finalScore: score, breakdown: { content: score, color: 0, category: 0, theme: 0 } };
        }
        sendSSE(res, 'product_score', {
          index: i, url: product.url, id: product.id,
          match_score: scoring.finalScore, score_breakdown: scoring.breakdown
        });
        sendProgress(res, 'search', 55 + Math.round(((i + 1) / productsWithQuery.length) * 40),
          `Scored ${i + 1}/${productsWithQuery.length}`, { current: i + 1, total: productsWithQuery.length });
      }
      sendProgress(res, 'search', 95, 'All products scored!');
    }

    await recordShopifySearchUsage(access);
    sendProgress(res, 'complete', 100, 'Search complete!');
    sendSSE(res, 'complete', {
      success: true, searchType: 'from-keywords',
      processing_time: parseFloat(((Date.now() - startTime) / 1000).toFixed(2))
    });
  } catch (error) {
    console.error('❌ from-keywords error:', error.message);
    sendSSE(res, 'error', { message: error.message || 'Keyword search failed.' });
  }
  res.end();
});

// ============================================================================
// PRODUCT RELEVANCE ENDPOINT
// ============================================================================

/**
 * POST /api/product/relevance
 * Generate AI explanation for why a product is relevant to a search query
 */
app.post('/api/product/relevance', async (req, res) => {
  const { searchQuery, visualContext, keywords, product } = req.body;
  
  // For direct photo upload: use AI-generated image description when no text query
  const effectiveContext = searchQuery || visualContext || '';
  
  console.log('\n🔍 Product Relevance Request:');
  console.log(`   Query: ${searchQuery || '(none)'}`);
  if (visualContext) console.log(`   Visual context: ${String(visualContext).substring(0, 80)}...`);
  console.log(`   Keywords: ${keywords}`);
  console.log(`   Product: ${product?.name || 'Unknown'}`);
  
  // Validate: need either search query or visual context (e.g. from photo upload)
  if (!effectiveContext) {
    return res.status(400).json({
      success: false,
      message: 'searchQuery or visualContext is required'
    });
  }
  
  if (!product || !product.name) {
    return res.status(400).json({
      success: false,
      message: 'product with name is required'
    });
  }
  
  try {
    const explanation = await explainProductRelevance(
      effectiveContext,
      keywords || [],
      product,
      !!visualContext
    );
    
    console.log(`   ✅ Generated explanation: ${explanation.substring(0, 100)}...`);
    
    res.status(200).json({
      success: true,
      explanation: explanation
    });
    
  } catch (error) {
    console.error('❌ Error generating relevance explanation:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to generate explanation',
      error: error.message
    });
  }
});

// ============================================================================
// DEEP FETCH ENDPOINT (On-demand expansion, additive only)
// ============================================================================

// ============================================================================
// DB-ONLY FUZZY SEARCH (Shopify DB only)
// ============================================================================

/**
 * POST /api/search/db-fuzzy
 * Body: { query: string, limit?: number }
 * Returns DB-only Shopify products (no eBay fallback).
 */
app.post('/api/search/db-fuzzy', async (req, res) => {
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error || 'Unauthorized shop request' });
    }

    const { query, limit } = req.body || {};
    const normalizedQuery = String(query || '').trim();
    if (!normalizedQuery) {
      return res.status(400).json({ success: false, message: 'query is required' });
    }

    const safeLimit = Number.isFinite(Number(limit)) ? Math.max(1, Number(limit)) : 20;
    const shopDomain = String(auth.shopId || '').trim().toLowerCase();

    const products = await searchProductsFromDB({
      shop: shopDomain,
      keywords: [normalizedQuery],
      limit: safeLimit,
      offset: 0,
    });

    const shopBaseUrl = shopDomain ? `https://${shopDomain}` : '';
    const safeProducts = (products || []).map((product) => {
      const title = String(product?.title || product?.name || '').trim();
      const rawUrl = String(product?.url || '').trim();
      const lowerUrl = rawUrl.toLowerCase();
      const usesEbay = lowerUrl.includes('ebay');
      const mismatchedShop = shopDomain && rawUrl && !lowerUrl.includes(shopDomain);
      const safeUrl = (shopBaseUrl && (usesEbay || mismatchedShop || !rawUrl))
        ? `${shopBaseUrl}/search?q=${encodeURIComponent(title || normalizedQuery)}`
        : rawUrl;

      return {
        ...product,
        url: safeUrl,
        shop: shopDomain,
        source: 'shopify_db',
      };
    });

    return res.status(200).json({ success: true, products: safeProducts });
  } catch (error) {
    console.error('❌ DB-only fuzzy search error:', error.message);
    return res.status(500).json({ success: false, message: 'DB fuzzy search failed', error: error.message });
  }
});

/**
 * POST /api/search/deep-fetch
 * Fetch additional products per AI keyword without changing the core flow.
 * Body:
 * - keywords: string[] (AI-generated keywords)
 * - productsPerKeyword: number (4, 8, 12, 20)
 * - analysis: object (optional) - Contains category, theme, contents[], color_palette[] for scoring
 */
app.post('/api/search/deep-fetch', async (req, res) => {
  try {
    const { keywords, productsPerKeyword, analysis, keywordOffsetMap } = req.body || {};
    const auth = resolveAuthenticatedShop(req, { allowWebsite: true });
    const shopForSearch = auth.ok ? auth.shopId : null;

    if (!Array.isArray(keywords) || keywords.length === 0) {
      return res.status(400).json({
        success: false,
        message: 'keywords array is required'
      });
    }

    const allowedDepths = [4, 8, 12, 20];
    const perKeyword = allowedDepths.includes(Number(productsPerKeyword))
      ? Number(productsPerKeyword)
      : 4;

    console.log('\n🔎 Deep Fetch request received:');
    console.log(`   Keywords: ${keywords.join(', ')}`);
    console.log(`   Products per keyword: ${perKeyword}`);

    const result = await searchProductsHybridByKeywords({
      shop: shopForSearch,
      keywords,
      productsPerKeyword: perKeyword,
      keywordOffsetMap,
    });

    // ✅ FIX 1: Calculate relevance scores for new products if analysis is provided
    let scoredProducts = result.products || [];
    if (analysis && (analysis.contents || analysis.color_palette)) {
      console.log(`   🎯 Calculating relevance scores for ${scoredProducts.length} products...`);
      scoredProducts = scoredProducts.map(product => {
        const scoring = calculateProductScore(product, analysis);
        return {
          ...product,
          match_score: scoring.finalScore,
          score_breakdown: scoring.breakdown
        };
      });
      console.log(`   ✅ Relevance scores calculated and applied`);
    }

    return res.status(200).json({
      success: result.success,
      products: scoredProducts,
      keywordResults: result.keywordResults || {},
      productsPerKeyword: perKeyword
    });
  } catch (error) {
    console.error('❌ Deep Fetch error:', error.message);
    return res.status(500).json({
      success: false,
      message: 'Deep Fetch failed',
      error: error.message
    });
  }
});

// ============================================================================
// SHOPIFY USAGE & BILLING STATE ENDPOINTS
// ============================================================================

app.get('/api/shopify/usage', async (req, res) => {
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error });
    }
    const shopDomain = auth.shopId;

    const usage = await subscriptionService.ensureBillingStatus(shopDomain);
    if (!usage) {
      return res.status(404).json({ success: false, message: 'Shop not found' });
    }

    return res.status(200).json({
      success: true,
      usage,
      limits: {
        freeMonthlyLimit: PLANS.FREE.usageLimit,
      },
    });
  } catch (error) {
    console.error('❌ Shopify usage read error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to fetch shop usage' });
  }
});

app.get('/api/shopify/referral/current', async (req, res) => {
  let client;
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error });
    }

    client = await getClient();
    const result = await shopifyAffiliateService.getCurrentAttribution(client, auth.shopId);
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('❌ Shopify referral current error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to load Shopify referral attribution' });
  } finally {
    if (client) await client.end();
  }
});

app.post('/api/shopify/referral/validate', async (req, res) => {
  let client;
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error });
    }

    client = await getClient();
    const validation = await shopifyAffiliateService.validateReferralCode(client, req.body?.referralCode || '');
    if (!validation.valid) {
      return res.status(400).json({ success: false, ...validation });
    }
    return res.status(200).json({ success: true, ...validation });
  } catch (error) {
    console.error('❌ Shopify referral validate error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to validate Shopify referral code' });
  } finally {
    if (client) await client.end();
  }
});

app.post('/api/shopify/referral/attribution', async (req, res) => {
  let client;
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error });
    }

    client = await getClient();
    const result = await shopifyAffiliateService.saveAttribution(client, {
      shopDomain: auth.shopId,
      referralCode: req.body?.referralCode || '',
      plan: req.body?.plan || 'free',
    });
    return res.status(200).json({ success: true, ...result });
  } catch (error) {
    console.error('❌ Shopify referral attribution error:', error.message);
    return res.status(error.status || 500).json({
      success: false,
      message: error.status === 400 ? error.message : 'Failed to save Shopify referral attribution',
    });
  } finally {
    if (client) await client.end();
  }
});

app.post('/api/shopify/billing-status', async (req, res) => {
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error });
    }
    const shopDomain = auth.shopId;
    const {
      plan,
      billingStatus,
      resetUsage,
      billingCycle,
      subscriptionId,
      chargeId,
      baseAmount,
      periodStart,
      periodEnd,
    } = req.body || {};

    const usage = await subscriptionService.setBillingState(shopDomain, {
      plan,
      billingStatus,
      resetUsage: !!resetUsage,
    });

    let affiliateAttribution = null;
    let affiliateLedger = null;
    let client;
    try {
      client = await getClient();
      affiliateAttribution = await shopifyAffiliateService.markBillingState(client, {
        shopDomain,
        plan,
        billingStatus,
        billingCycle,
      });

      if (plan === 'pro' && billingStatus === 'active') {
        affiliateLedger = await shopifyAffiliateService.recordSubscriptionCommission(client, {
          shopDomain,
          billingCycle: billingCycle || 'monthly',
          subscriptionId,
          chargeId,
          baseAmount,
          source: 'callback',
          periodStart,
          periodEnd,
        });
      }
    } catch (affiliateError) {
      console.warn('[Shopify Affiliates] Billing sync skipped:', affiliateError.message);
    } finally {
      if (client) await client.end();
    }

    return res.status(200).json({ success: true, usage, affiliateAttribution, affiliateLedger });
  } catch (error) {
    console.error('❌ Shopify billing status update error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to update billing status' });
  }
});

app.post('/api/shopify/schedule-downgrade', async (req, res) => {
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error });
    }
    const shopDomain = auth.shopId;
    const { effectiveDate, cancellationReason } = req.body || {};

    if (!effectiveDate) {
      return res.status(400).json({ success: false, message: 'effectiveDate is required' });
    }

    const usage = await subscriptionService.scheduleDowngrade(shopDomain, {
      effectiveDate,
      cancellationReason: cancellationReason || null,
    });

    console.log(
      `[Shopify schedule downgrade] ${shopDomain} effective=${effectiveDate}` +
      `${cancellationReason ? ` reason="${cancellationReason}"` : ""}`,
    );

    return res.status(200).json({ success: true, usage });
  } catch (error) {
    console.error('❌ Shopify schedule downgrade error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to schedule downgrade' });
  }
});

app.post('/api/shopify/usage/increment', async (req, res) => {
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error });
    }
    const shopDomain = auth.shopId;

    const usage = await subscriptionService.ensureBillingStatus(shopDomain);
    if (!isUsageLimitDisabled() && subscriptionService.isLimitReached(usage)) {
      return res.status(429).json(buildLimitReachedPayload());
    }

    await subscriptionService.incrementUsage(shopDomain);
    const updatedUsage = await subscriptionService.getShopUsage(shopDomain);

    return res.status(200).json({ success: true, usage: updatedUsage });
  } catch (error) {
    console.error('❌ Shopify usage increment error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to increment usage' });
  }
});

app.post('/api/shopify/uninstall-cleanup', async (req, res) => {
  try {
    const auth = resolveAuthenticatedShop(req);
    if (!auth.ok) {
      return res.status(auth.status || 401).json({ success: false, message: auth.error });
    }
    const shopDomain = auth.shopId;

    const cleanup = await subscriptionService.cleanupShopData(shopDomain);
    console.log(`[Shopify uninstall cleanup] ${shopDomain} -> ${JSON.stringify(cleanup)}`);
    return res.status(200).json({ success: true, cleanup });
  } catch (error) {
    console.error('❌ Shopify uninstall cleanup error:', error.message);
    return res.status(500).json({ success: false, message: 'Failed to cleanup shop data' });
  }
});

// ============================================================================
// WAITLIST ENDPOINTS (Unchanged)
// ============================================================================

// POST - Add waitlister
app.post('/api/waitlist', async (req, res) => {
  await testConnection();
  
  const { name, email, phone, categories, category, reason } = req.body;
  const finalCategories = categories || (category ? [category] : []);

  if (!name || !email || !phone || !reason) {
    return res.status(400).json({ 
      success: false, 
      message: 'Name, email, phone, and reason are required' 
    });
  }

  if (!finalCategories || !Array.isArray(finalCategories) || finalCategories.length === 0) {
    return res.status(400).json({ 
      success: false, 
      message: 'At least one category must be selected' 
    });
  }

  let client;
  
  try {
    client = await getClient();
    
    const checkQuery = 'SELECT * FROM waitlisters WHERE email = $1';
    const checkResult = await client.query(checkQuery, [email]);

    if (checkResult.rows.length > 0) {
      await client.end();
      return res.status(409).json({ 
        success: false, 
        message: 'This email is already on the waitlist' 
      });
    }

    const insertQuery = `
      INSERT INTO waitlisters (name, email, phone, category, reason, created_at)
      VALUES ($1, $2, $3, $4, $5, NOW())
      RETURNING *
    `;
    
    const result = await client.query(insertQuery, [
      name, email, phone, JSON.stringify(finalCategories), reason
    ]);
    
    await client.end();

    res.status(201).json({ 
      success: true, 
      message: 'Successfully joined the waitlist!',
      data: {
        id: result.rows[0].id,
        name: result.rows[0].name,
        email: result.rows[0].email,
        phone: result.rows[0].phone,
        categories: finalCategories,
        reason: result.rows[0].reason,
        created_at: result.rows[0].created_at
      }
    });

  } catch (error) {
    if (client) await client.end();
    console.error('❌ Database error:', error.message);
    res.status(500).json({ 
      success: false, 
      message: 'Server error. Please try again.',
      error: error.message
    });
  }
});

// GET - Retrieve all waitlisters
app.get('/api/waitlist', async (req, res) => {
  await testConnection();
  let client;
  
  try {
    client = await getClient();
    const result = await client.query('SELECT * FROM waitlisters ORDER BY created_at DESC');
    
    const waitlisters = result.rows.map(row => ({
      ...row,
      categories: row.category ? JSON.parse(row.category) : []
    }));
    
    await client.end();
    
    res.status(200).json({ 
      success: true, 
      count: waitlisters.length,
      data: waitlisters 
    });
  } catch (error) {
    if (client) await client.end();
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// GET - Get waitlist count
app.get('/api/waitlist/count', async (req, res) => {
  await testConnection();
  let client;
  
  try {
    client = await getClient();
    const result = await client.query('SELECT COUNT(*) FROM waitlisters');
    await client.end();
    
    res.status(200).json({ 
      success: true, 
      count: parseInt(result.rows[0].count)
    });
  } catch (error) {
    if (client) await client.end();
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// DELETE - Remove from waitlist
app.delete('/api/waitlist/:email', async (req, res) => {
  await testConnection();
  const { email } = req.params;
  let client;

  try {
    client = await getClient();
    const result = await client.query(
      'DELETE FROM waitlisters WHERE email = $1 RETURNING *',
      [email]
    );
    await client.end();

    if (result.rows.length === 0) {
      return res.status(404).json({ success: false, message: 'Email not found' });
    }

    res.status(200).json({ 
      success: true, 
      message: 'Removed from waitlist',
      data: result.rows[0]
    });
  } catch (error) {
    if (client) await client.end();
    res.status(500).json({ success: false, message: 'Server error' });
  }
});

// ============================================================================
// LEGACY ENDPOINTS (For backward compatibility)
// ============================================================================

// Unified search - redirects to appropriate handler
app.post('/api/unified-search', async (req, res) => {
  const { query } = req.body;
  console.log('🔄 Legacy unified-search called');

  const access = await enforceShopifySearchAccess(req);
  if (!access.allowed) {
    return res.status(access.status || 429).json(access.response);
  }
  
  // For legacy support, make a non-streaming response
  if (!query || !query.trim()) {
    return res.status(400).json({ success: false, message: 'Search query cannot be empty' });
  }
  
  try {
    const isPinterest = isPinterestUrl(query);
    
    if (isPinterest) {
      // Pinterest flow
      const scrapeResult = await scrapeWithRetry(scrapePinterestBoard, [query, 16]);
      
      if (!scrapeResult.success) {
        return res.status(500).json({ success: false, message: 'Failed to scrape Pinterest' });
      }
      
      // Create grid and analyze
      const gridOutputPath = path.join(scrapeResult.board_dir, 'combined_grid.jpg');
      const gridResult = await createGridFromDirectory(scrapeResult.board_dir, gridOutputPath, 16);
      const analysis = await analyzeImageWithGemini(gridResult.gridPath);
      
      // ============================================================================
      // ZART SEARCH - COMMENTED OUT (Replaced with eBay)
      // ============================================================================
      /*
      // Search ZART
      const combinedQuery = [...(analysis.contents || [])].slice(0, 5).join(' ');
      const products = await searchZart(combinedQuery, 6);
      const scoredProducts = scoreAndRankProducts(products.map(p => ({ ...p, search_query: combinedQuery })), analysis);
      
      return res.status(200).json({
        success: true,
        searchType: 'pinterest',
        board_name: scrapeResult.board_name,
        total_images: scrapeResult.total_images,
        analysis,
        board_images: scrapeResult.images,
        products: scoredProducts,
        total_products: scoredProducts.length
      });
      */
      
      // eBay Search (New Implementation)
      const combinedQuery = [...(analysis.contents || [])].join(' ');
      const ebayResult = await searchProductsHybridByKeywords({
        shop: access.context?.shopId,
        keywords: analysis.contents || [],
        productsPerKeyword: 4,
      }); // 4 per keyword, no limit
      const products = ebayResult.products || [];
      const scoredProducts = scoreAndRankProducts(products.map(p => ({ ...p, search_query: p.search_query || combinedQuery })), analysis);

      await recordShopifySearchUsage(access);
      
      return res.status(200).json({
        success: true,
        searchType: 'pinterest',
        board_name: scrapeResult.board_name,
        total_images: scrapeResult.total_images,
        analysis,
        board_images: scrapeResult.images,
        products: scoredProducts,
        total_products: scoredProducts.length,
        ebay_widget: generateEbayWidgetEmbed(scoredProducts)
      });
      
    } else {
      // ============================================================================
      // ZART KEYWORD SEARCH - COMMENTED OUT (Replaced with eBay)
      // ============================================================================
      /*
      // Keyword search
      const products = await searchZart(query, 6);
      
      return res.status(200).json({
        success: true,
        searchType: 'keyword',
        products: products.map((p, i) => ({
          ...p,
          search_query: query,
          match_score: 100 - (i * 5),
          score_breakdown: { content: 100 - (i * 5), color: 0, category: 0, theme: 0 }
        })),
        total_products: products.length
      });
      */
      
      // eBay Keyword Search (New Implementation)
      const ebayResult = await searchProductsHybridByKeywords({
        shop: access.context?.shopId,
        keywords: [query],
        productsPerKeyword: 12,
      });
      const products = ebayResult.products || [];

      await recordShopifySearchUsage(access);
      
      return res.status(200).json({
        success: true,
        searchType: 'keyword',
        products: products.map((p, i) => ({
          ...p,
          search_query: query,
          match_score: 100 - (i * 5),
          score_breakdown: { content: 100 - (i * 5), color: 0, category: 0, theme: 0 }
        })),
        total_products: products.length,
        ebay_widget: generateEbayWidgetEmbed(products)
      });
    }
    
  } catch (error) {
    console.error('❌ Error:', error.message);
    res.status(500).json({ success: false, message: error.message });
  }
});

// ============================================================================
// ADMIN & DEBUG ENDPOINTS
// ============================================================================

app.get('/api/admin/waitlisters', async (req, res) => {
  await testConnection();
  let client;
  
  try {
    client = await getClient();
    const countResult = await client.query('SELECT COUNT(*) as total FROM waitlisters');
    const dataResult = await client.query(`
      SELECT id, name, email, phone, category, reason, created_at,
             current_database() as database_name
      FROM waitlisters ORDER BY created_at DESC
    `);
    
    const waitlisters = dataResult.rows.map(row => ({
      ...row,
      categories: row.category ? JSON.parse(row.category) : []
    }));
    
    await client.end();
    
    res.status(200).json({ 
      success: true,
      database: dataResult.rows[0]?.database_name || 'neondb',
      total_count: parseInt(countResult.rows[0].total),
      data: waitlisters
    });
  } catch (error) {
    if (client) await client.end();
    res.status(500).json({ success: false, message: error.message });
  }
});

app.get('/api/debug/connection', async (req, res) => {
  let client;
  
  try {
    client = await getClient();
    const result = await client.query(`
      SELECT current_database() as database_name,
             current_user as user_name,
             version() as postgres_version,
             (SELECT COUNT(*) FROM waitlisters) as waitlisters_count
    `);
    await client.end();
    
    res.status(200).json({
      success: true,
      database_info: result.rows[0],
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    if (client) await client.end();
    res.status(500).json({ success: false, error: error.message });
  }
});

// ============================================================================
// eBay Widget Proxy Endpoints
// These endpoints proxy requests from ebay-items-react-widget to the eBay Browse API
// The widget sends POST requests and expects raw eBay API responses
// ============================================================================

/**
 * POST /search - Keyword search proxy for ebay-items-react-widget
 * Request body: { searchTerm, limit, sort, marketplaceId, charityIds, searchURL }
 * Returns: Raw eBay Browse API response (itemSummaries, total, offset, prev, next)
 */
app.post('/search', async (req, res) => {
  try {
    const { searchTerm, limit = 50, sort, marketplaceId = 'EBAY_US', charityIds, searchURL } = req.body;
    
    console.log('\n🔍 eBay Widget Search Request:', { searchTerm, limit, sort, marketplaceId, searchURL: searchURL ? 'provided' : 'none' });

    const token = await getAccessToken();
    const baseUrl = process.env.EBAY_SANDBOX === 'true' 
      ? 'https://api.sandbox.ebay.com' 
      : 'https://api.ebay.com';

    let fetchUrl;
    
    if (searchURL) {
      // Pagination: widget provides the full URL from prev/next
      fetchUrl = searchURL;
    } else {
      // New search: build the URL
      const params = new URLSearchParams({
        q: searchTerm || '',
        limit: Math.min(limit, 200).toString(),
      });
      if (sort && sort !== '-') {
        params.append('sort', sort);
      }
      if (charityIds) {
        params.append('charity_ids', charityIds);
      }
      fetchUrl = `${baseUrl}/buy/browse/v1/item_summary/search?${params.toString()}`;
    }

    console.log(`   Fetching: ${fetchUrl}`);

    const campaignId = process.env.EBAY_CAMPAIGN_ID || '';
    const response = await fetch(fetchUrl, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-EBAY-C-MARKETPLACE-ID': marketplaceId,
        'X-EBAY-C-ENDUSERCTX': `affiliateCampaignId=${campaignId},affiliateReferenceId=moodscout`,
      },
    });

    const data = await response.json();
    
    if (!response.ok) {
      console.error('❌ eBay Widget Search Error:', data);
      return res.status(response.status).json(data);
    }

    console.log(`   ✅ Found ${data.total || 0} results, returning ${data.itemSummaries?.length || 0} items`);
    res.json(data);
  } catch (error) {
    console.error('❌ eBay Widget Search Error:', error.message);
    res.status(500).json({ errors: [{ message: error.message }] });
  }
});

/**
 * POST /search_by_image - Image search proxy for ebay-items-react-widget
 * Request body: { imageData (base64), limit, sort, marketplaceId, charityIds, searchURL }
 * Returns: Raw eBay Browse API response
 */
app.post('/search_by_image', async (req, res) => {
  try {
    const { imageData, limit = 50, sort, marketplaceId = 'EBAY_US', charityIds, searchURL } = req.body;

    console.log('\n📷 eBay Widget Image Search Request:', { hasImage: !!imageData, limit, sort });

    const token = await getAccessToken();
    const baseUrl = process.env.EBAY_SANDBOX === 'true'
      ? 'https://api.sandbox.ebay.com'
      : 'https://api.ebay.com';

    let fetchUrl;
    let fetchOptions;

    if (searchURL) {
      // Pagination
      fetchUrl = searchURL;
      fetchOptions = {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-EBAY-C-MARKETPLACE-ID': marketplaceId,
          'X-EBAY-C-ENDUSERCTX': `affiliateCampaignId=${process.env.EBAY_CAMPAIGN_ID || ''},affiliateReferenceId=moodscout`,
        },
        body: JSON.stringify({ image: imageData }),
      };
    } else {
      const params = new URLSearchParams({ limit: Math.min(limit, 200).toString() });
      if (sort && sort !== '-') {
        params.append('sort', sort);
      }
      if (charityIds) {
        params.append('charity_ids', charityIds);
      }
      fetchUrl = `${baseUrl}/buy/browse/v1/item_summary/search_by_image?${params.toString()}`;
      fetchOptions = {
        method: 'POST',
        headers: {
          'Authorization': `Bearer ${token}`,
          'Content-Type': 'application/json',
          'X-EBAY-C-MARKETPLACE-ID': marketplaceId,
          'X-EBAY-C-ENDUSERCTX': `affiliateCampaignId=${process.env.EBAY_CAMPAIGN_ID || ''},affiliateReferenceId=moodscout`,
        },
        body: JSON.stringify({ image: imageData }),
      };
    }

    console.log(`   Fetching: ${fetchUrl}`);
    const response = await fetch(fetchUrl, fetchOptions);
    const data = await response.json();

    if (!response.ok) {
      console.error('❌ eBay Widget Image Search Error:', data);
      return res.status(response.status).json(data);
    }

    console.log(`   ✅ Found ${data.total || 0} results, returning ${data.itemSummaries?.length || 0} items`);
    res.json(data);
  } catch (error) {
    console.error('❌ eBay Widget Image Search Error:', error.message);
    res.status(500).json({ errors: [{ message: error.message }] });
  }
});

// ============================================================================
// AUTH + ADMIN + REFERRAL ROUTES (Additive — does NOT touch existing endpoints)
// ============================================================================
const createAuthRoutes = require('./routes/auth');
const createAdminRoutes = require('./routes/admin');
const createReferralRoutes = require('./routes/referral');
const createShopifyAffiliateRoutes = require('./routes/shopify-affiliates');
const createAdminShopifyAffiliateRoutes = require('./routes/admin-shopify-affiliates');
const createProductWebhookRoutes = require('./routes/webhooks/products');
const createComplianceWebhookRoutes = require('./routes/webhooks/compliance');
const shopifyAffiliateService = require('./services/shopify-affiliate-service');
const createBlogRoutes = require('./routes/blog');
const createAdminBlogRoutes = require('./routes/admin-blog');
const createReportRoutes = require('./routes/reports');
const createAdminReportRoutes = require('./routes/admin-reports');
const createStripeWebhookRoutes = require('./routes/webhooks/stripe');

app.use('/api/webhooks/stripe', express.raw({ type: 'application/json' }), createStripeWebhookRoutes(getClient));
app.use('/api/auth', createAuthRoutes(getClient));
app.use('/api/shopify-affiliates', createShopifyAffiliateRoutes(getClient));
app.use('/api/admin/shopify-affiliates', createAdminShopifyAffiliateRoutes(getClient));
app.use('/api/admin/blog', createAdminBlogRoutes(getClient));
app.use('/api/admin/reports', createAdminReportRoutes(getClient));
app.use('/api/admin', createAdminRoutes(getClient));
app.use('/api/referral', createReferralRoutes(getClient));
app.use('/api/blog', createBlogRoutes(getClient));
app.use('/api/report', createReportRoutes(getClient));
app.use('/api/shopify/products', createProductWebhookRoutes(resolveAuthenticatedShop));
app.use('/webhooks', createComplianceWebhookRoutes({ subscriptionService }));

// ─── Database Migration Endpoint (run once to create referral tables) ─────
app.post('/api/admin/migrate-referral', async (req, res) => {
  // Quick auth check — reuse admin header
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Admin ')) {
    return res.status(401).json({ error: 'Admin auth required' });
  }
  const client = await getClient();
  try {
    const fs = require('fs');
    const path = require('path');
    const sql = fs.readFileSync(path.join(__dirname, 'database', 'referral-schema.sql'), 'utf8');
    await client.query(sql);

    const stripeMigrationPath = path.join(__dirname, 'database', 'stripe-schema-migration.sql');
    if (fs.existsSync(stripeMigrationPath)) {
      const stripeSql = fs.readFileSync(stripeMigrationPath, 'utf8');
      await client.query(stripeSql);
    }

    console.log('✅ Referral system and Stripe tables created/updated');
    res.json({ success: true, message: 'Referral and Stripe system tables created successfully' });
  } catch (error) {
    console.error('❌ Migration error:', error.message);
    res.status(500).json({ error: error.message });
  } finally {
    await client.end();
  }
});

app.post('/api/admin/migrate-shopify-affiliates', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Admin ')) {
    return res.status(401).json({ error: 'Admin auth required' });
  }
  const client = await getClient();
  try {
    const sql = fs.readFileSync(path.join(__dirname, 'database', 'shopify-affiliate-schema.sql'), 'utf8');
    await client.query(sql);
    console.log('✅ Shopify developer affiliate tables created/updated');
    res.json({ success: true, message: 'Shopify developer affiliate tables created successfully' });
  } catch (error) {
    console.error('❌ Shopify affiliate migration error:', error.message);
    res.status(500).json({ error: error.message });
  } finally {
    await client.end();
  }
});

app.post('/api/admin/migrate-blog', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Admin ')) {
    return res.status(401).json({ error: 'Admin auth required' });
  }
  const client = await getClient();
  try {
    const sql = fs.readFileSync(path.join(__dirname, 'database', 'blog-schema.sql'), 'utf8');
    await client.query(sql);
    logger.info('✅ Blog system tables created/updated');
    res.json({ success: true, message: 'Blog system tables created successfully' });
  } catch (error) {
    console.error('❌ Blog migration error:', error.message);
    res.status(500).json({ error: error.message });
  } finally {
    await client.end();
  }
});

app.post('/api/admin/migrate-error-reports', async (req, res) => {
  const authHeader = req.headers.authorization;
  if (!authHeader || !authHeader.startsWith('Admin ')) {
    return res.status(401).json({ error: 'Admin auth required' });
  }
  const client = await getClient();
  try {
    const sql = fs.readFileSync(path.join(__dirname, 'database', 'error-reports-schema.sql'), 'utf8');
    await client.query(sql);
    logger.info('✅ Error reports table created/updated');
    res.json({ success: true, message: 'Error reports table created successfully' });
  } catch (error) {
    console.error('❌ Error reports migration error:', error.message);
    res.status(500).json({ error: error.message });
  } finally {
    await client.end();
  }
});

// Health check
app.get('/health', (req, res) => {
  res.status(200).json({ 
    status: 'OK', 
    message: 'Server is running (Node.js only - no Python dependency)',
    timestamp: new Date().toISOString()
  });
});

// Deployment diagnostics (useful when Vercel appears to serve stale code)
app.get('/api/debug/deploy', (req, res) => {
  res.status(200).json({
    success: true,
    runtime: {
      nodeEnv: process.env.NODE_ENV || null,
      vercel: process.env.VERCEL === '1',
      region: process.env.VERCEL_REGION || null,
    },
    git: {
      commitSha: process.env.VERCEL_GIT_COMMIT_SHA || null,
      commitRef: process.env.VERCEL_GIT_COMMIT_REF || null,
      repoSlug: process.env.VERCEL_GIT_REPO_SLUG || null,
    },
    build: {
      // Manually bump this if you need a deterministic marker while debugging deploy drift
      marker: 'search-access-context-fix-2026-04-05',
      generatedAt: new Date().toISOString(),
    },
  });
});

// Root route
app.get('/', (req, res) => {
  res.status(200).json({ 
    message: 'MoodScout API',
    version: '4.0.0',
    note: 'Now using eBay Browse API for product search (ZART scraper commented out)',
    ebay_mode: process.env.EBAY_SANDBOX === 'true' ? 'Sandbox' : 'Production',
    endpoints: {
      health: '/health',
      searchStream: '/api/search/stream?query=...',
      unifiedSearch: '/api/unified-search',
      waitlist: '/api/waitlist',
      waitlistCount: '/api/waitlist/count',
      adminView: '/api/admin/waitlisters',
      debug: '/api/debug/connection'
    }
  });
});

// ─── Global error handler — captures uncaught request errors ──────
// Express identifies error-handling middleware by its 4 arguments.
// Logs the error to the error_reports table (best-effort) and returns 500.
app.use(async (err, req, res, next) => {
  console.error('❌ Unhandled request error:', err.message);
  try {
    const client = await getClient();
    try {
      await client.query(
        `INSERT INTO error_reports (type, source, severity, message, stack, url, user_agent, context)
         VALUES ('auto', 'backend', 'crash', $1, $2, $3, $4, $5)`,
        [
          (err.message || 'Unknown error').slice(0, 5000),
          (err.stack || '').slice(0, 20000),
          (req.originalUrl || '').slice(0, 1000),
          (req.headers['user-agent'] || '').slice(0, 500),
          JSON.stringify({ method: req.method }),
        ]
      );
    } finally {
      await client.end();
    }
  } catch (logErr) {
    console.error('❌ Failed to persist backend error report:', logErr.message);
  }
  if (res.headersSent) return next(err);
  res.status(err.status || 500).json({ error: 'Internal server error' });
});

// Cleanup on exit
process.on('SIGINT', async () => {
  console.log('\n🔒 Shutting down...');
  await closeBrowser();
  process.exit(0);
});

process.on('SIGTERM', async () => {
  await closeBrowser();
  process.exit(0);
});

// Export for Vercel serverless
module.exports = app;

// Only listen outside Vercel/serverless. (NODE_ENV=production alone is not
// enough — local prod-like runs still need a listening server.)
const isServerless =
  process.env.VERCEL === '1' ||
  process.env.VERCEL === 'true' ||
  !!process.env.AWS_LAMBDA_FUNCTION_NAME;
if (!isServerless) {
  app.listen(PORT, () => {
    console.log(`Server running on http://localhost:${PORT}`);
    console.log('Node.js only - no Python dependency required');
  });
}

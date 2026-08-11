import { Hono } from 'hono';
import { cors } from 'hono/cors';

import searchRoutes from './routes/search.js';
import productsRoutes from './routes/products.js';
import authRoutes from './routes/auth.js';
import waitlistRoutes from './routes/waitlist.js';
import shopifyRoutes from './routes/shopify.js';

import adminBlogRoutes from './routes/admin-blog.js';
import adminReportsRoutes from './routes/admin-reports.js';
import adminShopifyAffiliatesRoutes from './routes/admin-shopify-affiliates.js';
import adminRoutes from './routes/admin.js';
import blogRoutes from './routes/blog.js';
import referralRoutes from './routes/referral.js';
import reportsRoutes from './routes/reports.js';
import shopifyAffiliatesRoutes from './routes/shopify-affiliates.js';

import webhookComplianceRoutes from './routes/webhooks/compliance.js';
import webhookProductsRoutes from './routes/webhooks/products.js';
import webhookStripeRoutes from './routes/webhooks/stripe.js';

import { createGetClient } from './lib/db.js';

const app = new Hono();

// Global Middleware
app.use('*', async (c, next) => {
  // Initialize Neon Serverless pool per request lifecycle
  if (!c.env.DB) {
    const getClient = createGetClient(c.env);
    c.env.DB = await getClient();
  }
  await next();
});

// Configure CORS
app.use('*', async (c, next) => {
  const corsMiddleware = cors({
    origin: (origin) => {
      const allowed = [
        'https://www.moodscout.shop',
        'https://moodscout.shop',
        'http://localhost:3000',
        'http://127.0.0.1:3000',
        'https://frontend-cloudflare.moodscoutshop.workers.dev'
      ];
      if (!origin) return 'https://moodscout.shop';
      if (allowed.includes(origin)) return origin;
      if (origin.endsWith('.pages.dev') || origin.endsWith('.workers.dev')) return origin;
      if (c.env && c.env.FRONTEND_URL === origin) return origin;
      
      return 'https://moodscout.shop';
    },
    credentials: true,
  });
  return corsMiddleware(c, next);
});

// Global error handler
app.onError(async (err, c) => {
  console.error('💥 Unhandled request error:', err.message);
  try {
    const client = c.env.DB;
    if (client) {
      c.executionCtx.waitUntil((async () => {
        try {
          await client.query(
            `INSERT INTO error_reports (type, source, severity, message, stack, url, user_agent, context)
             VALUES ('auto', 'backend', 'crash', $1, $2, $3, $4, $5)`,
            [
              (err.message || 'Unknown error').slice(0, 5000),
              (err.stack || '').slice(0, 20000),
              (c.req.url || '').slice(0, 1000),
              (c.req.header('user-agent') || '').slice(0, 500),
              JSON.stringify({ method: c.req.method }),
            ]
          );
        } catch (logErr) {
          console.error('❌ Failed to persist backend error report:', logErr.message);
        }
      })());
    }
  } catch (e) {
    // ignore
  }
  return c.json({ error: 'Internal server error' }, 500);
});

// Root & Health
app.get('/', (c) => {
  return c.json({
    message: 'MoodScout API',
    version: '4.0.0',
    note: 'Cloudflare Workers Edition',
    endpoints: {
      health: '/health',
      searchStream: '/api/search/stream?query=...',
    }
  });
});

app.get('/health', (c) => c.json({ status: 'ok', timestamp: new Date().toISOString() }));

// Mount Core Routes
app.route('/api/search', searchRoutes);
app.route('/api/product', productsRoutes);
app.route('/api/auth', authRoutes);
app.route('/api/waitlist', waitlistRoutes);
app.route('/api/shopify', shopifyRoutes);

// Mount Admin Routes
app.route('/api/admin/blog', adminBlogRoutes);
app.route('/api/admin/reports', adminReportsRoutes);
app.route('/api/admin/shopify-affiliates', adminShopifyAffiliatesRoutes);
app.route('/api/admin', adminRoutes);

// Mount Application Routes
app.route('/api/blog', blogRoutes);
app.route('/api/referral', referralRoutes);
app.route('/api/reports', reportsRoutes);
app.route('/api/shopify-affiliates', shopifyAffiliatesRoutes);

// Mount Webhooks
app.route('/webhooks/customers', webhookComplianceRoutes);
app.route('/webhooks/shop', webhookComplianceRoutes);
app.route('/webhooks', webhookProductsRoutes);
app.route('/webhooks', webhookStripeRoutes);

// Fallback for unified-search
app.post('/api/unified-search', async (c) => {
  return c.json({ success: false, message: 'Please use /api/search/stream or /api/search/stream-images' }, 400);
});

export default app;

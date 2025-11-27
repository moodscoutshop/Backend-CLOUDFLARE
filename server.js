const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { Pool } = require('pg');
const fetch = require('node-fetch');

const app = express();
const PORT = process.env.PORT || 5000;

/* ----------------------
   CORS CONFIG
----------------------- */
const allowedOrigin = "https://frontend-xi-nine-73.vercel.app";

app.use(
  cors({
    origin: allowedOrigin,
    credentials: true,
  })
);

app.use(bodyParser.json());

/* ----------------------
   DATABASE CONNECTION - IMPROVED
----------------------- */
console.log('🔧 Using HARDCODED database connection string');

// HARCODED CONNECTION STRING
const DATABASE_URL = 'postgresql://neondb_owner:npg_5bw7QfcSqVPn@ep-mute-poetry-a861dz1v-pooler.eastus2.azure.neon.tech/neondb?sslmode=require&channel_binding=require';

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { 
    rejectUnauthorized: false 
  },
  connectionTimeoutMillis: 5000, // Shorter timeout
  idleTimeoutMillis: 30000,
  max: 10, // Limit connections
});

// Better connection handling
pool.on('connect', () => {
  console.log('✅ Database client connected');
});

pool.on('error', (err) => {
  console.error('❌ Database pool error:', err);
});

// Simple connection test without holding connection
const testDatabase = async () => {
  let client;
  try {
    console.log('🔄 Testing database connection...');
    client = await pool.connect();
    const result = await client.query('SELECT NOW() as time');
    console.log('✅ Database connected successfully! Time:', result.rows[0].time);
    return true;
  } catch (error) {
    console.error('❌ Database connection failed:', error.message);
    return false;
  } finally {
    if (client) client.release();
  }
};

// Test on startup but don't hold connection
testDatabase();

/* ----------------------
   ROUTES
----------------------- */

// Root endpoint
app.get("/", (req, res) => {
  res.json({ 
    status: "OK", 
    message: "MoodScout Backend API is running!",
    database: "Using hardcoded connection",
    note: "Frontend should call /api/waitlisters (not /api/waitlist)",
    endpoints: [
      'POST /api/waitlisters - Join waitlist',
      'GET /api/waitlisters - Get all waitlisters', 
      'GET /api/waitlisters/count - Get count',
      'GET /api/waitlisters/categories/stats - Category statistics',
      'GET /api/etsy/search - Etsy search',
      'GET /health - Health check'
    ]
  });
});

// Health check - quick test
app.get("/health", async (req, res) => {
  try {
    const result = await pool.query('SELECT 1 as test');
    res.json({ 
      status: "OK", 
      database: "Connected",
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.json({ 
      status: "OK", 
      database: "Connection issue: " + error.message,
      timestamp: new Date().toISOString()
    });
  }
});

// ADD THIS: Route for /api/waitlist to redirect or handle old calls
app.all("/api/waitlist", (req, res) => {
  res.status(404).json({
    success: false,
    message: "Endpoint moved to /api/waitlisters. Please update your frontend to use /api/waitlisters",
    correct_endpoint: "/api/waitlisters"
  });
});

// POST - Add waitlister (CORRECT ENDPOINT)
app.post("/api/waitlisters", async (req, res) => {
  const { name, email, phone, categories, category, reason } = req.body;

  console.log('📝 Received waitlist request:', { email, name });

  // Handle both single category and multiple categories
  const finalCategories = categories || (category ? [category] : []);

  // Validation
  if (!name || !email || !phone || !reason) {
    return res.status(400).json({
      success: false,
      message: "Name, email, phone, and reason are required",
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
    client = await pool.connect();
    
    // Check if email exists
    const checkResult = await client.query(
      "SELECT * FROM waitlisters WHERE email = $1",
      [email]
    );

    if (checkResult.rows.length > 0) {
      return res.status(409).json({
        success: false,
        message: "This email is already on the waitlist",
      });
    }

    // Insert with JSONB categories
    const insertResult = await client.query(
      `INSERT INTO waitlisters (name, email, phone, category, reason)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING *`,
      [name, email, phone, finalCategories, reason]
    );

    console.log('✅ New waitlister added:', insertResult.rows[0].email);

    res.status(201).json({
      success: true,
      message: "Successfully joined the waitlist!",
      data: {
        ...insertResult.rows[0],
        categories: finalCategories
      },
    });
  } catch (error) {
    console.error("❌ Database error:", error.message);
    res.status(500).json({ 
      success: false, 
      message: "Server error",
      error: error.message 
    });
  } finally {
    if (client) client.release();
  }
});

// [KEEP ALL YOUR OTHER ROUTES THE SAME - GET /api/waitlisters, etc.]

app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`🔧 Using HARDCODED database connection`);
});

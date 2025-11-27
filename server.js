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
   DATABASE CONNECTION - OPTIMIZED FOR SERVERLESS
----------------------- */
console.log('🔧 Using HARDCODED database connection (serverless optimized)');

// HARDCODED CONNECTION STRING - Using pooled connection
const DATABASE_URL = 'postgresql://neondb_owner:npg_5bw7QfcSqVPn@ep-mute-poetry-a861dz1v-pooler.eastus2.azure.neon.tech/neondb?sslmode=require';

// Serverless-optimized pool configuration
const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { 
    rejectUnauthorized: false 
  },
  connectionTimeoutMillis: 30000,  // Increased timeout
  idleTimeoutMillis: 30000,
  max: 1,  // CRITICAL: Use only 1 connection for serverless
  min: 0,  // Don't maintain idle connections
  allowExitOnIdle: true  // Allow process to exit when idle
});

pool.on('connect', () => {
  console.log('✅ Database client connected');
});

pool.on('error', (err) => {
  console.error('❌ Database pool error:', err.message);
});

// Don't test database on startup for serverless
// Testing will happen on first actual request

/* ----------------------
   ROUTES
----------------------- */

// Root endpoint
app.get("/", (req, res) => {
  res.json({ 
    status: "OK", 
    message: "MoodScout Backend API is running!",
    database: "Serverless-optimized connection",
    timestamp: new Date().toISOString(),
    endpoints: [
      'POST /api/waitlist - Join waitlist (legacy)',
      'POST /api/waitlisters - Join waitlist (new)',
      'GET /api/waitlist - Get all waitlisters (legacy)',
      'GET /api/waitlisters - Get all waitlisters (new)',
      'GET /api/waitlist/count - Get count (legacy)',
      'GET /api/waitlisters/count - Get count (new)',
      'GET /api/waitlisters/categories/stats - Category statistics',
      'GET /api/etsy/search - Etsy search',
      'GET /health - Health check',
      'GET /db-test - Database connection test'
    ]
  });
});

// Health check - lightweight
app.get("/health", (req, res) => {
  res.json({ 
    status: "OK", 
    message: "Server is running",
    timestamp: new Date().toISOString()
  });
});

// Database connection test
app.get("/db-test", async (req, res) => {
  console.log('🔄 Testing database connection...');
  let client;
  try {
    client = await pool.connect();
    console.log('✅ Client acquired from pool');
    
    const result = await client.query('SELECT NOW() as time, current_database() as db');
    console.log('✅ Query executed successfully');
    
    const tableCheck = await client.query(`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'waitlisters'
      ORDER BY ordinal_position
    `);
    
    res.json({
      success: true,
      message: "Database connected!",
      database: result.rows[0].db,
      databaseTime: result.rows[0].time,
      tableExists: tableCheck.rows.length > 0,
      columns: tableCheck.rows.map(col => `${col.column_name} (${col.data_type})`)
    });
  } catch (error) {
    console.error('❌ Database test failed:', error.message);
    res.status(500).json({
      success: false,
      error: error.message,
      code: error.code,
      hint: 'Check if Neon database is active and connection string is correct'
    });
  } finally {
    if (client) {
      client.release();
      console.log('✅ Client released back to pool');
    }
  }
});

/* ----------------------
   WAITLIST ENDPOINTS - BOTH /api/waitlist AND /api/waitlisters
----------------------- */

// POST - Add waitlister (BOTH endpoints for compatibility)
const addWaitlister = async (req, res) => {
  const { name, email, phone, categories, category, reason } = req.body;

  console.log('📝 Waitlist POST request received:', { email, name });

  // Handle both single and multiple categories
  const finalCategories = categories || (category ? [category] : []);

  // Validation
  if (!name || !email || !phone || !reason) {
    console.log('❌ Validation failed: missing required fields');
    return res.status(400).json({
      success: false,
      message: "Name, email, phone, and reason are required",
    });
  }

  if (!finalCategories || !Array.isArray(finalCategories) || finalCategories.length === 0) {
    console.log('❌ Validation failed: no categories');
    return res.status(400).json({ 
      success: false, 
      message: 'At least one category must be selected' 
    });
  }

  let client;
  try {
    console.log('🔄 Acquiring database client...');
    client = await pool.connect();
    console.log('✅ Database client acquired');
    
    // Check if email exists
    const checkResult = await client.query(
      "SELECT * FROM waitlisters WHERE email = $1",
      [email]
    );

    if (checkResult.rows.length > 0) {
      console.log('⚠️ Email already exists:', email);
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
      [name, email, phone, JSON.stringify(finalCategories), reason]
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
    console.error("Error details:", error);
    res.status(500).json({ 
      success: false, 
      message: "Server error: " + error.message
    });
  } finally {
    if (client) {
      client.release();
      console.log('✅ Database client released');
    }
  }
};

// GET - All waitlisters (BOTH endpoints for compatibility)
const getAllWaitlisters = async (req, res) => {
  console.log('📋 GET waitlisters request received');
  let client;
  try {
    console.log('🔄 Acquiring database client...');
    client = await pool.connect();
    console.log('✅ Database client acquired');
    
    const result = await client.query(
      "SELECT * FROM waitlisters ORDER BY created_at DESC"
    );
    console.log(`✅ Query executed, found ${result.rows.length} rows`);

    // Parse categories JSON for each row
    const waitlisters = result.rows.map(row => ({
      ...row,
      categories: typeof row.category === 'string' ? JSON.parse(row.category) : row.category
    }));

    console.log(`✅ Retrieved ${waitlisters.length} waitlisters`);

    res.status(200).json({
      success: true,
      count: waitlisters.length,
      data: waitlisters,
    });
  } catch (error) {
    console.error("❌ Database error:", error.message);
    console.error("Error details:", error);
    res.status(500).json({ 
      success: false, 
      message: "Server error: " + error.message 
    });
  } finally {
    if (client) {
      client.release();
      console.log('✅ Database client released');
    }
  }
};

// Register BOTH endpoints
app.post("/api/waitlist", addWaitlister);       // Legacy endpoint
app.post("/api/waitlisters", addWaitlister);    // New endpoint

app.get("/api/waitlist", getAllWaitlisters);    // Legacy endpoint
app.get("/api/waitlisters", getAllWaitlisters); // New endpoint

// GET - Waitlist count (both endpoints)
const getCount = async (req, res) => {
  console.log('🔢 Count request received');
  let client;
  try {
    client = await pool.connect();
    const result = await client.query("SELECT COUNT(*) FROM waitlisters");
    console.log('✅ Count retrieved:', result.rows[0].count);
    res.status(200).json({
      success: true,
      count: parseInt(result.rows[0].count),
    });
  } catch (error) {
    console.error("❌ Database error:", error.message);
    res.status(500).json({ 
      success: false, 
      message: "Server error: " + error.message 
    });
  } finally {
    if (client) client.release();
  }
};

app.get("/api/waitlist/count", getCount);
app.get("/api/waitlisters/count", getCount);

// GET - Category statistics
app.get("/api/waitlisters/categories/stats", async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(`
      SELECT 
        jsonb_array_elements_text(category::jsonb) as category,
        COUNT(*) as count
      FROM waitlisters 
      WHERE category IS NOT NULL
      GROUP BY category
      ORDER BY count DESC
    `);
    
    res.status(200).json({ 
      success: true, 
      data: result.rows
    });
  } catch (error) {
    console.error('❌ Database error:', error.message);
    res.status(500).json({ 
      success: false, 
      message: 'Server error: ' + error.message
    });
  } finally {
    if (client) client.release();
  }
});

// DELETE - Remove by email
app.delete("/api/waitlisters/:email", async (req, res) => {
  let client;
  try {
    client = await pool.connect();
    const result = await client.query(
      "DELETE FROM waitlisters WHERE email = $1 RETURNING *",
      [req.params.email]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Email not found",
      });
    }

    res.status(200).json({
      success: true,
      message: "Removed from waitlist",
      data: result.rows[0],
    });
  } catch (error) {
    console.error("❌ Database error:", error.message);
    res.status(500).json({ 
      success: false, 
      message: "Server error: " + error.message 
    });
  } finally {
    if (client) client.release();
  }
});

/* ----------------------
   ETSY SEARCH
----------------------- */
app.get("/api/etsy/search", async (req, res) => {
  const { q, limit = 12 } = req.query;

  if (!q) {
    return res.status(400).json({
      success: false,
      message: "Search query is required",
    });
  }

  try {
    console.log(`🔍 Searching Etsy for: "${q}"`);
    
    const etsyApiKey = process.env.ETSY_API_KEY;
    
    if (!etsyApiKey) {
      console.error('❌ Etsy API key not configured');
      return res.status(500).json({ 
        success: false, 
        message: 'Etsy API not configured' 
      });
    }

    const apiUrl = `https://openapi.etsy.com/v3/application/listings/active?keywords=${encodeURIComponent(q)}&limit=${limit}`;

    const response = await fetch(apiUrl, {
      headers: {
        "x-api-key": etsyApiKey,
        "Content-Type": "application/json",
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('❌ Etsy API error:', errorText);
      return res.status(response.status).json({ 
        success: false, 
        message: 'Etsy API request failed'
      });
    }

    const data = await response.json();

    const results = data.results?.map((listing) => ({
      id: listing.listing_id,
      title: listing.title,
      price: listing.price
        ? `$${(listing.price.amount / listing.price.divisor).toFixed(2)}`
        : "N/A",
      image: listing.images?.[0]?.url_570xN || "https://via.placeholder.com/570x570?text=No+Image",
      url: listing.url,
      shop: listing.shop_name || "Unknown Shop",
    })) || [];

    console.log(`✅ Found ${results.length} products`);

    res.status(200).json({
      success: true,
      count: results.length,
      results,
    });
  } catch (error) {
    console.error("❌ Etsy API error:", error.message);
    res.status(500).json({
      success: false,
      message: "Server error during Etsy search",
    });
  }
});

/* ----------------------
   START SERVER
----------------------- */
app.listen(PORT, () => {
  console.log(`🚀 Server running on port ${PORT}`);
  console.log(`🌍 Allowed origin: ${allowedOrigin}`);
  console.log(`⚡ Serverless-optimized configuration`);
  console.log(`📝 Both /api/waitlist and /api/waitlisters endpoints available`);
});

/* ----------------------
   GRACEFUL SHUTDOWN
----------------------- */
process.on("SIGINT", async () => {
  console.log("\n⏹️  Shutting down server...");
  await pool.end();
  process.exit(0);
});

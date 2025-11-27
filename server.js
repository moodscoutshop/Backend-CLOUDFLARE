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
   DATABASE CONNECTION - HARCODED FOR TESTING
----------------------- */
console.log('🔧 Using HARDCODED database connection string');

// HARCODED CONNECTION STRING - Replace with your exact string
const DATABASE_URL = 'postgresql://neondb_owner:npg_5bw7QfcSqVPn@ep-mute-poetry-a861dz1v-pooler.eastus2.azure.neon.tech/neondb?sslmode=require&channel_binding=require';

const pool = new Pool({
  connectionString: DATABASE_URL,
  ssl: { 
    rejectUnauthorized: false 
  },
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
});

// Test database connection
const testDatabase = async () => {
  try {
    console.log('🔄 Testing database connection with hardcoded string...');
    const client = await pool.connect();
    const result = await client.query('SELECT NOW() as time, version() as version');
    console.log('✅ Database connected successfully!');
    console.log('📊 Database time:', result.rows[0].time);
    console.log('📊 PostgreSQL version:', result.rows[0].version);
    client.release();
    return true;
  } catch (error) {
    console.error('❌ Database connection failed:');
    console.error('Error message:', error.message);
    console.error('Error code:', error.code);
    console.error('Full error:', error);
    return false;
  }
};

// Test connection on startup
testDatabase();

/* ----------------------
   ROUTES
----------------------- */

// Root endpoint
app.get("/", async (req, res) => {
  const dbConnected = await testDatabase();
  res.json({ 
    status: "OK", 
    message: "MoodScout Backend API is running!",
    database: dbConnected ? "Connected ✅" : "Disconnected ❌",
    connection: "Using HARDCODED connection string",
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

// Health check
app.get("/health", async (req, res) => {
  const dbConnected = await testDatabase();
  res.json({ 
    status: dbConnected ? "OK" : "Error",
    message: dbConnected ? "Server and database are running" : "Database connection failed",
    database: dbConnected ? "Connected" : "Disconnected",
    timestamp: new Date().toISOString()
  });
});

// Database test endpoint
app.get("/db-test", async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW() as time, version() as version');
    res.json({
      success: true,
      message: "Database connected successfully!",
      databaseTime: result.rows[0].time,
      postgresVersion: result.rows[0].version,
      connection: "Hardcoded connection string"
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      message: "Database connection failed",
      error: error.message,
      connection: "Hardcoded connection string"
    });
  }
});

// POST - Add waitlister
app.post("/api/waitlisters", async (req, res) => {
  const { name, email, phone, categories, category, reason } = req.body;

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

  try {
    // Check if email exists
    const checkResult = await pool.query(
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
    const insertResult = await pool.query(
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
  }
});

// GET - All waitlisters
app.get("/api/waitlisters", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM waitlisters ORDER BY created_at DESC"
    );

    const waitlisters = result.rows.map(row => ({
      ...row,
      categories: row.category || []
    }));

    res.status(200).json({
      success: true,
      count: waitlisters.length,
      data: waitlisters,
    });
  } catch (error) {
    console.error("❌ Database error:", error.message);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// GET - Waitlist count
app.get("/api/waitlisters/count", async (req, res) => {
  try {
    const result = await pool.query("SELECT COUNT(*) FROM waitlisters");
    res.status(200).json({
      success: true,
      count: parseInt(result.rows[0].count),
    });
  } catch (error) {
    console.error("❌ Database error:", error.message);
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// GET - Category statistics
app.get("/api/waitlisters/categories/stats", async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        jsonb_array_elements_text(category) as category,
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
    console.error('❌ Database error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// DELETE - Remove by email
app.delete("/api/waitlisters/:email", async (req, res) => {
  try {
    const result = await pool.query(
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
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// Etsy Search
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
        message: 'Etsy API request failed',
        error: errorText
      });
    }

    const data = await response.json();

    const results = data.results?.map((listing) => ({
      id: listing.listing_id,
      title: listing.title,
      price: listing.price
        ? `$${(listing.price.amount / listing.price.divisor).toFixed(2)}`
        : "N/A",
      image:
        listing.images?.[0]?.url_570xN ||
        "https://via.placeholder.com/570x570?text=No+Image",
      url: listing.url,
      shop: listing.shop_name || "Unknown Shop",
    }));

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
  console.log(`🔧 Using HARDCODED database connection`);
});

/* ----------------------
   GRACEFUL SHUTDOWN
----------------------- */
process.on("SIGINT", async () => {
  console.log("\n⏹️  Shutting down server...");
  await pool.end();
  process.exit(0);
});

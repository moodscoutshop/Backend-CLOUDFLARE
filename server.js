require('dotenv').config();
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
const allowedOrigin =
  process.env.FRONTEND_ORIGIN || "https://frontend-xi-nine-73.vercel.app";

app.use(
  cors({
    origin: allowedOrigin,
    credentials: true,
  })
);

app.use(bodyParser.json());

/* ----------------------
   DATABASE CONNECTION (Universal) - EXACTLY LIKE BEFORE
----------------------- */
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.NODE_ENV === 'production' ? { rejectUnauthorized: false } : false,
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
});

// Initialize database - UPDATED FOR YOUR waitlisters TABLE
const initDatabase = async () => {
  try {
    const client = await pool.connect();
    console.log("✅ Connected to database");
    
    // Check if table exists and has correct structure
    const tableCheck = await client.query(`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'waitlisters'
    `);
    
    console.log("✅ Waitlisters table ready with columns:", tableCheck.rows.map(col => col.column_name));
    
    client.release();
  } catch (error) {
    console.error("❌ Database initialization failed:", error.message);
    console.log("Please check your DATABASE_URL environment variable");
  }
};

initDatabase();

/* ----------------------
   ROUTES - UPDATED TO MATCH TABLE NAME waitlisters
----------------------- */

// Health check
app.get("/", (req, res) => {
  res.status(200).json({ 
    status: "OK", 
    message: "MoodScout Backend API is running!",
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

app.get("/health", (req, res) => {
  res.status(200).json({ status: "OK", message: "Server is running" });
});

// Database test
app.get("/db-test", async (req, res) => {
  try {
    const result = await pool.query('SELECT NOW() as time');
    res.json({
      success: true,
      message: "Database connected!",
      databaseTime: result.rows[0].time
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message
    });
  }
});

// POST - Add waitlister (UPDATED for multiple categories and JSONB)
app.post("/api/waitlisters", async (req, res) => {
  const { name, email, phone, categories, category, reason } = req.body;

  // Handle both single category (backward compatibility) and multiple categories
  const finalCategories = categories || (category ? [category] : []);

  // Validation
  if (!name || !email || !phone || !reason) {
    return res.status(400).json({
      success: false,
      message: "Name, email, phone, and reason are required",
    });
  }

  // Validate categories
  if (!finalCategories || !Array.isArray(finalCategories) || finalCategories.length === 0) {
    return res.status(400).json({ 
      success: false, 
      message: 'At least one category must be selected' 
    });
  }

  try {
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
      [name, email, phone, finalCategories, reason] // categories stored as JSONB array
    );

    console.log('✅ New waitlister added:', {
      ...insertResult.rows[0],
      categories: finalCategories
    });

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
    res.status(500).json({ success: false, message: "Server error" });
  }
});

// GET - All waitlisters (UPDATED for JSONB categories)
app.get("/api/waitlisters", async (req, res) => {
  try {
    const result = await pool.query(
      "SELECT * FROM waitlisters ORDER BY created_at DESC"
    );

    // Parse categories JSON for each row
    const waitlisters = result.rows.map(row => ({
      ...row,
      categories: row.category || [] // category is already JSONB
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

// GET - Category statistics (NEW endpoint)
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

// Etsy Search (EXACTLY LIKE BEFORE)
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

    const apiUrl = `https://openapi.etsy.com/v3/application/listings/active?keywords=${encodeURIComponent(
      q
    )}&limit=${limit}`;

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
  console.log(`🚀 Server running at http://localhost:${PORT}`);
});

/* ----------------------
   GRACEFUL SHUTDOWN
----------------------- */
process.on("SIGINT", async () => {
  console.log("\n⏹️  Shutting down server...");
  await pool.end();
  process.exit(0);
});

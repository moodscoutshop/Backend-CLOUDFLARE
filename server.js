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
   DEBUG ENVIRONMENT VARIABLES
----------------------- */
console.log('🔧 Environment Check:');
console.log('PORT:', process.env.PORT);
console.log('DATABASE_URL exists:', !!process.env.DATABASE_URL);
console.log('DATABASE_URL length:', process.env.DATABASE_URL ? process.env.DATABASE_URL.length : 0);
console.log('NODE_ENV:', process.env.NODE_ENV);
console.log('FRONTEND_ORIGIN:', process.env.FRONTEND_ORIGIN);

/* ----------------------
   DATABASE CONNECTION - SIMPLIFIED FOR VERCEL
----------------------- */
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: { 
    rejectUnauthorized: false 
  },
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
});

// Initialize database with better error handling
const initDatabase = async () => {
  try {
    console.log('🔄 Attempting to connect to database...');
    
    const client = await pool.connect();
    console.log("✅ Connected to database successfully!");
    
    // Test the connection with a simple query
    const testResult = await client.query('SELECT NOW() as current_time, version() as pg_version');
    console.log("✅ Database test query successful");
    console.log("📊 Database time:", testResult.rows[0].current_time);
    
    // Check if our table exists
    const tableCheck = await client.query(`
      SELECT column_name, data_type 
      FROM information_schema.columns 
      WHERE table_name = 'waitlisters'
    `);
    
    console.log("✅ Waitlisters table ready with columns:", tableCheck.rows.map(col => col.column_name));
    
    client.release();
  } catch (error) {
    console.error("❌ Database initialization failed:");
    console.error("Error message:", error.message);
    console.error("Error code:", error.code);
    console.error("Full error:", error);
    
    // Check if it's a connection string issue
    if (error.message.includes("connection string") || error.code === '28P01') {
      console.log("🔍 Issue: Database connection string problem");
      console.log("💡 Solution: Check DATABASE_URL in Vercel environment variables");
    }
  }
};

// Call initialization
initDatabase();

/* ----------------------
   ROUTES - CONTINUE WITH YOUR EXISTING CODE...
----------------------- */

// Health check with database status
app.get("/", async (req, res) => {
  try {
    // Test database connection
    await pool.query('SELECT 1');
    res.status(200).json({ 
      status: "OK", 
      message: "MoodScout Backend API is running!",
      database: "Connected",
      endpoints: [
        'POST /api/waitlisters - Join waitlist',
        'GET /api/waitlisters - Get all waitlisters', 
        'GET /api/waitlisters/count - Get count',
        'GET /api/waitlisters/categories/stats - Category statistics',
        'GET /api/etsy/search - Etsy search',
        'GET /health - Health check'
      ]
    });
  } catch (error) {
    res.status(200).json({ 
      status: "OK", 
      message: "MoodScout Backend API is running!",
      database: "Disconnected - " + error.message,
      endpoints: [
        'POST /api/waitlisters - Join waitlist',
        'GET /api/waitlisters - Get all waitlisters', 
        'GET /api/waitlisters/count - Get count',
        'GET /api/waitlisters/categories/stats - Category statistics',
        'GET /api/etsy/search - Etsy search',
        'GET /health - Health check'
      ]
    });
  }
});

// Continue with all your existing routes...
// [PASTE ALL YOUR EXISTING ROUTES HERE - POST, GET, DELETE, etc.]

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

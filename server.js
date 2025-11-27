const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { Pool } = require('pg');
const fetch = require('node-fetch');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors({
  origin: ['http://localhost:3000', 'https://frontend-xi-nine-73.vercel.app']
}));
app.use(bodyParser.json());

// FIXED: Use ONLY connection string (remove individual DB credentials)
const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: {
    rejectUnauthorized: false
  },
  connectionTimeoutMillis: 10000,
  idleTimeoutMillis: 30000,
  max: 10
});

// FIXED: Better connection handling
pool.on('connect', () => {
  console.log('✅ Connected to PostgreSQL database');
});

pool.on('error', (err) => {
  console.error('❌ Database connection error:', err);
});

// Test database connection
const testConnection = async () => {
  try {
    const client = await pool.connect();
    console.log('✅ Database connection test successful');
    client.release();
  } catch (error) {
    console.error('❌ Database connection failed:', error.message);
  }
};
testConnection();

// ADD THIS - Root endpoint to prevent 404s
app.get('/', (req, res) => {
  res.json({ 
    message: 'MoodScout Backend API is running!',
    status: 'OK',
    database: 'Connected to waitlisters table',
    endpoints: [
      'POST /api/waitlist - Join waitlist',
      'GET /api/waitlist - Get all waitlisters', 
      'GET /api/waitlist/count - Get count',
      'GET /api/waitlist/categories/stats - Category statistics',
      'GET /api/etsy/search - Etsy search',
      'GET /health - Health check'
    ]
  });
});

// ALL YOUR EXISTING ROUTES - WITH TABLE NAMES UPDATED TO waitlisters

// POST - Add waitlister (UPDATED for multiple categories)
app.post('/api/waitlist', async (req, res) => {
  const { name, email, phone, categories, category, reason } = req.body;

  // Handle both single category (backward compatibility) and multiple categories
  const finalCategories = categories || (category ? [category] : []);

  // Validation
  if (!name || !email || !phone || !reason) {
    return res.status(400).json({ 
      success: false, 
      message: 'Name, email, phone, and reason are required' 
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
    // Check if email already exists
    const checkQuery = 'SELECT * FROM waitlisters WHERE email = $1';
    const checkResult = await pool.query(checkQuery, [email]);

    if (checkResult.rows.length > 0) {
      return res.status(409).json({ 
        success: false, 
        message: 'This email is already on the waitlist' 
      });
    }

    // Insert new waitlister with categories array
    const insertQuery = `
      INSERT INTO waitlisters (name, email, phone, category, reason)
      VALUES ($1, $2, $3, $4, $5)
      RETURNING *
    `;
    
    const result = await pool.query(insertQuery, [
      name, 
      email, 
      phone, 
      finalCategories, // Store as JSONB array directly
      reason
    ]);

    console.log('✅ New waitlister added:', {
      ...result.rows[0],
      categories: finalCategories
    });

    res.status(201).json({ 
      success: true, 
      message: 'Successfully joined the waitlist!',
      data: {
        ...result.rows[0],
        categories: finalCategories
      }
    });

  } catch (error) {
    console.error('❌ Database error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error. Please try again.' 
    });
  }
});

// GET - Retrieve all waitlisters (for admin) - UPDATED
app.get('/api/waitlist', async (req, res) => {
  try {
    const result = await pool.query(
      'SELECT * FROM waitlisters ORDER BY created_at DESC'
    );
    
    // Parse categories JSON for each row
    const waitlisters = result.rows.map(row => ({
      ...row,
      categories: row.category || [] // category is already JSONB
    }));
    
    res.status(200).json({ 
      success: true, 
      count: waitlisters.length,
      data: waitlisters 
    });
  } catch (error) {
    console.error('❌ Database error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// GET - Get waitlist count
app.get('/api/waitlist/count', async (req, res) => {
  try {
    const result = await pool.query('SELECT COUNT(*) FROM waitlisters');
    
    res.status(200).json({ 
      success: true, 
      count: parseInt(result.rows[0].count)
    });
  } catch (error) {
    console.error('❌ Database error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// GET - Get category statistics (NEW endpoint)
app.get('/api/waitlist/categories/stats', async (req, res) => {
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

// DELETE - Remove from waitlist
app.delete('/api/waitlist/:email', async (req, res) => {
  const { email } = req.params;

  try {
    const result = await pool.query(
      'DELETE FROM waitlisters WHERE email = $1 RETURNING *',
      [email]
    );

    if (result.rows.length === 0) {
      return res.status(404).json({ 
        success: false, 
        message: 'Email not found' 
      });
    }

    res.status(200).json({ 
      success: true, 
      message: 'Removed from waitlist',
      data: result.rows[0]
    });
  } catch (error) {
    console.error('❌ Database error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// Etsy Search Endpoint
app.get('/api/etsy/search', async (req, res) => {
  const { q, limit = 12 } = req.query;

  if (!q) {
    return res.status(400).json({ 
      success: false, 
      message: 'Search query is required' 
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

    // Etsy API v3 endpoint
    const apiUrl = `https://openapi.etsy.com/v3/application/listings/active?keywords=${encodeURIComponent(q)}&limit=${limit}`;
    
    const response = await fetch(apiUrl, {
      method: 'GET',
      headers: {
        'x-api-key': etsyApiKey,
        'Content-Type': 'application/json',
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
    
    // Format the results
    const results = data.results.map(listing => ({
      id: listing.listing_id,
      title: listing.title,
      price: listing.price ? `$${(listing.price.amount / listing.price.divisor).toFixed(2)}` : 'N/A',
      image: listing.images && listing.images.length > 0 
        ? listing.images[0].url_570xN 
        : 'https://via.placeholder.com/570x570?text=No+Image',
      url: listing.url,
      shop: listing.shop_name || 'Unknown Shop',
    }));

    console.log(`✅ Found ${results.length} products`);

    res.status(200).json({ 
      success: true, 
      count: results.length,
      results: results
    });

  } catch (error) {
    console.error('❌ Etsy search error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during Etsy search',
      error: error.message
    });
  }
});

// Health check
app.get('/health', async (req, res) => {
  try {
    // Test database connection and table access
    await pool.query('SELECT 1 FROM waitlisters LIMIT 1');
    
    res.status(200).json({ 
      status: 'OK', 
      message: 'Server and database are running',
      database: 'Connected',
      table: 'waitlisters',
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    res.status(500).json({ 
      status: 'Error', 
      message: 'Database connection failed',
      error: error.message 
    });
  }
});

// Start server
app.listen(PORT, () => {
  console.log(`🚀 Server running on http://localhost:${PORT}`);
});

// Graceful shutdown
process.on('SIGINT', async () => {
  console.log('\n⏹️  Shutting down server...');
  await pool.end();
  process.exit(0);
});

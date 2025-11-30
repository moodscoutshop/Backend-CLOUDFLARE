const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { Pool } = require('pg');
const fetch = require('node-fetch');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(bodyParser.json());

// PostgreSQL Connection Pool - OPTIMIZED FOR SERVERLESS
const pool = new Pool({
  connectionString: process.env.DB_CONNECTION_STRING,
  ssl: {
    rejectUnauthorized: false
  },
  max: 1, // Serverless functions should use minimal connections
  idleTimeoutMillis: 0,
  connectionTimeoutMillis: 10000,
});

// Test database connection on first request (lazy connection)
let isConnected = false;
const testConnection = async () => {
  if (isConnected) return;
  try {
    const client = await pool.connect();
    console.log('✅ Connected to PostgreSQL database: neondb');
    isConnected = true;
    client.release();
  } catch (err) {
    console.error('❌ Error connecting to PostgreSQL:', err.message);
  }
};

// API Routes

// POST - Add waitlister
app.post('/api/waitlist', async (req, res) => {
  await testConnection();
  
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
    // Log database connection info
    console.log('📊 Database info:', {
      database: process.env.DB_CONNECTION_STRING?.split('/').pop()?.split('?')[0],
      email: email
    });

    // Check if email already exists
    const checkQuery = 'SELECT * FROM waitlisters WHERE email = $1';
    const checkResult = await pool.query(checkQuery, [email]);

    console.log('🔍 Email check result:', checkResult.rowCount, 'rows found');

    if (checkResult.rows.length > 0) {
      return res.status(409).json({ 
        success: false, 
        message: 'This email is already on the waitlist' 
      });
    }

    // Insert new waitlister with categories array
    const insertQuery = `
      INSERT INTO waitlisters (name, email, phone, categories, category, reason)
      VALUES ($1, $2, $3, $4, $5, $6)
      RETURNING *
    `;
    
    console.log('💾 Attempting to insert:', { name, email, categories: finalCategories });
    
    const result = await pool.query(insertQuery, [
      name, 
      email, 
      phone, 
      JSON.stringify(finalCategories),
      finalCategories.join(', '),
      reason
    ]);

    console.log('✅ Insert successful! Row inserted:', result.rows[0]);
    
    // Verify the insert by querying back
    const verifyQuery = 'SELECT COUNT(*) as total FROM waitlisters';
    const verifyResult = await pool.query(verifyQuery);
    console.log('📈 Total rows in waitlisters table:', verifyResult.rows[0].total);

    res.status(201).json({ 
      success: true, 
      message: 'Successfully joined the waitlist!',
      data: {
        ...result.rows[0],
        categories: finalCategories
      }
    });

  } catch (error) {
    console.error('❌ Database error:', error.message);
    console.error('Full error:', error);
    res.status(500).json({ 
      success: false, 
      message: 'Server error. Please try again.' 
    });
  }
});

// GET - Retrieve all waitlisters (for admin)
app.get('/api/waitlist', async (req, res) => {
  await testConnection();
  
  try {
    const result = await pool.query(
      'SELECT * FROM waitlisters ORDER BY created_at DESC'
    );
    
    const waitlisters = result.rows.map(row => ({
      ...row,
      categories: row.categories ? JSON.parse(row.categories) : (row.category ? [row.category] : [])
    }));
    
    res.status(200).json({ 
      success: true, 
      count: waitlisters.length,
      data: waitlisters 
    });
  } catch (error) {
    console.error('❌ Database error:', error.message);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// GET - Get waitlist count
app.get('/api/waitlist/count', async (req, res) => {
  await testConnection();
  
  try {
    const result = await pool.query('SELECT COUNT(*) FROM waitlisters');
    
    res.status(200).json({ 
      success: true, 
      count: parseInt(result.rows[0].count)
    });
  } catch (error) {
    console.error('❌ Database error:', error.message);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// GET - Get category statistics
app.get('/api/waitlist/categories/stats', async (req, res) => {
  await testConnection();
  
  try {
    const result = await pool.query(`
      SELECT 
        jsonb_array_elements_text(categories) as category,
        COUNT(*) as count
      FROM waitlisters 
      WHERE categories IS NOT NULL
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
      message: 'Server error' 
    });
  }
});

// DELETE - Remove from waitlist
app.delete('/api/waitlist/:email', async (req, res) => {
  await testConnection();
  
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
    console.error('❌ Database error:', error.message);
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
    console.error('❌ Etsy search error:', error.message);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during Etsy search',
      error: error.message
    });
  }
});

// Health check
app.get('/health', (req, res) => {
  res.status(200).json({ 
    status: 'OK', 
    message: 'Server is running',
    timestamp: new Date().toISOString()
  });
});

// Root route
app.get('/', (req, res) => {
  res.status(200).json({ 
    message: 'MoodScout API',
    version: '1.0.0',
    endpoints: {
      health: '/health',
      waitlist: '/api/waitlist'
    }
  });
});

// Debug endpoint - Show connection info
app.get('/api/debug/connection', async (req, res) => {
  try {
    const result = await pool.query(`
      SELECT 
        current_database() as database_name,
        current_user as user_name,
        inet_server_addr() as server_ip,
        version() as postgres_version,
        (SELECT COUNT(*) FROM waitlisters) as waitlisters_count
    `);
    
    const connectionString = process.env.DB_CONNECTION_STRING;
    const maskedConnection = connectionString 
      ? connectionString.replace(/:[^:@]+@/, ':****@') 
      : 'Not set';
    
    res.status(200).json({
      success: true,
      connection_string: maskedConnection,
      database_info: result.rows[0]
    });
  } catch (error) {
    res.status(500).json({
      success: false,
      error: error.message,
      connection_string: process.env.DB_CONNECTION_STRING 
        ? process.env.DB_CONNECTION_STRING.replace(/:[^:@]+@/, ':****@')
        : 'Not set'
    });
  }
});
// Export for Vercel serverless
module.exports = app;

// Only listen if not in serverless environment
if (process.env.NODE_ENV !== 'production') {
  app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
  });
}

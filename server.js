const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { Client } = require('pg');
const fetch = require('node-fetch');
require('dotenv').config();

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(bodyParser.json());

// Create a new database client for each request (better for serverless)
const getClient = async () => {
  const client = new Client({
    connectionString: process.env.DB_CONNECTION_STRING,
    ssl: {
      rejectUnauthorized: false
    },
  });
  await client.connect();
  return client;
};

// Test database connection
let connectionTested = false;
const testConnection = async () => {
  if (connectionTested) return;
  try {
    const client = await getClient();
    console.log('✅ Connected to PostgreSQL database: neondb');
    connectionTested = true;
    await client.end();
  } catch (err) {
    console.error('❌ Error connecting to PostgreSQL:', err.message);
  }
};

// API Routes

// POST - Add waitlister (FIXED FOR SERVERLESS)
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

  let client;
  
  try {
    // Create new client connection
    client = await getClient();
    
    console.log('📊 Processing waitlist submission for:', email);

    // Check if email already exists
    const checkQuery = 'SELECT * FROM waitlisters WHERE email = $1';
    const checkResult = await client.query(checkQuery, [email]);

    console.log('🔍 Duplicate check - found:', checkResult.rowCount, 'existing records');

    if (checkResult.rows.length > 0) {
      await client.end();
      return res.status(409).json({ 
        success: false, 
        message: 'This email is already on the waitlist' 
      });
    }

    // Insert new waitlister - store categories as JSON in the category column
    const insertQuery = `
      INSERT INTO waitlisters (name, email, phone, category, reason, created_at)
      VALUES ($1, $2, $3, $4, $5, NOW())
      RETURNING *
    `;
    
    console.log('💾 Inserting new waitlister:', { name, email, categories: finalCategories });
    
    const result = await client.query(insertQuery, [
      name, 
      email, 
      phone, 
      JSON.stringify(finalCategories), // Store as JSON array in category column
      reason
    ]);

    console.log('✅ Successfully inserted! ID:', result.rows[0].id);
    
    // Verify the insert immediately
    const verifyQuery = 'SELECT COUNT(*) as total FROM waitlisters';
    const verifyResult = await client.query(verifyQuery);
    console.log('📈 Total waitlisters in database:', verifyResult.rows[0].total);
    
    // Close connection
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
    if (client) {
      try {
        await client.end();
      } catch (endError) {
        console.error('Error closing client:', endError.message);
      }
    }
    console.error('❌ Database error:', error.message);
    console.error('Full error stack:', error.stack);
    res.status(500).json({ 
      success: false, 
      message: 'Server error. Please try again.',
      error: error.message
    });
  }
});

// GET - Retrieve all waitlisters (for admin)
app.get('/api/waitlist', async (req, res) => {
  await testConnection();
  
  let client;
  
  try {
    client = await getClient();
    
    const result = await client.query(
      'SELECT * FROM waitlisters ORDER BY created_at DESC'
    );
    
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
  
  let client;
  
  try {
    client = await getClient();
    
    const result = await client.query(`
      SELECT 
        jsonb_array_elements_text(category) as category,
        COUNT(*) as count
      FROM waitlisters 
      WHERE category IS NOT NULL
      GROUP BY category
      ORDER BY count DESC
    `);
    
    await client.end();
    
    res.status(200).json({ 
      success: true, 
      data: result.rows
    });
  } catch (error) {
    if (client) await client.end();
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
  let client;

  try {
    client = await getClient();
    
    const result = await client.query(
      'DELETE FROM waitlisters WHERE email = $1 RETURNING *',
      [email]
    );

    await client.end();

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
    if (client) await client.end();
    console.error('❌ Database error:', error.message);
    res.status(500).json({ 
      success: false, 
      message: 'Server error' 
    });
  }
});

// Unified Search Endpoint - Detects type and routes to appropriate handler
app.post('/api/unified-search', async (req, res) => {
  const { query } = req.body;
  console.log('🔄 Backend Unified Search initiated for:', query);

  if (!query || !query.trim()) {
    return res.status(400).json({ 
      success: false, 
      message: 'Search query cannot be empty' 
    });
  }

  try {
    // Regex to check for Pinterest board URL
    const pinterestUrlRegex = /^https:\/\/(www\.)?pinterest\.com\/[a-zA-Z0-9_]+\/[a-zA-Z0-9_-]+\/?$/;

    if (pinterestUrlRegex.test(query)) {
      console.log("✅ Detected as Pinterest URL, forwarding to Pinterest API endpoint...");
      
      // Forward to Pinterest endpoint which will call Python API
      try {
        const pinterestResponse = await fetch(`http://localhost:${PORT}/api/pinterest/search`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ url: query })
        });
        
        const pinterestData = await pinterestResponse.json();
        
        return res.status(200).json({
          success: pinterestData.success,
          message: pinterestData.message || 'Pinterest URL processed',
          searchType: 'pinterest',
          results: pinterestData.results || [],
          data: pinterestData.data || null
        });
      } catch (error) {
        console.error('❌ Error calling Pinterest endpoint:', error.message);
        return res.status(500).json({
          success: false,
          message: 'Error processing Pinterest URL',
          error: error.message
        });
      }
    } else {
      console.log("✅ Detected as Keyword, calling dummy Etsy logic.");
      // Etsy dummy response
      res.status(200).json({ 
        success: true, 
        message: 'Etsy keyword received and processed (dummy)',
        searchType: 'etsy',
        results: []
      });
    }
  } catch (error) {
    console.error('❌ Unified Search error:', error.message);
    res.status(500).json({ 
      success: false, 
      message: 'Server error during unified search',
      error: error.message
    });
  }
});

// Pinterest Search Endpoint - Calls Python API
app.post('/api/pinterest/search', async (req, res) => {
  const { url } = req.body;
  console.log('🔗 Pinterest URL received:', url);
  
  if (!url) {
    return res.status(400).json({ 
      success: false, 
      message: 'Pinterest URL is required' 
    });
  }

  try {
    // Call Python API
    const PYTHON_API_URL = process.env.PYTHON_API_URL || 'http://localhost:5001';
    
    console.log(`📡 Calling Python API at ${PYTHON_API_URL}...`);
    
    const response = await fetch(`${PYTHON_API_URL}/api/pinterest/analyze`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({ url: url }),
      timeout: 300000, // 5 minutes timeout for processing
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('❌ Python API error:', errorText);
      return res.status(response.status).json({
        success: false,
        message: 'Python API request failed',
        error: errorText
      });
    }

    const data = await response.json();
    
    console.log('✅ Python API response received');
    console.log(`   Board: ${data.board_name}`);
    console.log(`   Images: ${data.total_images}`);
    console.log(`   Products: ${data.total_products_found}`);
    
    // Return formatted response
    res.status(200).json({
      success: data.success,
      message: data.message || 'Pinterest board analyzed successfully',
      board_name: data.board_name,
      total_images: data.total_images,
      total_products_found: data.total_products_found,
      processing_time: data.processing_time,
      results: data.results || [],
      data: data
    });

  } catch (error) {
    console.error('❌ Error calling Python API:', error.message);
    
    // Check if Python API is running
    if (error.code === 'ECONNREFUSED') {
      return res.status(503).json({
        success: false,
        message: 'Python API is not running. Please start it with: python pinterest_api.py',
        error: 'Connection refused'
      });
    }
    
    res.status(500).json({
      success: false,
      message: 'Error processing Pinterest URL',
      error: error.message
    });
  }
});

// Dummy Etsy Keyword Search Endpoint (kept for backward compatibility)
app.post('/api/etsy/keyword-search-dummy', async (req, res) => {
  const { keyword } = req.body;
  console.log('🛍️ Backend Etsy keyword searched (dummy):', keyword);
  res.status(200).json({ success: true, message: 'Etsy keyword received and processed (dummy)', results: [] });
});

// Etsy Search Endpoint (UNTOUCHED - for future when API is working)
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

// Admin endpoint - View all waitlisters with database info
app.get('/api/admin/waitlisters', async (req, res) => {
  await testConnection();
  
  let client;
  
  try {
    client = await getClient();
    
    // Get total count
    const countResult = await client.query('SELECT COUNT(*) as total FROM waitlisters');
    
    // Get all data with database info
    const dataResult = await client.query(`
      SELECT 
        id, name, email, phone, category, reason, 
        created_at,
        current_database() as database_name
      FROM waitlisters 
      ORDER BY created_at DESC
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
    console.error('❌ Database error:', error.message);
    res.status(500).json({ 
      success: false, 
      message: 'Server error',
      error: error.message
    });
  }
});

// Debug endpoint - Show connection info
app.get('/api/debug/connection', async (req, res) => {
  let client;
  
  try {
    client = await getClient();
    
    const result = await client.query(`
      SELECT 
        current_database() as database_name,
        current_user as user_name,
        inet_server_addr() as server_ip,
        version() as postgres_version,
        (SELECT COUNT(*) FROM waitlisters) as waitlisters_count
    `);
    
    await client.end();
    
    const connectionString = process.env.DB_CONNECTION_STRING;
    const maskedConnection = connectionString 
      ? connectionString.replace(/:[^:@]+@/, ':****@') 
      : 'Not set';
    
    res.status(200).json({
      success: true,
      connection_string: maskedConnection,
      database_info: result.rows[0],
      timestamp: new Date().toISOString()
    });
  } catch (error) {
    if (client) await client.end();
    res.status(500).json({
      success: false,
      error: error.message,
      connection_string: process.env.DB_CONNECTION_STRING 
        ? process.env.DB_CONNECTION_STRING.replace(/:[^:@]+@/, ':****@')
        : 'Not set'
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
      waitlist: '/api/waitlist',
      waitlistCount: '/api/waitlist/count',
      adminView: '/api/admin/waitlisters',
      debug: '/api/debug/connection'
    }
  });
});

// Export for Vercel serverless
module.exports = app;

// Only listen if not in serverless environment
if (process.env.NODE_ENV !== 'production') {
  app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
  });
}

const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { Client } = require('pg');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

// Import custom services - Node.js only (no Python dependency)
const { analyzeImageWithGemini, analyzeImageBufferWithGemini } = require('./services/gemini-service');
const { createGridFromDirectory, createImageGridFromBuffers, isVercel } = require('./services/image-grid-service');
const { scoreAndRankProducts } = require('./services/scoring-service');
const { scrapePinterestBoard, isPinterestUrl } = require('./services/pinterest-scraper');
const { searchZart, searchZartCombined, searchZartBatched, enrichProductsWithDescriptions, NO_IMAGE_PLACEHOLDER } = require('./services/zart-scraper');
const { closeBrowser } = require('./services/puppeteer-service');

const app = express();
const PORT = process.env.PORT || 5000;

// Middleware
app.use(cors());
app.use(bodyParser.json({ limit: '50mb' }));
app.use(bodyParser.urlencoded({ limit: '50mb', extended: true }));

// Serve static files from pinterest_downloads directory
app.use('/pinterest_downloads', express.static('pinterest_downloads'));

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

// ============================================================================
// SSE STREAMING SEARCH ENDPOINT
// ============================================================================

app.get('/api/search/stream', async (req, res) => {
  const { query } = req.query;
  
  console.log('\n' + '='.repeat(60));
  console.log('🔄 SSE Stream Search initiated');
  console.log('='.repeat(60));
  console.log(`Query: ${query}`);
  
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
  
  try {
    // Detect search type
    const isPinterest = isPinterestUrl(query);
    
    if (isPinterest) {
      // ============================================
      // PINTEREST URL FLOW (In-Memory for Vercel)
      // ============================================
      console.log('📌 Detected Pinterest URL');
      console.log(`   Mode: ${isVercel() ? 'In-Memory (Vercel)' : 'Local (File System)'}`);
      sendSSE(res, 'status', { step: 'pinterest', message: 'Fetching Pinterest images...' });
      
      // Step 1: Scrape Pinterest (returns buffers for in-memory processing)
      const scrapeResult = await scrapePinterestBoard(query, 16);
      
      if (!scrapeResult.success || scrapeResult.images.length === 0) {
        sendSSE(res, 'error', { message: 'Failed to scrape Pinterest board. The board may be private or empty.' });
        res.end();
        return;
      }
      
      // Send Pinterest images immediately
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
      
      let imageForAnalysis;
      let useBuffer = isVercel() || scrapeResult.images[0]?.buffer;
      
      // Skip grid creation if only 1 image - use it directly
      if (scrapeResult.images.length === 1) {
        console.log('\n📷 Single image detected, using directly for analysis...');
        if (useBuffer && scrapeResult.images[0].buffer) {
          imageForAnalysis = scrapeResult.images[0].buffer;
        } else {
          imageForAnalysis = scrapeResult.images[0].path;
        }
      } else {
        // Create grid for multiple images
        console.log('\n📐 Creating image grid...');
        
        try {
          if (useBuffer) {
            // In-memory grid creation for Vercel
            const imageBuffers = scrapeResult.images.map(img => img.buffer).filter(b => b);
            const gridResult = await createImageGridFromBuffers(imageBuffers);
            console.log(`   ✅ Grid created in memory: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            imageForAnalysis = gridResult.gridBuffer;
          } else {
            // File-based grid creation for local
            const gridOutputPath = path.join(scrapeResult.board_dir, 'combined_grid.jpg');
            const gridResult = await createGridFromDirectory(scrapeResult.board_dir, gridOutputPath, 16);
            console.log(`   ✅ Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            imageForAnalysis = gridResult.gridPath;
          }
        } catch (gridError) {
          console.error('   ⚠️ Grid creation failed:', gridError.message);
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
      let analysis;
      if (Buffer.isBuffer(imageForAnalysis)) {
        // Use buffer-based analysis for Vercel
        analysis = await analyzeImageBufferWithGemini(imageForAnalysis);
      } else {
        // Use file-based analysis for local
        analysis = await analyzeImageWithGemini(imageForAnalysis);
      }
      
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
      
      // Step 3: Search ZART with combined keywords
      // Product count based on CONTENTS only (not colors)
      const searchKeywords = [...(analysis.contents || [])];
      const contentsCount = searchKeywords.length;
      
      if (contentsCount === 0) {
        console.log('\n⚠️ No content keywords extracted from analysis');
        sendSSE(res, 'products', {
          products: [],
          total_products: 0,
          message: 'No product keywords could be extracted from the images.'
        });
      } else {
        sendSSE(res, 'status', { 
          step: 'products', 
          message: `Finding ${contentsCount} matching products on ZART...` 
        });
        
        // Combine contents for search query (colors used for scoring, not searching)
        const combinedQuery = searchKeywords.join(' ');
        const productCount = Math.max(contentsCount, 4); // Minimum 4 products
        
        console.log(`\n🛍️ Searching ZART with: "${combinedQuery}"`);
        console.log(`   Target products: ${productCount}`);
        
        let products = await searchZart(combinedQuery, productCount);
        
        // Check if results are meaningful (not just generic items like Gift Cards)
        const isGenericResult = (p) => {
          const genericTerms = ['gift card', 'gift cards', 'voucher', 'e-gift'];
          const name = (p.name || '').toLowerCase();
          return genericTerms.some(term => name.includes(term));
        };
        
        const meaningfulProducts = products.filter(p => !isGenericResult(p));
        const needsFallback = products.length === 0 || 
                              meaningfulProducts.length === 0 || 
                              products.length < Math.min(productCount, 3);
        
        // Fallback to batched search if no meaningful results or too few results
        if (needsFallback) {
          console.log(`\n⚠️ Combined search returned ${products.length} results (${meaningfulProducts.length} meaningful), trying batched search...`);
          sendSSE(res, 'status', { 
            step: 'products', 
            message: 'Trying alternative search strategy...' 
          });
          const batchedProducts = await searchZartBatched(searchKeywords);
          
          // Merge batched results with any meaningful products from combined search
          if (batchedProducts.length > 0) {
            // Dedupe by URL
            const existingUrls = new Set(meaningfulProducts.map(p => p.url));
            const newProducts = batchedProducts.filter(p => !existingUrls.has(p.url) && !isGenericResult(p));
            products = [...meaningfulProducts, ...newProducts];
          } else if (meaningfulProducts.length > 0) {
            products = meaningfulProducts;
          }
          // If still no results, keep original products as last resort
        }
        
        // Handle no results
        if (products.length === 0) {
          console.log('\n❌ No products found after all search strategies');
          sendSSE(res, 'products', {
            products: [],
            total_products: 0,
            message: 'No matching products found on ZART.'
          });
        } else {
          // Enrich products with descriptions from product pages
          sendSSE(res, 'status', { 
            step: 'products', 
            message: `Fetching details for ${products.length} products...` 
          });
          
          const enrichedProducts = await enrichProductsWithDescriptions(products);
          
          // Add search_query to each product and ensure valid image
          const productsWithQuery = enrichedProducts.map(p => ({
            ...p,
            search_query: p.search_query || combinedQuery,
            image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
          }));
          
          // Score products
          console.log('\n📊 Scoring products...');
          const scoredProducts = scoreAndRankProducts(productsWithQuery, analysis);
          
          // Debug: Log scoring
          scoredProducts.forEach((p, i) => {
            console.log(`   ${i + 1}. ${p.name?.substring(0, 40)}... Score: ${p.matchScore}`);
            console.log(`      Breakdown: C:${p.scoreBreakdown?.content} L:${p.scoreBreakdown?.color} Cat:${p.scoreBreakdown?.category} T:${p.scoreBreakdown?.theme}`);
          });
          
          // Send products
          sendSSE(res, 'products', {
            products: scoredProducts.map(p => ({
              name: p.name,
              url: p.url,
              image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
              price: p.price,
              description: p.description || '',
              search_query: p.search_query,
              match_score: p.matchScore,
              score_breakdown: p.scoreBreakdown
            })),
            total_products: scoredProducts.length
          });
        }
      }
      
      // Send completion
      const processingTime = ((Date.now() - startTime) / 1000).toFixed(2);
      sendSSE(res, 'complete', {
        success: true,
        searchType: 'pinterest',
        processing_time: parseFloat(processingTime)
      });
      
    } else {
      // ============================================
      // KEYWORD SEARCH FLOW (Direct ZART search)
      // ============================================
      console.log('🔤 Detected keyword search');
      sendSSE(res, 'status', { step: 'products', message: `Searching ZART for "${query}"...` });
      
      // Search ZART directly with keyword
      console.log(`\n🛍️ Direct ZART search: "${query}"`);
      let products = await searchZart(query, 6);
      
      // Handle no results
      if (products.length === 0) {
        console.log('\n❌ No products found for keyword search');
        sendSSE(res, 'products', {
          products: [],
          total_products: 0,
          message: 'No results found'
        });
      } else {
        // Enrich products with descriptions
        const enrichedProducts = await enrichProductsWithDescriptions(products);
        
        // For keyword search, we don't have analysis so create minimal scoring
        const productsWithScore = enrichedProducts.map((p, index) => ({
          ...p,
          search_query: query,
          image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
          match_score: 100 - (index * 5), // Simple ranking by search result order
          score_breakdown: {
            content: 100 - (index * 5),
            color: 0,
            category: 0,
            theme: 0
          }
        }));
        
        // Send products
        sendSSE(res, 'products', {
          products: productsWithScore,
          total_products: productsWithScore.length
        });
      }
      
      // Send completion
      const processingTime = ((Date.now() - startTime) / 1000).toFixed(2);
      sendSSE(res, 'complete', {
        success: true,
        searchType: 'keyword',
        processing_time: parseFloat(processingTime)
      });
    }
    
  } catch (error) {
    console.error('\n❌ Stream error:', error.message);
    sendSSE(res, 'error', { message: error.message });
  }
  
  res.end();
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
  console.log('🔄 Legacy unified-search called, redirecting to SSE endpoint');
  
  // For legacy support, make a non-streaming response
  if (!query || !query.trim()) {
    return res.status(400).json({ success: false, message: 'Search query cannot be empty' });
  }
  
  try {
    const isPinterest = isPinterestUrl(query);
    
    if (isPinterest) {
      // Pinterest flow
      const scrapeResult = await scrapePinterestBoard(query, 16);
      
      if (!scrapeResult.success) {
        return res.status(500).json({ success: false, message: 'Failed to scrape Pinterest' });
      }
      
      // Create grid and analyze
      const gridOutputPath = path.join(scrapeResult.board_dir, 'combined_grid.jpg');
      const gridResult = await createGridFromDirectory(scrapeResult.board_dir, gridOutputPath, 16);
      const analysis = await analyzeImageWithGemini(gridResult.gridPath);
      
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
      
    } else {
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

// Health check
app.get('/health', (req, res) => {
  res.status(200).json({ 
    status: 'OK', 
    message: 'Server is running (Node.js only - no Python dependency)',
    timestamp: new Date().toISOString()
  });
});

// Root route
app.get('/', (req, res) => {
  res.status(200).json({ 
    message: 'MoodScout API',
    version: '3.0.0',
    note: 'Now using Node.js Puppeteer for all scraping (no Python)',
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

// Only listen if not in serverless environment
if (process.env.NODE_ENV !== 'production') {
  app.listen(PORT, () => {
    console.log(`🚀 Server running on http://localhost:${PORT}`);
    console.log('📌 Node.js only - no Python dependency required');
  });
}

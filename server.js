const express = require('express');
const cors = require('cors');
const bodyParser = require('body-parser');
const { Client } = require('pg');
const path = require('path');
const fs = require('fs');
require('dotenv').config();

// Import custom services - Node.js only (no Python dependency)
const { analyzeImageWithGemini, analyzeImageBufferWithGemini, explainProductRelevance } = require('./services/gemini-service');
// Import custom services - Node.js only (no Python dependency)
const { analyzeImageWithGemini, analyzeImageBufferWithGemini } = require('./services/gemini-service');
const { createGridFromDirectory, createImageGridFromBuffers, isVercel } = require('./services/image-grid-service');
const { scoreAndRankProducts, calculateProductScore } = require('./services/scoring-service');
const { scrapePinterestBoard, isPinterestUrl } = require('./services/pinterest-scraper');

// ============================================================================
// ZART SCRAPER 
// ============================================================================
// const { 
//   searchZart, 
//   searchZartCombinedParallel, 
//   searchZartBatchedParallel, 
//   enrichProductsWithStream,
//   enrichSingleProduct,
//   NO_IMAGE_PLACEHOLDER,
//   DEFAULT_CONCURRENCY 
// } = require('./services/zart-scraper');

// ============================================================================
// eBay API Service (New)
// ============================================================================
const {
  searchEbay,
  searchEbayWithKeywords,
  getItemDetails,
  enrichProductsWithDetails,
  generateEbayWidgetEmbed,
  getEbayCategories,
} = require('./services/ebay-service');

// Placeholder image for products without images
const NO_IMAGE_PLACEHOLDER = 'https://www.freeiconspng.com/uploads/no-image-icon-6.png';

const { getBrowser, closeBrowser } = require('./services/puppeteer-service');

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

/**
 * Send SSE event to client
 */
function sendSSE(res, event, data) {
  res.write(`event: ${event}\n`);
  res.write(`data: ${JSON.stringify(data)}\n\n`);
}

/**
 * Send progress update to client
 * @param {Response} res - Express response
 * @param {string} phase - Current phase (pinterest, grid, analysis, products, enriching)
 * @param {number} progress - Progress percentage (0-100)
 * @param {string} subStep - Detailed sub-step message
 * @param {Object} extra - Additional data (e.g., current/total for items)
 */
function sendProgress(res, phase, progress, subStep, extra = {}) {
  sendSSE(res, 'progress', {
    phase,
    progress: Math.min(100, Math.max(0, progress)),
    subStep,
    ...extra
  });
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
  let browserLaunched = false;
  
  try {
    // Detect search type first (before launching browser)
    const isPinterest = isPinterestUrl(query);
    
    // Note: Browser is NOT needed for:
    // - Keyword searches (use eBay API directly, no browser needed)
    // - Pinterest fast scraping (uses fetch, no browser needed)
    // Browser will only be launched if Pinterest fast scraping fails and falls back to Puppeteer
    
    if (isPinterest) {
      // ============================================
      // PINTEREST URL FLOW (In-Memory for Vercel)
      // ============================================
      console.log('📌 Detected Pinterest URL');
      console.log(`   Mode: ${isVercel() ? 'In-Memory (Vercel)' : 'Local (File System)'}`);
      sendSSE(res, 'status', { step: 'pinterest', message: 'Fetching Pinterest images...' });
      sendProgress(res, 'pinterest', 2, 'Initializing Pinterest scraper...');
      
      // Step 1: Scrape Pinterest (returns buffers for in-memory processing)
      sendProgress(res, 'pinterest', 5, 'Launching browser...');
      const scrapeResult = await scrapePinterestBoard(query, 16);
      sendProgress(res, 'pinterest', 20, `Downloaded ${scrapeResult.total_images} images`);
      
      if (!scrapeResult.success || scrapeResult.images.length === 0) {
        sendSSE(res, 'error', { message: 'Failed to scrape Pinterest board. The board may be private or empty.' });
        res.end();
        return;
      }
      
      // Send Pinterest images immediately
      sendProgress(res, 'pinterest', 25, 'Pinterest images ready!');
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
      sendProgress(res, 'grid', 27, 'Creating image grid...');
      
      let imageForAnalysis;
      let useBuffer = isVercel() || scrapeResult.images[0]?.buffer;
      
      // Skip grid creation if only 1 image - use it directly
      if (scrapeResult.images.length === 1) {
        console.log('\n📷 Single image detected, using directly for analysis...');
        sendProgress(res, 'grid', 30, 'Single image detected, skipping grid...');
        if (useBuffer && scrapeResult.images[0].buffer) {
          imageForAnalysis = scrapeResult.images[0].buffer;
        } else {
          imageForAnalysis = scrapeResult.images[0].path;
        }
      } else {
        // Create grid for multiple images
        console.log('\n📐 Creating image grid...');
        sendProgress(res, 'grid', 28, `Combining ${scrapeResult.images.length} images into grid...`);
        
        try {
          if (useBuffer) {
            // In-memory grid creation for Vercel
            const imageBuffers = scrapeResult.images.map(img => img.buffer).filter(b => b);
            const gridResult = await createImageGridFromBuffers(imageBuffers);
            console.log(`   ✅ Grid created in memory: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            sendProgress(res, 'grid', 30, `Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            imageForAnalysis = gridResult.gridBuffer;
          } else {
            // File-based grid creation for local
            const gridOutputPath = path.join(scrapeResult.board_dir, 'combined_grid.jpg');
            const gridResult = await createGridFromDirectory(scrapeResult.board_dir, gridOutputPath, 16);
            console.log(`   ✅ Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            sendProgress(res, 'grid', 30, `Grid created: ${gridResult.dimensions.cols}x${gridResult.dimensions.rows}`);
            imageForAnalysis = gridResult.gridPath;
          }
        } catch (gridError) {
          console.error('   ⚠️ Grid creation failed:', gridError.message);
          sendProgress(res, 'grid', 30, 'Grid failed, using first image...');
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
      sendProgress(res, 'analysis', 32, 'Sending image to AI model...');
      let analysis;
      if (Buffer.isBuffer(imageForAnalysis)) {
        // Use buffer-based analysis for Vercel
        sendProgress(res, 'analysis', 35, 'AI is analyzing your mood board...');
        analysis = await analyzeImageBufferWithGemini(imageForAnalysis);
      } else {
        // Use file-based analysis for local
        sendProgress(res, 'analysis', 35, 'AI is analyzing your mood board...');
        analysis = await analyzeImageWithGemini(imageForAnalysis);
      }
      
      sendProgress(res, 'analysis', 45, `Found ${analysis.contents?.length || 0} product keywords`);
      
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
      
      // ============================================================================
      // ZART SEARCH - COMMENTED OUT (Replaced with eBay API)
      // ============================================================================
      /*
      // Step 3: Search ZART with combined keywords (PARALLEL)
      // Product count based on CONTENTS only (not colors)
      const searchKeywords = [...(analysis.contents || [])];
      const contentsCount = searchKeywords.length;
      
      if (contentsCount === 0) {
        console.log('\n⚠️ No content keywords extracted from analysis');
        sendProgress(res, 'products', 70, 'No keywords found for search');
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No product keywords could be extracted from the images.'
        });
      } else {
        sendSSE(res, 'status', { 
          step: 'products', 
          message: `Finding matching products on ZART (${contentsCount} keywords)...` 
        });
        sendProgress(res, 'products', 47, `Searching ZART with ${contentsCount} keywords...`);
        
        console.log(`\n🛍️ Searching ZART with ${contentsCount} keywords (parallel strategy)`);
        
        // Use parallel search strategy
        sendProgress(res, 'products', 50, 'Launching product search...');
        let products = await searchZartCombinedParallel(searchKeywords);
        sendProgress(res, 'products', 65, `Found ${products.length} products`);
        
        // Filter out generic results
        const isGenericResult = (p) => {
          const genericTerms = ['gift card', 'gift cards', 'voucher', 'e-gift'];
          const name = (p.name || '').toLowerCase();
          return genericTerms.some(term => name.includes(term));
        };
        products = products.filter(p => !isGenericResult(p));
        sendProgress(res, 'products', 70, `${products.length} products after filtering`);
        
        // Handle no results
        if (products.length === 0) {
          console.log('\n❌ No products found after search');
          sendSSE(res, 'products_basic', {
            products: [],
            total_products: 0,
            message: 'No matching products found on ZART.'
          });
        } else {
          // Ensure valid images and search_query on all products
          const combinedQuery = searchKeywords.join(' ');
          const productsWithQuery = products.map((p, index) => ({
            ...p,
            _index: index, // Track original index for streaming
            search_query: p.search_query || combinedQuery,
            image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
          }));
          
          // Send basic product info IMMEDIATELY (without descriptions/scores)
          console.log(`\n📤 Sending ${productsWithQuery.length} products (basic info)...`);
          sendSSE(res, 'products_basic', {
            products: productsWithQuery.map(p => ({
              name: p.name,
              url: p.url,
              image: p.image,
              price: p.price,
              search_query: p.search_query,
              // Placeholders - will be updated via streaming
              description: p.description || '',
              match_score: null,
              score_breakdown: null
            })),
            total_products: productsWithQuery.length
          });
          
          // Stream descriptions and scores in PARALLEL
          sendSSE(res, 'status', { 
            step: 'enriching', 
            message: `Fetching details for ${productsWithQuery.length} products...` 
          });
          sendProgress(res, 'enriching', 72, `Starting enrichment for ${productsWithQuery.length} products...`, { current: 0, total: productsWithQuery.length });
          
          console.log(`\n📝 Streaming descriptions and scores (parallel, concurrency: ${DEFAULT_CONCURRENCY || 'unlimited'})...`);
          
          let enrichedCount = 0;
          // Use streaming enrichment with callback for each product
          await enrichProductsWithStream(
            productsWithQuery,
            (enrichedProduct, index) => {
              // Calculate score using FULL description
              const scoring = calculateProductScore(enrichedProduct, analysis);
              
              // Trim description for display (500 chars max)
              let displayDescription = enrichedProduct.description || '';
              if (displayDescription.length > 500) {
                displayDescription = displayDescription.substring(0, 500) + '...';
              }
              
              // Stream this product's TRIMMED description for display
              sendSSE(res, 'product_description', {
                index: index,
                url: enrichedProduct.url,
                description: displayDescription
              });
              
              // Stream this product's score immediately after
              sendSSE(res, 'product_score', {
                index: index,
                url: enrichedProduct.url,
                match_score: scoring.finalScore,
                score_breakdown: scoring.breakdown
              });
              
              enrichedCount++;
              // Progress from 72% to 95% during enrichment
              const enrichProgress = 72 + Math.round((enrichedCount / productsWithQuery.length) * 23);
              sendProgress(res, 'enriching', enrichProgress, `Scored ${enrichedCount}/${productsWithQuery.length} products`, { current: enrichedCount, total: productsWithQuery.length });
              
              console.log(`   ✅ [${index + 1}/${productsWithQuery.length}] Streamed: ${enrichedProduct.name?.substring(0, 30)}... (score: ${scoring.finalScore})`);
            },
            DEFAULT_CONCURRENCY
          );
          
          sendProgress(res, 'enriching', 95, 'All products scored!');
          console.log('\n📊 All descriptions and scores streamed');
        }
      }
      */ // END ZART SEARCH COMMENTED OUT
      
      // ============================================================================
      // eBay API Search (New Implementation)
      // ============================================================================
      // Step 3: Search eBay with ALL content keywords (no limit)
      const searchKeywords = [...(analysis.contents || [])];
      const contentsCount = searchKeywords.length;
      
      if (contentsCount === 0) {
        console.log('\n⚠️ No content keywords extracted from analysis');
        sendProgress(res, 'products', 70, 'No keywords found for search');
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No product keywords could be extracted from the images.'
        });
      } else {
        sendSSE(res, 'status', { 
          step: 'products', 
          message: `Finding matching products on eBay (${contentsCount} keywords)...` 
        });
        sendProgress(res, 'products', 47, `Searching eBay with ${contentsCount} keywords...`);
        
        console.log(`\n🛍️ Searching eBay with ALL ${contentsCount} keywords (no limit)`);
        
        // Search eBay with ALL keywords - 4 products per keyword
        sendProgress(res, 'products', 50, 'Launching eBay search...');
        const ebayResult = await searchEbayWithKeywords(searchKeywords, 4); // 4 products per keyword
        let products = ebayResult.products || [];
        sendProgress(res, 'products', 65, `Found ${products.length} products on eBay`);
        
        // Filter out generic results
        const isGenericResult = (p) => {
          const genericTerms = ['gift card', 'gift cards', 'voucher', 'e-gift'];
          const name = (p.name || '').toLowerCase();
          return genericTerms.some(term => name.includes(term));
        };
        products = products.filter(p => !isGenericResult(p));
        sendProgress(res, 'products', 70, `${products.length} products after filtering`);
        
        // Handle no results
        if (products.length === 0) {
          console.log('\n❌ No products found after search');
          sendSSE(res, 'products_basic', {
            products: [],
            total_products: 0,
            message: 'No matching products found on eBay.'
          });
        } else {
          // Ensure valid images and search_query on all products
          const combinedQuery = searchKeywords.join(' ');
          const productsWithQuery = products.map((p, index) => ({
            ...p,
            _index: index,
            search_query: p.search_query || combinedQuery,
            image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
          }));
          
          // DEBUG: Log product images being sent
          console.log('\n🔍 DEBUG: Products being sent to frontend (Pinterest flow):');
          productsWithQuery.forEach((p, i) => {
            console.log(`   [${i + 1}] ${p.name?.substring(0, 40)}`);
            console.log(`       Image: ${p.image?.substring(0, 80) || 'NO IMAGE'}...`);
          });
          
          // Send basic product info IMMEDIATELY
          console.log(`\n📤 Sending ${productsWithQuery.length} eBay products...`);
          sendSSE(res, 'products_basic', {
            products: productsWithQuery.map(p => ({
              id: p.id,
              name: p.name,
              url: p.url,
              image: p.image,
              price: p.price,
              priceValue: p.priceValue,
              priceCurrency: p.priceCurrency,
              condition: p.condition,
              seller: p.seller,
              search_query: p.search_query,
              description: p.description || '',
              categories: p.categories || [], // Include categories for filtering
              match_score: null,
              score_breakdown: null
            })),
            total_products: productsWithQuery.length,
            // Include eBay widget data for frontend
            ebay_widget: generateEbayWidgetEmbed(productsWithQuery)
          });
          
          // Score products using AI analysis
          sendSSE(res, 'status', { 
            step: 'enriching', 
            message: `Scoring ${productsWithQuery.length} products...` 
          });
          sendProgress(res, 'enriching', 72, `Scoring products...`, { current: 0, total: productsWithQuery.length });
          
          console.log(`\n📝 Scoring eBay products based on AI analysis...`);
          
          // Score each product based on AI analysis
          for (let index = 0; index < productsWithQuery.length; index++) {
            const product = productsWithQuery[index];
            
            // Calculate score using product info
            const scoring = calculateProductScore(product, analysis);
            
            // Stream this product's score
            sendSSE(res, 'product_score', {
              index: index,
              url: product.url,
              id: product.id,
              match_score: scoring.finalScore,
              score_breakdown: scoring.breakdown
            });
            
            // Progress from 72% to 95% during scoring
            const enrichProgress = 72 + Math.round(((index + 1) / productsWithQuery.length) * 23);
            sendProgress(res, 'enriching', enrichProgress, `Scored ${index + 1}/${productsWithQuery.length} products`, { current: index + 1, total: productsWithQuery.length });
            
            console.log(`   ✅ [${index + 1}/${productsWithQuery.length}] Scored: ${product.name?.substring(0, 30)}... (score: ${scoring.finalScore})`);
          }
          
          sendProgress(res, 'enriching', 95, 'All products scored!');
          console.log('\n📊 All eBay products scored');
        }
      }
      
      // Send completion
      sendProgress(res, 'complete', 100, 'Search complete!');
      const processingTime = ((Date.now() - startTime) / 1000).toFixed(2);
      sendSSE(res, 'complete', {
        success: true,
        searchType: 'pinterest',
        processing_time: parseFloat(processingTime)
      });
      
    } else {
      // ============================================================================
      // KEYWORD SEARCH FLOW - ZART COMMENTED OUT (Replaced with eBay)
      // ============================================================================
      /*
      // ZART KEYWORD SEARCH - COMMENTED OUT
      console.log('🔤 Detected keyword search');
      sendSSE(res, 'status', { step: 'products', message: `Searching ZART for "${query}"...` });
      sendProgress(res, 'products', 10, `Searching for "${query}"...`);
      
      // Search ZART directly with keyword
      console.log(`\n🛍️ Direct ZART search: "${query}"`);
      sendProgress(res, 'products', 20, 'Launching browser...');
      let products = await searchZart(query, 8); // Get more products for keyword search
      sendProgress(res, 'products', 50, `Found ${products.length} products`);
      
      // Handle no results
      if (products.length === 0) {
        console.log('\n❌ No products found for keyword search');
        sendProgress(res, 'products', 70, 'No products found');
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No results found'
        });
      } else {
        // Add index and ensure valid image
        const productsWithIndex = products.map((p, index) => ({
          ...p,
          _index: index,
          search_query: query,
          image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
        }));
        
        // Send basic product info IMMEDIATELY
        console.log(`\n📤 Sending ${productsWithIndex.length} products (basic info)...`);
        sendProgress(res, 'products', 55, `Sending ${productsWithIndex.length} products...`);
        sendSSE(res, 'products_basic', {
          products: productsWithIndex.map(p => ({
            name: p.name,
            url: p.url,
            image: p.image,
            price: p.price,
            search_query: p.search_query,
            description: p.description || '',
            match_score: null,
            score_breakdown: null
          })),
          total_products: productsWithIndex.length
        });
        
        // Stream descriptions in parallel
        sendSSE(res, 'status', { 
          step: 'enriching', 
          message: `Fetching details for ${productsWithIndex.length} products...` 
        });
        sendProgress(res, 'enriching', 60, `Starting enrichment for ${productsWithIndex.length} products...`, { current: 0, total: productsWithIndex.length });
        
        console.log(`\n📝 Streaming descriptions (parallel)...`);
        
        let enrichedCount = 0;
        await enrichProductsWithStream(
          productsWithIndex,
          (enrichedProduct, index) => {
            // For keyword search, simple scoring based on result order
            const score = Math.max(50, 100 - (index * 5));
            
            // Trim description for display (500 chars max)
            let displayDescription = enrichedProduct.description || '';
            if (displayDescription.length > 500) {
              displayDescription = displayDescription.substring(0, 500) + '...';
            }
            
            sendSSE(res, 'product_description', {
              index: index,
              url: enrichedProduct.url,
              description: displayDescription
            });
            
            sendSSE(res, 'product_score', {
              index: index,
              url: enrichedProduct.url,
              match_score: score,
              score_breakdown: {
                content: score,
                color: 0,
                category: 0,
                theme: 0
              }
            });
            
            enrichedCount++;
            // Progress from 60% to 95% during enrichment
            const enrichProgress = 60 + Math.round((enrichedCount / productsWithIndex.length) * 35);
            sendProgress(res, 'enriching', enrichProgress, `Scored ${enrichedCount}/${productsWithIndex.length} products`, { current: enrichedCount, total: productsWithIndex.length });
            
            console.log(`   ✅ [${index + 1}/${productsWithIndex.length}] Streamed: ${enrichedProduct.name?.substring(0, 30)}...`);
          },
          DEFAULT_CONCURRENCY
        );
        
        sendProgress(res, 'enriching', 95, 'All products scored!');
        console.log('\n📊 All descriptions streamed');
      }
      */ // END ZART KEYWORD SEARCH COMMENTED OUT
      
      // ============================================================================
      // eBay KEYWORD SEARCH (New Implementation)
      // ============================================================================
      console.log('🔤 Detected keyword search');
      sendSSE(res, 'status', { step: 'products', message: `Searching eBay for "${query}"...` });
      sendProgress(res, 'products', 10, `Searching for "${query}"...`);
      
      // Search eBay directly with keyword
      console.log(`\n🛍️ Direct eBay search: "${query}"`);
      sendProgress(res, 'products', 20, 'Connecting to eBay...');
      const ebayResult = await searchEbay(query, 12);
      let products = ebayResult.products || [];
      sendProgress(res, 'products', 50, `Found ${products.length} products`);
      
      // Handle no results
      if (products.length === 0) {
        console.log('\n❌ No products found for keyword search');
        sendProgress(res, 'products', 70, 'No products found');
        sendSSE(res, 'products_basic', {
          products: [],
          total_products: 0,
          message: 'No results found on eBay'
        });
      } else {
        // Add index and ensure valid image
        const productsWithIndex = products.map((p, index) => ({
          ...p,
          _index: index,
          search_query: query,
          image: (p.image && p.image.trim() !== '') ? p.image : NO_IMAGE_PLACEHOLDER,
        }));
        
        // DEBUG: Log product images being sent
        console.log('\n🔍 DEBUG: Products being sent to frontend:');
        productsWithIndex.forEach((p, i) => {
          console.log(`   [${i + 1}] ${p.name?.substring(0, 40)}`);
          console.log(`       Image: ${p.image?.substring(0, 80) || 'NO IMAGE'}...`);
        });
        
        // Send basic product info IMMEDIATELY
        console.log(`\n📤 Sending ${productsWithIndex.length} eBay products...`);
        sendProgress(res, 'products', 55, `Sending ${productsWithIndex.length} products...`);
        sendSSE(res, 'products_basic', {
          products: productsWithIndex.map(p => ({
            id: p.id,
            name: p.name,
            url: p.url,
            image: p.image,
            price: p.price,
            priceValue: p.priceValue,
            priceCurrency: p.priceCurrency,
            condition: p.condition,
            seller: p.seller,
            search_query: p.search_query,
            description: p.description || '',
            match_score: null,
            score_breakdown: null
          })),
          total_products: productsWithIndex.length,
          // Include eBay widget data for frontend
          ebay_widget: generateEbayWidgetEmbed(productsWithIndex)
        });
        
        // Score products (simple scoring for keyword search)
        sendSSE(res, 'status', { 
          step: 'enriching', 
          message: `Scoring ${productsWithIndex.length} products...` 
        });
        sendProgress(res, 'enriching', 60, `Scoring products...`, { current: 0, total: productsWithIndex.length });
        
        console.log(`\n📝 Scoring eBay products...`);
        
        for (let index = 0; index < productsWithIndex.length; index++) {
          const product = productsWithIndex[index];
          
          // For keyword search, simple scoring based on result order
          const score = Math.max(50, 100 - (index * 5));
          
          sendSSE(res, 'product_score', {
            index: index,
            url: product.url,
            id: product.id,
            match_score: score,
            score_breakdown: {
              content: score,
              color: 0,
              category: 0,
              theme: 0
            }
          });
          
          // Progress from 60% to 95% during scoring
          const enrichProgress = 60 + Math.round(((index + 1) / productsWithIndex.length) * 35);
          sendProgress(res, 'enriching', enrichProgress, `Scored ${index + 1}/${productsWithIndex.length} products`, { current: index + 1, total: productsWithIndex.length });
          
          console.log(`   ✅ [${index + 1}/${productsWithIndex.length}] Scored: ${product.name?.substring(0, 30)}...`);
        }
        
        sendProgress(res, 'enriching', 95, 'All products scored!');
        console.log('\n📊 All descriptions streamed');
      }
      
      // Send completion
      sendProgress(res, 'complete', 100, 'Search complete!');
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
  } finally {
    // Close browser after search completes or fails (if it was launched)
    // Note: Browser may have been launched during Pinterest Puppeteer fallback
    try {
      console.log('🔒 Closing browser...');
      await closeBrowser();
      console.log('✅ Browser closed');
    } catch (closeError) {
      console.warn('⚠️ Error closing browser (may not have been launched):', closeError.message);
    }
  }
  
  res.end();
});

// ============================================================================
// PRODUCT RELEVANCE ENDPOINT
// ============================================================================

/**
 * POST /api/product/relevance
 * Generate AI explanation for why a product is relevant to a search query
 */
app.post('/api/product/relevance', async (req, res) => {
  const { searchQuery, keywords, product } = req.body;
  
  console.log('\n🔍 Product Relevance Request:');
  console.log(`   Query: ${searchQuery}`);
  console.log(`   Keywords: ${keywords}`);
  console.log(`   Product: ${product?.name || 'Unknown'}`);
  
  // Validate required fields
  if (!searchQuery) {
    return res.status(400).json({
      success: false,
      message: 'searchQuery is required'
    });
  }
  
  if (!product || !product.name) {
    return res.status(400).json({
      success: false,
      message: 'product with name is required'
    });
  }
  
  try {
    const explanation = await explainProductRelevance(
      searchQuery,
      keywords || [],
      product
    );
    
    console.log(`   ✅ Generated explanation: ${explanation.substring(0, 100)}...`);
    
    res.status(200).json({
      success: true,
      explanation: explanation
    });
    
  } catch (error) {
    console.error('❌ Error generating relevance explanation:', error.message);
    res.status(500).json({
      success: false,
      message: 'Failed to generate explanation',
      error: error.message
    });
  }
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
  console.log('🔄 Legacy unified-search called');
  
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
      
      // ============================================================================
      // ZART SEARCH - COMMENTED OUT (Replaced with eBay)
      // ============================================================================
      /*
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
      */
      
      // eBay Search (New Implementation)
      const combinedQuery = [...(analysis.contents || [])].join(' ');
      const ebayResult = await searchEbayWithKeywords(analysis.contents || [], 4); // 4 per keyword, no limit
      const products = ebayResult.products || [];
      const scoredProducts = scoreAndRankProducts(products.map(p => ({ ...p, search_query: p.search_query || combinedQuery })), analysis);
      
      return res.status(200).json({
        success: true,
        searchType: 'pinterest',
        board_name: scrapeResult.board_name,
        total_images: scrapeResult.total_images,
        analysis,
        board_images: scrapeResult.images,
        products: scoredProducts,
        total_products: scoredProducts.length,
        ebay_widget: generateEbayWidgetEmbed(scoredProducts)
      });
      
    } else {
      // ============================================================================
      // ZART KEYWORD SEARCH - COMMENTED OUT (Replaced with eBay)
      // ============================================================================
      /*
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
      */
      
      // eBay Keyword Search (New Implementation)
      const ebayResult = await searchEbay(query, 12);
      const products = ebayResult.products || [];
      
      return res.status(200).json({
        success: true,
        searchType: 'keyword',
        products: products.map((p, i) => ({
          ...p,
          search_query: query,
          match_score: 100 - (i * 5),
          score_breakdown: { content: 100 - (i * 5), color: 0, category: 0, theme: 0 }
        })),
        total_products: products.length,
        ebay_widget: generateEbayWidgetEmbed(products)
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
    version: '4.0.0',
    note: 'Now using eBay Browse API for product search (ZART scraper commented out)',
    ebay_mode: process.env.EBAY_SANDBOX === 'true' ? 'Sandbox' : 'Production',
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

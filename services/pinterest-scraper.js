/**
 * Pinterest Scraper Service for MoodScout
 * Node.js implementation using Puppeteer
 * Supports in-memory processing for Vercel deployment
 */

const path = require('path');
const fs = require('fs');
const { createPage, closePage, downloadImageToBuffer, shuffleArray, isVercel } = require('./puppeteer-service');

// Download directory (only used in local development)
const DOWNLOAD_DIR = path.join(__dirname, '..', 'pinterest_downloads');

/**
 * Extract board name from Pinterest URL
 */
function extractBoardName(url) {
  // Handle various Pinterest URL formats
  // https://www.pinterest.com/username/boardname/
  // https://pinterest.com/username/boardname
  // https://www.pinterest.com/pin/123456789/
  
  const match = url.match(/pinterest\.com\/([^\/]+)\/([^\/\?]+)/);
  if (match) {
    return match[2].replace(/-/g, '_').toLowerCase();
  }
  
  // Fallback: use timestamp
  return `board_${Date.now()}`;
}

/**
 * Expand shortened Pinterest URL (pin.it)
 */
async function expandPinterestUrl(url) {
  if (!url.includes('pin.it')) {
    return url;
  }
  
  console.log('   📎 Expanding shortened URL...');
  const { createPage, closePage } = require('./puppeteer-service');
  let page = null;
  
  try {
    page = await createPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    const expandedUrl = page.url();
    console.log(`   📎 Expanded to: ${expandedUrl}`);
    return expandedUrl;
  } catch (error) {
    console.log(`   ⚠️ Failed to expand URL: ${error.message}`);
    return url;
  } finally {
    await closePage(page);
  }
}

/**
 * Clean up existing board directory before scraping
 */
function cleanupExistingBoard(boardName) {
  if (isVercel()) return; // Skip on Vercel (no filesystem)
  
  const boardDir = path.join(DOWNLOAD_DIR, boardName);
  if (fs.existsSync(boardDir)) {
    fs.rmSync(boardDir, { recursive: true, force: true });
    console.log(`   🗑️ Cleaned up existing folder: ${boardDir}`);
  }
}

/**
 * Scrape Pinterest board images (In-Memory for Vercel)
 * @param {string} url - Pinterest board URL
 * @param {number} maxImages - Maximum number of images to download (default: 16)
 * @returns {Promise<Object>} Scraping result with board info and image buffers
 */
async function scrapePinterestBoard(inputUrl, maxImages = 16) {
  console.log(`\n📌 Scraping Pinterest board: ${inputUrl}`);
  console.log(`   Max images: ${maxImages}`);
  console.log(`   Mode: ${isVercel() ? 'In-Memory (Vercel)' : 'Local (File System)'}`);
  
  // Expand shortened URLs if needed
  const url = await expandPinterestUrl(inputUrl);;
  
  const boardName = extractBoardName(url);
  
  // Clean up existing folder before creating new one (local only)
  cleanupExistingBoard(boardName);
  
  const boardDir = path.join(DOWNLOAD_DIR, boardName);
  
  // Create directory for local development
  if (!isVercel() && !fs.existsSync(boardDir)) {
    fs.mkdirSync(boardDir, { recursive: true });
  }
  
  let page = null;
  const images = [];
  
  try {
    page = await createPage();
    
    // Navigate to Pinterest board - use networkidle2 for more reliable content loading
    console.log('   🌐 Loading Pinterest page...');
    await page.goto(url, { 
      waitUntil: 'networkidle2',  // Wait for network to be idle
      timeout: 45000 
    });
    
    // Debug: Log page title and URL
    const pageTitle = await page.title();
    const currentUrl = page.url();
    console.log(`   📄 Page title: ${pageTitle}`);
    console.log(`   📍 Current URL: ${currentUrl}`);
    
    // Check if we got redirected to login or an error page
    if (currentUrl.includes('/login') || currentUrl.includes('accounts.google.com')) {
      console.log('   ⚠️ Redirected to login page!');
      throw new Error('Pinterest requires login to view this board');
    }
    
    // Wait for the board list container to appear - try multiple selectors
    let boardListFound = false;
    const selectors = ['div[role="list"]', '[data-test-id="board-feed"]', '[data-test-id="pin-grid"]', 'div[data-grid-item]'];
    
    for (const selector of selectors) {
      try {
        await page.waitForSelector(selector, { timeout: 8000 });
        console.log(`   ✅ Found content with selector: ${selector}`);
        boardListFound = true;
        break;
      } catch (e) {
        console.log(`   ⚠️ Selector not found: ${selector}`);
      }
    }
    
    if (!boardListFound) {
      console.log('   ⚠️ No board content selectors found, checking for images directly...');
    }
    
    // Short wait for images to render
    await new Promise(resolve => setTimeout(resolve, 2000));
    
    // IMPORTANT: Do NOT scroll - scrolling loads "More ideas" / recommendations
    // Extract ONLY from the FIRST div[role="list"] which is the actual board grid
    console.log('   🔍 Extracting image URLs from board ONLY (NO SCROLL)...');
    
    // Debug: Analyze page structure to understand what we're dealing with
    const pageAnalysis = await page.evaluate(() => {
      const allLists = document.querySelectorAll('div[role="list"]');
      const analysis = {
        totalListContainers: allLists.length,
        lists: []
      };
      
      allLists.forEach((list, idx) => {
        const listItems = list.querySelectorAll(':scope > div[role="listitem"]');
        const gridItems = list.querySelectorAll(':scope > [data-grid-item="true"]');
        const pinsWithSlotIndex = list.querySelectorAll('div[data-test-id="pin"][data-test-pin-slot-index]');
        const images = list.querySelectorAll('img[src*="pinimg.com"]');
        
        analysis.lists.push({
          index: idx,
          directListItems: listItems.length,
          directGridItems: gridItems.length,
          pinsWithSlotIndex: pinsWithSlotIndex.length,
          imagesCount: images.length
        });
      });
      
      return analysis;
    });
    
    console.log(`   📊 Page Analysis: ${pageAnalysis.totalListContainers} list containers found`);
    pageAnalysis.lists.forEach(list => {
      console.log(`      List #${list.index}: listItems=${list.directListItems}, gridItems=${list.directGridItems}, pins=${list.pinsWithSlotIndex}, imgs=${list.imagesCount}`);
    });
    
    // Extract from the FIRST div[role="list"] ONLY, using direct children
    const extractionResult = await page.evaluate((maxImages) => {
      const urls = [];
      const seen = new Set();
      
      // Find the FIRST role="list" container (the actual board grid)
      const boardList = document.querySelector('div[role="list"]');
      
      if (!boardList) {
        return { 
          urls: [], 
          error: 'No board list container found', 
          listItemCount: 0, 
          debug: { method: 'none', reason: 'no-list-found' } 
        };
      }
      
      // Get DIRECT children that are listitem or grid-item (not nested recommendations)
      // Using :scope to ensure we only get direct children
      let boardItems = boardList.querySelectorAll(':scope > div[role="listitem"]');
      let method = 'direct-listitem';
      
      if (boardItems.length === 0) {
        boardItems = boardList.querySelectorAll(':scope > [data-grid-item="true"]');
        method = 'direct-grid-item';
      }
      
      const debugInfo = {
        method: method,
        directChildrenFound: boardItems.length,
        allPinsOnPage: document.querySelectorAll('div[data-test-id="pin"]').length,
        allPinsWithSlotIndex: document.querySelectorAll('div[data-test-id="pin"][data-test-pin-slot-index]').length
      };
      
      console.log(`Board has ${boardItems.length} direct children (${method})`);
      
      if (boardItems.length === 0) {
        return { 
          urls: [], 
          error: 'No direct board items found in first list', 
          listItemCount: 0, 
          debug: debugInfo 
        };
      }
      
      // Extract images from direct board items ONLY
      for (const item of boardItems) {
        if (urls.length >= maxImages) break;
        
        // Find image within this board item
        const img = item.querySelector('img[src*="pinimg.com"]');
        if (!img || !img.src) continue;
        
        let src = img.src;
        if (src.includes('/75x/') || src.includes('/50x/') || src.includes('/30x/')) continue;
        
        const originalUrl = src
          .replace(/\/\d+x\d*\//, '/736x/')
          .replace(/\/236x\//, '/736x/')
          .replace(/\/474x\//, '/736x/')
          .replace(/\/564x\//, '/736x/');
        
        if (seen.has(originalUrl)) continue;
        seen.add(originalUrl);
        urls.push(originalUrl);
      }
      
      debugInfo.extractedUrls = urls.length;
      return { urls, error: null, listItemCount: boardItems.length, debug: debugInfo };
    }, maxImages);
    
    let imageUrls = extractionResult.urls;
    console.log(`   📷 Found ${imageUrls.length} unique board image URLs from ${extractionResult.listItemCount} board items`);
    
    // Log debug info
    if (extractionResult.debug) {
      console.log(`   📊 Debug: method=${extractionResult.debug.method}, directChildren=${extractionResult.debug.directChildrenFound}, totalPinsOnPage=${extractionResult.debug.allPinsOnPage}`);
    }
    
    // If no images found in the board, return error (NO FALLBACK to other page areas)
    if (imageUrls.length === 0) {
      console.log('   ⚠️ No images found in board!');
      
      if (extractionResult.error) {
        console.log(`   📊 Reason: ${extractionResult.error}`);
      }
      
      // Check if it's a login wall issue
      const isLoginWall = await page.evaluate(() => {
        return window.location.href.includes('/login') || 
               document.querySelector('[data-test-id="login-button"]') !== null;
      });
      
      if (isLoginWall) {
        throw new Error('Pinterest is requiring login. Try a public board URL.');
      }
      
      // Return empty result with clear message
      throw new Error('No images found in board. The board may be empty or the page structure has changed.');
    }
    
    // If more than maxImages, randomize and take maxImages
    if (imageUrls.length > maxImages) {
      console.log(`   🎲 Randomizing ${imageUrls.length} URLs and selecting ${maxImages}...`);
      imageUrls = shuffleArray(imageUrls).slice(0, maxImages);
    }
    
    // Download images in parallel for speed (in-memory)
    console.log(`   💾 Downloading ${Math.min(imageUrls.length, maxImages)} images...`);
    
    const downloadPromises = imageUrls.slice(0, maxImages).map(async (imageUrl, i) => {
      const buffer = await downloadImageToBuffer(imageUrl);
      
      if (buffer) {
        const filename = `image_${String(i).padStart(3, '0')}.jpg`;
        
        // For local development, also save to disk
        if (!isVercel()) {
          const savePath = path.join(boardDir, filename);
          fs.writeFileSync(savePath, buffer);
        }
        
        return {
          index: i + 1,
          filename: filename,
          buffer: buffer,  // In-memory buffer for Vercel
          url: imageUrl,
          path: path.join('pinterest_downloads', boardName, filename),
          localUrl: `/pinterest_downloads/${boardName}/${filename}`,
        };
      }
      return null;
    });
    
    const results = await Promise.all(downloadPromises);
    const validImages = results.filter(img => img !== null);
    
    console.log(`   ✅ Successfully downloaded ${validImages.length} images`);
    
    return {
      success: true,
      board_name: boardName,
      board_dir: boardDir,
      total_images: validImages.length,
      images: validImages,
    };
    
  } catch (error) {
    console.error(`   ❌ Pinterest scraping error: ${error.message}`);
    
    return {
      success: false,
      board_name: boardName,
      board_dir: boardDir,
      total_images: 0,
      images: [],
      error: error.message,
    };
    
  } finally {
    await closePage(page);
  }
}

/**
 * Check if URL is a Pinterest URL
 */
function isPinterestUrl(url) {
  return url && (
    url.includes('pinterest.com') ||
    url.includes('pin.it')
  );
}

/**
 * Clean up board directory
 */
function cleanupBoard(boardName) {
  if (isVercel()) return; // Skip on Vercel (no filesystem)
  
  const boardDir = path.join(DOWNLOAD_DIR, boardName);
  if (fs.existsSync(boardDir)) {
    fs.rmSync(boardDir, { recursive: true, force: true });
    console.log(`🗑️ Cleaned up: ${boardDir}`);
  }
}

module.exports = {
  scrapePinterestBoard,
  extractBoardName,
  isPinterestUrl,
  cleanupBoard,
  cleanupExistingBoard,
  DOWNLOAD_DIR,
};

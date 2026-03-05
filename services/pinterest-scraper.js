/**
 * Pinterest Scraper Service for MoodScout
 * Node.js implementation using Puppeteer
 * Supports in-memory processing for Vercel deployment
 * 
 * NEW: Fast scraping method using Axios/fetch + JSON parsing (no browser needed)
 */

const path = require('path');
const fs = require('fs');
const fetch = require('node-fetch');
const { createPage, closePage, downloadImageToBuffer, shuffleArray, isVercel } = require('./puppeteer-service');

// Configuration: Set to true to try fast method first, false to use Puppeteer only
const USE_FAST_SCRAPING = true;

// Download directory (only used in local development)
const DOWNLOAD_DIR = path.join(__dirname, '..', 'pinterest_downloads');

/**
 * Extract board name from Pinterest URL
 * Handles various formats including query parameters and invite codes
 */
function extractBoardName(url) {
  // First, strip query parameters from the URL
  let cleanUrl = url.split('?')[0].split('#')[0];
  
  // Remove trailing slash for consistent matching
  cleanUrl = cleanUrl.replace(/\/$/, '');
  
  // Handle various Pinterest URL formats:
  // https://www.pinterest.com/username/boardname/
  // https://pinterest.com/username/boardname
  // https://www.pinterest.com/username/boardname/?invite_code=xxx
  // https://www.pinterest.com/pin/123456789/
  
  const match = cleanUrl.match(/pinterest\.com\/([^\/]+)\/([^\/]+)$/);
  if (match) {
    return match[2].replace(/-/g, '_').toLowerCase();
  }
  
  // Fallback: use timestamp
  return `board_${Date.now()}`;
}

/**
 * Clean Pinterest URL by stripping query parameters while preserving the core URL
 * Handles invite_code, tracking params, etc.
 */
function cleanPinterestUrl(url) {
  if (!url) return url;
  
  // Strip query parameters and hash fragments
  let cleanUrl = url.split('?')[0].split('#')[0];
  
  // Ensure trailing slash for board URLs
  if (cleanUrl.match(/pinterest\.com\/[^\/]+\/[^\/]+$/) && !cleanUrl.endsWith('/')) {
    cleanUrl += '/';
  }
  
  return cleanUrl;
}

/**
 * Expand shortened Pinterest URL (pin.it)
 * First tries fetch with redirect following, falls back to Puppeteer
 */
async function expandPinterestUrl(url) {
  if (!url.includes('pin.it')) {
    // Even for non-pin.it URLs, clean them
    return cleanPinterestUrl(url);
  }
  
  console.log('   📎 Expanding shortened URL...');
  
  // First, try using fetch with redirect following (faster, no browser needed)
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      },
      timeout: 10000
    });
    
    if (response.url && response.url.includes('pinterest.com')) {
      const expandedUrl = cleanPinterestUrl(response.url);
      console.log(`   📎 Expanded to: ${expandedUrl}`);
      return expandedUrl;
    }
  } catch (fetchError) {
    console.log(`   ⚠️ Fetch expand failed: ${fetchError.message}, trying Puppeteer...`);
  }
  
  // Fallback to Puppeteer if fetch fails
  const { createPage, closePage } = require('./puppeteer-service');
  let page = null;
  
  try {
    page = await createPage();
    await page.goto(url, { waitUntil: 'domcontentloaded', timeout: 15000 });
    const expandedUrl = cleanPinterestUrl(page.url());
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
 * ============================================================================
 * FAST SCRAPING METHOD - Using Axios/fetch + JSON parsing (no browser needed)
 * ============================================================================
 * Pinterest embeds board data in a <script id="__PWS_DATA__"> tag.
 * This method fetches the raw HTML and parses that JSON directly.
 * Much faster than Puppeteer as it doesn't need to render the page.
 */

/**
 * Extract image URLs from Pinterest's embedded JSON data
 * @param {string} url - Pinterest board URL
 * @param {number} maxImages - Maximum number of images to extract
 * @returns {Promise<string[]>} Array of image URLs
 */
async function extractPinterestImagesFast(url, maxImages = 16) {
  console.log('   ⚡ Attempting fast scraping method (no browser)...');
  
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
        'Accept-Encoding': 'gzip, deflate, br',
        'Connection': 'keep-alive',
        'Upgrade-Insecure-Requests': '1',
        'Sec-Fetch-Dest': 'document',
        'Sec-Fetch-Mode': 'navigate',
        'Sec-Fetch-Site': 'none',
        'Sec-Fetch-User': '?1',
      },
      timeout: 15000,
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const html = await response.text();
    
    // Check if redirected to login
    if (html.includes('/login') || html.includes('accounts.google.com')) {
      throw new Error('Pinterest requires login for this board');
    }

    // Try to extract __PWS_DATA__ JSON
    const pwsMatch = html.match(/<script\s+id="__PWS_DATA__"\s+type="application\/json">([^<]+)<\/script>/);
    
    if (!pwsMatch || !pwsMatch[1]) {
      // Fallback: Try alternative data patterns
      console.log('   ⚠️ __PWS_DATA__ not found, trying alternative patterns...');
      return extractImageUrlsFromHtml(html, maxImages);
    }

    const jsonStr = pwsMatch[1];
    const data = JSON.parse(jsonStr);
    
    // Navigate Pinterest's JSON structure to find pins
    // The structure can vary, so we try multiple paths
    const imageUrls = [];
    const seen = new Set();

    // Method 1: Look for pins in initialReduxState
    if (data?.props?.initialReduxState?.pins) {
      const pins = data.props.initialReduxState.pins;
      for (const pinId in pins) {
        if (imageUrls.length >= maxImages) break;
        const pin = pins[pinId];
        const imgUrl = extractBestImageUrl(pin);
        if (imgUrl && !seen.has(imgUrl)) {
          seen.add(imgUrl);
          imageUrls.push(imgUrl);
        }
      }
    }

    // Method 2: Look in board feed data
    if (imageUrls.length === 0 && data?.props?.initialReduxState?.boards) {
      const boards = data.props.initialReduxState.boards;
      for (const boardId in boards) {
        const board = boards[boardId];
        if (board?.pins) {
          for (const pin of board.pins) {
            if (imageUrls.length >= maxImages) break;
            const imgUrl = extractBestImageUrl(pin);
            if (imgUrl && !seen.has(imgUrl)) {
              seen.add(imgUrl);
              imageUrls.push(imgUrl);
            }
          }
        }
      }
    }

    // Method 3: Deep search for image URLs in the JSON
    if (imageUrls.length === 0) {
      console.log('   ⚠️ Standard paths failed, performing deep search...');
      findImageUrlsDeep(data, imageUrls, seen, maxImages);
    }

    if (imageUrls.length === 0) {
      throw new Error('No images found in Pinterest JSON data');
    }

    console.log(`   ✅ Fast method found ${imageUrls.length} images`);
    return imageUrls;

  } catch (error) {
    console.log(`   ⚠️ Fast scraping failed: ${error.message}`);
    throw error;
  }
}

/**
 * RSS FEED METHOD - Bypasses login walls for public boards
 * Pinterest provides an RSS feed that is much less restrictive than the web UI.
 * @param {string} url - Pinterest board URL
 * @param {number} maxImages - Maximum number of images to extract
 * @returns {Promise<string[]>} Array of image URLs
 */
async function extractPinterestImagesRSS(url, maxImages = 16) {
  console.log('   📡 Attempting RSS feed fallback (bypasses login)...');
  
  try {
    // Convert board URL to RSS URL
    // e.g., https://www.pinterest.com/user/board/ -> https://www.pinterest.com/user/board.rss
    let rssUrl = url.replace(/\/$/, '') + '.rss';
    
    // Remove query params if any
    rssUrl = rssUrl.split('?')[0];

    console.log(`   📡 Fetching RSS: ${rssUrl}`);
    const response = await fetch(rssUrl, {
      headers: { 
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36',
        'Accept': 'application/rss+xml, application/xml, text/xml, */*'
      },
      timeout: 10000
    });

    if (!response.ok) {
      throw new Error(`RSS feed returned HTTP ${response.status}`);
    }

    const xml = await response.text();
    console.log(`   📡 RSS feed size: ${xml.length} bytes`);
    
    // Try multiple regex patterns to extract images
    const imageUrls = [];
    const seen = new Set();
    
    // Pattern 1: src="..." in CDATA
    const regex1 = /src="([^"]+pinimg\.com\/[^"]+)"/g;
    const matches1 = [...xml.matchAll(regex1)];
    
    // Pattern 2: <media:thumbnail url="..." />
    const regex2 = /<media:thumbnail url="([^"]+pinimg\.com\/[^"]+)"/g;
    const matches2 = [...xml.matchAll(regex2)];
    
    // Pattern 3: Direct pinimg URLs
    const regex3 = /https?:\/\/i\.pinimg\.com\/[^\s<>"']+/g;
    const matches3 = [...xml.matchAll(regex3)];

    const allMatches = [
      ...matches1.map(m => m[1]),
      ...matches2.map(m => m[1]),
      ...matches3.map(m => m[0])
    ];
    
    console.log(`   📡 Found ${allMatches.length} potential image URLs in RSS`);

    for (const imgUrl of allMatches) {
      if (imageUrls.length >= maxImages) break;
      
      // Clean URL - remove HTML entities and trailing HTML tags
      let cleanedUrl = imgUrl
        .replace(/&quot;.*$/g, '') // Remove &quot; and everything after
        .replace(/&lt;.*$/g, '')    // Remove &lt; and everything after
        .replace(/&gt;.*$/g, '')    // Remove &gt; and everything after
        .replace(/&amp;/g, '&')     // Decode &amp;
        .replace(/<.*$/g, '')       // Remove any remaining HTML tags
        .trim();
      
      // Skip tiny thumbnails
      if (cleanedUrl.includes('/75x/') || cleanedUrl.includes('/50x/')) continue;
      
      // Remove query params and upgrade to high res
      cleanedUrl = cleanedUrl.split(/[?#]/)[0];
      const upgradedUrl = cleanedUrl
        .replace(/\/\d+x\d*\//, '/736x/')
        .replace(/\/236x\//, '/736x/')
        .replace(/\/474x\//, '/736x/')
        .replace(/\/564x\//, '/736x/');
        
      if (!seen.has(upgradedUrl)) {
        seen.add(upgradedUrl);
        imageUrls.push(upgradedUrl);
      }
    }

    if (imageUrls.length === 0) {
      // Debug: Show sample of RSS content
      console.log(`   🔍 RSS Sample: ${xml.substring(0, 500)}...`);
      throw new Error('No images found in RSS feed');
    }

    console.log(`   ✅ RSS method found ${imageUrls.length} images`);
    return imageUrls;
  } catch (error) {
    console.log(`   ⚠️ RSS method failed: ${error.message}`);
    throw error;
  }
}

/**
 * Extract the best quality image URL from a Pinterest pin object
 */
function extractBestImageUrl(pin) {
  if (!pin) return null;
  
  // Try different image resolution paths (highest quality first)
  const resolutions = ['orig', '736x', '564x', '474x', '236x'];
  
  if (pin.images) {
    for (const res of resolutions) {
      if (pin.images[res]?.url) {
        return pin.images[res].url;
      }
    }
    // If images object exists but no standard key, get any URL
    const firstKey = Object.keys(pin.images)[0];
    if (firstKey && pin.images[firstKey]?.url) {
      return pin.images[firstKey].url;
    }
  }
  
  // Try image_cover_hd_url or other direct URL fields
  if (pin.image_cover_hd_url) return pin.image_cover_hd_url;
  if (pin.image_large_url) return pin.image_large_url;
  if (pin.image_medium_url) return pin.image_medium_url;
  
  return null;
}

/**
 * Deep search for Pinterest image URLs in a nested object
 */
function findImageUrlsDeep(obj, results, seen, maxImages, depth = 0) {
  if (depth > 15 || results.length >= maxImages) return;
  if (!obj || typeof obj !== 'object') return;

  // Look for pinimg.com URLs in string values
  if (Array.isArray(obj)) {
    for (const item of obj) {
      findImageUrlsDeep(item, results, seen, maxImages, depth + 1);
    }
  } else {
    for (const key in obj) {
      const value = obj[key];
      
      if (typeof value === 'string' && value.includes('pinimg.com')) {
        // Skip tiny thumbnails
        if (!value.includes('/75x/') && !value.includes('/50x/') && !value.includes('/30x/')) {
          // Upgrade to 736x if possible
          const upgradedUrl = value
            .replace(/\/\d+x\d*\//, '/736x/')
            .replace(/\/236x\//, '/736x/')
            .replace(/\/474x\//, '/736x/')
            .replace(/\/564x\//, '/736x/');
          
          if (!seen.has(upgradedUrl)) {
            seen.add(upgradedUrl);
            results.push(upgradedUrl);
            if (results.length >= maxImages) return;
          }
        }
      } else if (typeof value === 'object') {
        findImageUrlsDeep(value, results, seen, maxImages, depth + 1);
      }
    }
  }
}

/**
 * Fallback: Extract image URLs directly from HTML using regex
 */
function extractImageUrlsFromHtml(html, maxImages) {
  const imageUrls = [];
  const seen = new Set();
  
  // Find all pinimg.com URLs in the HTML
  const regex = /https?:\/\/i\.pinimg\.com\/[^\s"'<>]+/g;
  const matches = html.match(regex) || [];
  
  for (const url of matches) {
    if (imageUrls.length >= maxImages) break;
    
    // Skip tiny thumbnails
    if (url.includes('/75x/') || url.includes('/50x/') || url.includes('/30x/')) continue;
    
    // Clean and upgrade URL
    const cleanUrl = url.split(/[?#]/)[0]; // Remove query params
    const upgradedUrl = cleanUrl
      .replace(/\/\d+x\d*\//, '/736x/')
      .replace(/\/236x\//, '/736x/')
      .replace(/\/474x\//, '/736x/')
      .replace(/\/564x\//, '/736x/');
    
    if (!seen.has(upgradedUrl)) {
      seen.add(upgradedUrl);
      imageUrls.push(upgradedUrl);
    }
  }
  
  if (imageUrls.length === 0) {
    throw new Error('No images found in HTML');
  }
  
  console.log(`   ✅ HTML fallback found ${imageUrls.length} images`);
  return imageUrls;
}

/**
 * Fast scrape Pinterest board (no browser, uses fetch + JSON parsing)
 * @param {string} inputUrl - Pinterest board URL
 * @param {number} maxImages - Maximum images to fetch
 * @returns {Promise<Object>} Scraping result
 */
async function scrapePinterestBoardFast(inputUrl, maxImages = 16) {
  console.log(`\n📌 Fast Scraping Pinterest board: ${inputUrl}`);
  console.log(`   Max images: ${maxImages}`);
  console.log(`   Mode: ${isVercel() ? 'In-Memory (Vercel)' : 'Local (File System)'}`);
  
  // Expand shortened URLs and clean query parameters
  let url = inputUrl;
  if (inputUrl.includes('pin.it')) {
    console.log('   📎 Shortened URL detected - expanding with fetch...');
    try {
      const response = await fetch(inputUrl, {
        method: 'HEAD',
        redirect: 'follow',
        headers: {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36'
        }
      });
      url = cleanPinterestUrl(response.url);
      console.log(`   📎 Expanded to: ${url}`);
    } catch (e) {
      // If fetch fails, try the original URL anyway
      console.log(`   ⚠️ Could not expand URL, using original`);
    }
  } else {
    // Clean query params from regular URLs
    url = cleanPinterestUrl(inputUrl);
    console.log(`   📎 Cleaned URL: ${url}`);
  }
  
  const boardName = extractBoardName(url);
  cleanupExistingBoard(boardName);
  
  const boardDir = path.join(DOWNLOAD_DIR, boardName);
  
  // Create directory for local development
  if (!isVercel() && !fs.existsSync(boardDir)) {
    fs.mkdirSync(boardDir, { recursive: true });
  }
  
  try {
    // Extract image URLs using fast method
    let imageUrls;
    let methodUsed = 'json';
    
    try {
      imageUrls = await extractPinterestImagesFast(url, maxImages * 3);
    } catch (fastError) {
      console.log(`   ⚠️ Fast JSON method blocked. Trying alternatives...`);
      
      // Try RSS fallback
      try {
        imageUrls = await extractPinterestImagesRSS(url, maxImages * 3);
        methodUsed = 'rss';
      } catch (rssError) {
        console.log(`   ⚠️ RSS method also failed. All fast methods exhausted.`);
        throw new Error(`All fast methods failed: JSON (${fastError.message}), RSS (${rssError.message})`);
      }
    }
    
    // Don't randomize yet - we need to ensure we get enough valid images first
    console.log(`   📥 Found ${imageUrls.length} image URLs, attempting to download...`);
    
    // Download images in parallel
    console.log(`   💾 Downloading images...`);
    
    const downloadPromises = imageUrls.map(async (imageUrl, i) => {
      const buffer = await downloadImageToBuffer(imageUrl);
      
      if (buffer) {
        return {
          index: i + 1,
          buffer: buffer,
          url: imageUrl,
        };
      }
      return null;
    });
    
    const results = await Promise.all(downloadPromises);
    const validImages = results.filter(img => img !== null);
    
    console.log(`   ✅ Successfully downloaded ${validImages.length} out of ${imageUrls.length} images`);
    
    // Now randomize and limit to maxImages
    let finalImages = validImages;
    if (validImages.length > maxImages) {
      console.log(`   🎲 Randomizing and selecting ${maxImages} images...`);
      finalImages = shuffleArray(validImages).slice(0, maxImages);
    }
    
    // Add filename and path information
    const imagesWithMetadata = finalImages.map((img, i) => {
      const filename = `image_${String(i).padStart(3, '0')}.jpg`;
      
      // For local development, also save to disk
      if (!isVercel()) {
        const savePath = path.join(boardDir, filename);
        fs.writeFileSync(savePath, img.buffer);
      }
      
      return {
        index: i + 1,
        filename: filename,
        buffer: img.buffer,
        url: img.url,
        path: path.join('pinterest_downloads', boardName, filename),
        localUrl: `/pinterest_downloads/${boardName}/${filename}`,
      };
    });
    
    console.log(`   ✅ Fast method: Successfully downloaded ${imagesWithMetadata.length} images (via ${methodUsed})`);
    
    return {
      success: true,
      board_name: boardName,
      board_dir: boardDir,
      total_images: imagesWithMetadata.length,
      images: imagesWithMetadata,
      method: `fast-${methodUsed}`, // Indicate which method was used
    };
    
  } catch (error) {
    console.error(`   ❌ Fast scraping error: ${error.message}`);
    
    return {
      success: false,
      board_name: boardName,
      board_dir: boardDir,
      total_images: 0,
      images: [],
      error: error.message,
      method: 'fast',
    };
  }
}

/**
 * ============================================================================
 * PUPPETEER SCRAPING METHOD (Original - kept as fallback)
 * ============================================================================
 */

/**
 * Scrape Pinterest board images using Puppeteer (In-Memory for Vercel)
 * This is the original method - kept as fallback when fast method fails
 * @param {string} url - Pinterest board URL
 * @param {number} maxImages - Maximum number of images to download (default: 16)
 * @returns {Promise<Object>} Scraping result with board info and image buffers
 */
async function scrapePinterestBoardPuppeteer(inputUrl, maxImages = 16) {
  console.log(`\n📌 [Puppeteer] Scraping Pinterest board: ${inputUrl}`);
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
    
    // If more than maxImages found, don't limit yet - download all and then select
    console.log(`   📥 Found ${imageUrls.length} image URLs, attempting to download...`);
    
    // Download images in parallel for speed (in-memory)
    console.log(`   💾 Downloading images...`);
    
    const downloadPromises = imageUrls.map(async (imageUrl, i) => {
      const buffer = await downloadImageToBuffer(imageUrl);
      
      if (buffer) {
        return {
          index: i + 1,
          buffer: buffer,
          url: imageUrl,
        };
      }
      return null;
    });
    
    const results = await Promise.all(downloadPromises);
    const validImages = results.filter(img => img !== null);
    
    console.log(`   ✅ Successfully downloaded ${validImages.length} out of ${imageUrls.length} images`);
    
    // Now randomize and limit to maxImages
    let finalImages = validImages;
    if (validImages.length > maxImages) {
      console.log(`   🎲 Randomizing and selecting ${maxImages} images...`);
      finalImages = shuffleArray(validImages).slice(0, maxImages);
    }
    
    // Add filename and path information
    const imagesWithMetadata = finalImages.map((img, i) => {
      const filename = `image_${String(i).padStart(3, '0')}.jpg`;
      
      // For local development, also save to disk
      if (!isVercel()) {
        const savePath = path.join(boardDir, filename);
        fs.writeFileSync(savePath, img.buffer);
      }
      
      return {
        index: i + 1,
        filename: filename,
        buffer: img.buffer,
        url: img.url,
        path: path.join('pinterest_downloads', boardName, filename),
        localUrl: `/pinterest_downloads/${boardName}/${filename}`,
      };
    });
    
    console.log(`   ✅ Successfully processed ${imagesWithMetadata.length} images`);
    
    return {
      success: true,
      board_name: boardName,
      board_dir: boardDir,
      total_images: imagesWithMetadata.length,
      images: imagesWithMetadata,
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
 * ============================================================================
 * MAIN SCRAPING FUNCTION - Tries fast method first, falls back to Puppeteer
 * ============================================================================
 */

/**
 * Scrape Pinterest board images - Main entry point
 * Tries the fast method (fetch + JSON parsing) first for speed.
 * Falls back to Puppeteer if fast method fails.
 * 
 * @param {string} inputUrl - Pinterest board URL
 * @param {number} maxImages - Maximum number of images to download (default: 16)
 * @returns {Promise<Object>} Scraping result with board info and image buffers
 */
async function scrapePinterestBoard(inputUrl, maxImages = 16) {
  console.log(`\n📌 Scraping Pinterest board: ${inputUrl}`);
  console.log(`   Strategy: ${USE_FAST_SCRAPING ? 'Fast first, Puppeteer fallback' : 'Puppeteer only'}`);
  
  // Try fast method first if enabled
  if (USE_FAST_SCRAPING) {
    console.log('\n🚀 Trying FAST scraping method (no browser)...');
    const fastResult = await scrapePinterestBoardFast(inputUrl, maxImages);
    
    if (fastResult.success && fastResult.images.length > 0) {
      console.log(`✅ Fast method succeeded! Got ${fastResult.images.length} images`);
      return fastResult;
    }
    
    console.log(`⚠️ Fast method failed or returned no images.`);
    if (fastResult.error) {
      console.log(`   Reason: ${fastResult.error}`);
    }
    
    // On Vercel, don't fall back to Puppeteer (it's unreliable)
    if (isVercel()) {
      console.log('   ⚠️ Skipping Puppeteer fallback on Vercel (browser launch issues)');
      return {
        success: false,
        board_name: extractBoardName(inputUrl),
        board_dir: path.join(DOWNLOAD_DIR, extractBoardName(inputUrl)),
        total_images: 0,
        images: [],
        error: `Fast scraping failed: ${fastResult.error || 'No images found'}. Puppeteer is not available on Vercel.`,
        method: 'fast-failed',
      };
    }
    
    console.log(`   Falling back to Puppeteer (local only)...`);
  }
  
  // ✅ FIX 2: Puppeteer scraping with automatic retry fallback
  // Fall back to Puppeteer method (local development only)
  console.log('\n🌐 Using PUPPETEER scraping method (browser-based)...');
  let puppeteerResult = await scrapePinterestBoardPuppeteer(inputUrl, maxImages);
  
  // If first attempt failed, retry once with fresh page instance
  if (!puppeteerResult.success && puppeteerResult.error) {
    console.log(`\n⚠️ First Puppeteer attempt failed: ${puppeteerResult.error}`);
    console.log(`🔄 Retrying Puppeteer scraping with fresh page instance...`);
    puppeteerResult = await scrapePinterestBoardPuppeteer(inputUrl, maxImages);
    if (puppeteerResult.success) {
      console.log(`✅ Retry succeeded! Got ${puppeteerResult.images.length} images`);
    } else {
      console.log(`❌ Retry also failed: ${puppeteerResult.error}`);
    }
  }
  
  puppeteerResult.method = 'puppeteer';
  return puppeteerResult;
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

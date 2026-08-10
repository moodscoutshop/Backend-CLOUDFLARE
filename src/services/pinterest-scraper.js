/**
 * Pinterest Scraper Service for MoodScout — Cloudflare Workers Edition
 * 
 * Node.js Puppeteer implementation has been replaced entirely with the 
 * fast-scraping method using native fetch + JSON parsing (no browser needed).
 */

import { shuffleArray } from '../utils/array.js';

// Configuration
const USE_FAST_SCRAPING = true;

/**
 * Extract board name from Pinterest URL
 * Handles various formats including query parameters and invite codes
 */
export function extractBoardName(url) {
  let cleanUrl = url.split('?')[0].split('#')[0];
  cleanUrl = cleanUrl.replace(/\/$/, '');
  
  const match = cleanUrl.match(/pinterest\.com\/([^\/]+)\/([^\/]+)$/);
  if (match) {
    return match[2].replace(/-/g, '_').toLowerCase();
  }
  
  return `board_${Date.now()}`;
}

/**
 * Clean Pinterest URL by stripping query parameters while preserving the core URL
 */
export function cleanPinterestUrl(url) {
  if (!url) return url;
  
  let cleanUrl = url.split('?')[0].split('#')[0];
  if (cleanUrl.match(/pinterest\.com\/[^\/]+\/[^\/]+$/) && !cleanUrl.endsWith('/')) {
    cleanUrl += '/';
  }
  
  return cleanUrl;
}

/**
 * Expand shortened Pinterest URL (pin.it)
 * Uses fetch with redirect following
 */
export async function expandPinterestUrl(url) {
  if (!url.includes('pin.it')) {
    return cleanPinterestUrl(url);
  }
  
  console.log('   📎 Expanding shortened URL...');
  
  try {
    const response = await fetch(url, {
      method: 'HEAD',
      redirect: 'follow',
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
      }
    });
    
    if (response.url && response.url.includes('pinterest.com')) {
      const expandedUrl = cleanPinterestUrl(response.url);
      console.log(`   📎 Expanded to: ${expandedUrl}`);
      return expandedUrl;
    }
  } catch (fetchError) {
    console.log(`   ⚠️ Fetch expand failed: ${fetchError.message}`);
  }
  
  return url;
}

/**
 * ============================================================================
 * FAST SCRAPING METHOD - Using fetch + JSON parsing (no browser needed)
 * ============================================================================
 */

/**
 * Extract image URLs from Pinterest's embedded JSON data
 */
async function extractPinterestImagesFast(url, maxImages = 16) {
  console.log('   ⚡ Attempting fast scraping method (no browser)...');
  
  try {
    const response = await fetch(url, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        'Accept': 'text/html,application/xhtml+xml,application/xml;q=0.9,image/avif,image/webp,*/*;q=0.8',
        'Accept-Language': 'en-US,en;q=0.5',
      }
    });

    if (!response.ok) {
      throw new Error(`HTTP ${response.status}: ${response.statusText}`);
    }

    const html = await response.text();
    
    if (html.includes('/login') || html.includes('accounts.google.com')) {
      throw new Error('Pinterest requires login for this board');
    }

    const pwsMatch = html.match(/<script\s+id="__PWS_DATA__"\s+type="application\/json">([^<]+)<\/script>/);
    
    if (!pwsMatch || !pwsMatch[1]) {
      console.log('   ⚠️ __PWS_DATA__ not found, trying alternative patterns...');
      return extractImageUrlsFromHtml(html, maxImages);
    }

    const jsonStr = pwsMatch[1];
    const data = JSON.parse(jsonStr);
    
    const imageUrls = [];
    const seen = new Set();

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

    if (imageUrls.length < maxImages && data?.props?.initialReduxState?.boards) {
      const boards = data.props.initialReduxState.boards;
      for (const boardId in boards) {
        const board = boards[boardId];
        if (board.pins) {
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

    if (imageUrls.length < maxImages && data?.props?.relay?.responseCache) {
      const cache = data.props.relay.responseCache;
      for (const key in cache) {
        const item = cache[key];
        
        try {
          const itemData = typeof item === 'string' ? JSON.parse(item) : item;
          const pinsData = itemData?.data?.board?.pins?.edges || itemData?.data?.v3GetPinQuery?.data;
          
          if (pinsData) {
            const edges = Array.isArray(pinsData) ? pinsData : [pinsData];
            for (const edge of edges) {
              if (imageUrls.length >= maxImages) break;
              const pin = edge.node || edge;
              const imgUrl = extractBestImageUrl(pin);
              if (imgUrl && !seen.has(imgUrl)) {
                seen.add(imgUrl);
                imageUrls.push(imgUrl);
              }
            }
          }
        } catch (e) {
          // ignore parse errors for cache items
        }
      }
    }

    if (imageUrls.length === 0) {
      console.log('   ⚠️ Could not find pins in JSON structure, trying HTML extraction...');
      return extractImageUrlsFromHtml(html, maxImages);
    }

    console.log(`   ✅ Extracted ${imageUrls.length} images via fast method`);
    return imageUrls;
    
  } catch (error) {
    console.error(`   ❌ Fast scraping error: ${error.message}`);
    throw error;
  }
}

/**
 * Fallback: Extract image URLs directly from HTML source
 */
function extractImageUrlsFromHtml(html, maxImages = 16) {
  const imageUrls = [];
  const seen = new Set();
  
  const imgRegex = /https:\/\/i\.pinimg\.com\/(?:originals|736x)\/[a-f0-9\/]+\.(?:jpg|png|webp)/g;
  
  let match;
  while ((match = imgRegex.exec(html)) !== null && imageUrls.length < maxImages * 2) {
    if (!seen.has(match[0])) {
      seen.add(match[0]);
      imageUrls.push(match[0]);
    }
  }
  
  const profileImgRegex = /https:\/\/i\.pinimg\.com\/(?:75x75|150x150|200x200)/g;
  const filteredUrls = imageUrls.filter(url => !profileImgRegex.test(url));
  
  return filteredUrls.slice(0, maxImages);
}

/**
 * Helper to get the best quality image URL from a pin object
 */
function extractBestImageUrl(pin) {
  if (!pin?.images) return null;
  
  const qualityOrder = ['originals', '736x', '600x', '400x', '236x'];
  
  for (const quality of qualityOrder) {
    if (pin.images[quality]?.url) {
      return pin.images[quality].url;
    }
  }
  
  const anyKey = Object.keys(pin.images)[0];
  if (anyKey && pin.images[anyKey]?.url) {
    return pin.images[anyKey].url;
  }
  
  return null;
}

/**
 * Download image to memory buffer (Workers compatible - no disk write)
 * @param {string} imageUrl - URL to download
 * @returns {Promise<Uint8Array|null>} Image buffer or null on failure
 */
export async function downloadImageToBuffer(imageUrl) {
  try {
    const response = await fetch(imageUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      }
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    
    const arrayBuffer = await response.arrayBuffer();
    return new Uint8Array(arrayBuffer);
  } catch (error) {
    console.warn(`Failed to download ${imageUrl}: ${error.message}`);
    return null;
  }
}

/**
 * Scrape a Pinterest board and return image buffers
 * @param {string} boardUrl - Full Pinterest board URL
 * @param {number} maxImages - Maximum number of images to return
 * @returns {Promise<Object>} Result object with image buffers
 */
export async function scrapePinterestBoard(boardUrl, maxImages = 16) {
  console.log(`📌 Scraping Pinterest board: ${boardUrl}`);
  const expandedUrl = await expandPinterestUrl(boardUrl);
  
  let imageUrls = [];
  
  // Only fast scraping is supported on Workers
  try {
    imageUrls = await extractPinterestImagesFast(expandedUrl, maxImages * 2);
  } catch (error) {
    throw new Error(`Failed to scrape board: ${error.message}`);
  }
  
  if (!imageUrls || imageUrls.length === 0) {
    throw new Error('No images found on the board. The board might be private or empty.');
  }

  // Shuffle images to get a random selection
  const shuffledUrls = shuffleArray([...imageUrls]);
  const selectedUrls = shuffledUrls.slice(0, maxImages);
  
  console.log(`📥 Downloading ${selectedUrls.length} images to memory buffers...`);
  
  const imageBuffers = [];
  const downloadPromises = selectedUrls.map(async (url) => {
    try {
      const buffer = await downloadImageToBuffer(url);
      if (buffer) {
        return { buffer, url };
      }
      return null;
    } catch (err) {
      console.warn(`   ⚠️ Failed to download ${url}: ${err.message}`);
      return null;
    }
  });
  
  const results = await Promise.all(downloadPromises);
  const validResults = results.filter(r => r !== null);
  
  console.log(`✅ Successfully downloaded ${validResults.length} images to memory`);
  
  if (validResults.length === 0) {
    throw new Error('Failed to download any images from the board');
  }

  return {
    success: true,
    message: `Scraped ${validResults.length} images from board`,
    imageUrls: validResults.map(r => r.url),
    imageBuffers: validResults.map(r => r.buffer),
    boardUrl: expandedUrl,
    imagesFound: validResults.length
  };
}

export function isPinterestUrl(url) {
  try {
    const hostname = new URL(url).hostname;
    return hostname.includes('pinterest');
  } catch {
    return false;
  }
}

/**
 * Pinterest Scraper Service for MoodScout
 * Node.js implementation using Puppeteer
 */

const path = require('path');
const fs = require('fs');
const { createPage, closePage, downloadImageFetch } = require('./puppeteer-service');

// Download directory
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
 * Scrape Pinterest board images
 * @param {string} url - Pinterest board URL
 * @param {number} maxImages - Maximum number of images to download (default: 16)
 * @returns {Promise<Object>} Scraping result with board info and images
 */
async function scrapePinterestBoard(url, maxImages = 16) {
  console.log(`\n📌 Scraping Pinterest board: ${url}`);
  console.log(`   Max images: ${maxImages}`);
  
  const boardName = extractBoardName(url);
  const boardDir = path.join(DOWNLOAD_DIR, boardName);
  
  // Create directory
  if (!fs.existsSync(boardDir)) {
    fs.mkdirSync(boardDir, { recursive: true });
  }
  
  let page = null;
  const images = [];
  
  try {
    page = await createPage();
    
    // Navigate to Pinterest board
    console.log('   🌐 Loading Pinterest page...');
    await page.goto(url, { 
      waitUntil: 'networkidle2',
      timeout: 30000 
    });
    
    // Wait for images to load
    await page.waitForSelector('img', { timeout: 10000 });
    
    // Scroll to load more images
    console.log('   📜 Scrolling to load more images...');
    let previousHeight = 0;
    let scrollAttempts = 0;
    const maxScrollAttempts = 5;
    
    while (scrollAttempts < maxScrollAttempts) {
      // Get current image count
      const currentImageCount = await page.evaluate(() => {
        return document.querySelectorAll('img[src*="pinimg.com"]').length;
      });
      
      if (currentImageCount >= maxImages) {
        console.log(`   ✅ Found ${currentImageCount} images, stopping scroll`);
        break;
      }
      
      // Scroll down
      await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
      await new Promise(resolve => setTimeout(resolve, 1500));
      
      const currentHeight = await page.evaluate(() => document.body.scrollHeight);
      if (currentHeight === previousHeight) {
        scrollAttempts++;
      } else {
        scrollAttempts = 0;
        previousHeight = currentHeight;
      }
    }
    
    // Extract image URLs - ONLY from the board area (role="list" containing role="listitem")
    console.log('   🔍 Extracting image URLs from board area only...');
    const imageUrls = await page.evaluate((max) => {
      const urls = [];
      const seen = new Set();
      
      // Target only the board grid area - look for role="list" container with role="listitem" children
      const boardList = document.querySelector('div[role="list"]');
      if (!boardList) {
        console.log('Board list not found, falling back to general search');
        return urls;
      }
      
      // Get all listitem elements within the board
      const boardItems = boardList.querySelectorAll('div[role="listitem"]');
      console.log(`Found ${boardItems.length} board items`);
      
      for (const item of boardItems) {
        if (urls.length >= max) break;
        
        // Find the pin image within this board item
        const img = item.querySelector('img[src*="pinimg.com"]');
        if (!img) continue;
        
        let src = img.src;
        
        // Skip tiny thumbnails and icons
        if (src.includes('/75x/') || src.includes('/50x/') || src.includes('/30x/')) {
          continue;
        }
        
        // Get highest resolution version
        // Pinterest URL pattern: /originals/, /736x/, /564x/, /474x/, /236x/
        const originalUrl = src
          .replace(/\/\d+x\d*\//, '/originals/')
          .replace(/\/236x\//, '/originals/')
          .replace(/\/474x\//, '/originals/')
          .replace(/\/564x\//, '/originals/')
          .replace(/\/736x\//, '/originals/');
        
        // Dedupe
        if (seen.has(originalUrl)) continue;
        seen.add(originalUrl);
        
        urls.push(originalUrl);
      }
      
      return urls;
    }, maxImages);
    
    console.log(`   📷 Found ${imageUrls.length} unique image URLs`);
    
    // Download images
    console.log('   💾 Downloading images...');
    for (let i = 0; i < Math.min(imageUrls.length, maxImages); i++) {
      const imageUrl = imageUrls[i];
      const filename = `image_${String(i).padStart(3, '0')}.jpg`;
      const savePath = path.join(boardDir, filename);
      
      const success = await downloadImageFetch(imageUrl, savePath);
      
      if (success) {
        images.push({
          index: i + 1,
          filename: filename,
          path: path.join('pinterest_downloads', boardName, filename),
          url: imageUrl,
          localUrl: `/pinterest_downloads/${boardName}/${filename}`,
        });
        process.stdout.write(`\r   Downloaded: ${images.length}/${Math.min(imageUrls.length, maxImages)}`);
      }
    }
    console.log(); // New line after progress
    
    console.log(`   ✅ Successfully downloaded ${images.length} images to ${boardDir}`);
    
    return {
      success: true,
      board_name: boardName,
      board_dir: boardDir,
      total_images: images.length,
      images: images,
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
  DOWNLOAD_DIR,
};

/**
 * Puppeteer Service for MoodScout
 * Manages browser instance with automatic local/Vercel detection
 */

let browserInstance = null;

/**
 * Check if running on Vercel serverless
 */
function isVercel() {
  // Check for Vercel environment variables
  // VERCEL is '1' in Vercel environment
  return process.env.VERCEL === '1' || process.env.VERCEL === 'true' || !!process.env.AWS_LAMBDA_FUNCTION_NAME;
}

/**
 * Get or create browser instance
 * Uses puppeteer-core + @sparticuz/chromium on Vercel
 * Uses full puppeteer locally
 */
async function getBrowser() {
  if (browserInstance && browserInstance.isConnected()) {
    return browserInstance;
  }

  console.log(`🌐 Launching browser (${isVercel() ? 'Vercel/Serverless' : 'Local'} mode)...`);

  if (isVercel()) {
    try {
      // Vercel/Serverless: Use puppeteer-core with @sparticuz/chromium
      const chromium = require('@sparticuz/chromium');
      const puppeteer = require('puppeteer-core');
      
      // Configure Chromium for serverless (if method exists)
      if (typeof chromium.setGraphicsMode === 'function') {
        chromium.setGraphicsMode(false);
      }
      
      // Get executable path
      const executablePath = await chromium.executablePath();
      console.log(`   📍 Chromium executable path: ${executablePath}`);
      
      // Optional: Load custom font if needed, or other setup
      // await chromium.font('https://raw.githack.com/googlei18n/noto-emoji/master/fonts/NotoColorEmoji.ttf');

      browserInstance = await puppeteer.launch({
        args: [
          ...chromium.args,
          '--hide-scrollbars',
          '--disable-web-security',
          '--disable-dev-shm-usage',
          '--disable-accelerated-2d-canvas',
          '--no-first-run',
          '--no-zygote',
          '--single-process',
          '--disable-gpu',
          '--disable-setuid-sandbox',
          '--disable-background-timer-throttling',
          '--disable-backgrounding-occluded-windows',
          '--disable-renderer-backgrounding',
          '--disable-extensions',
          '--disable-plugins',
          '--disable-images',
        ],
        defaultViewport: chromium.defaultViewport,
        executablePath: executablePath,
        headless: chromium.headless,
        ignoreHTTPSErrors: true,
      });
      
      console.log('   ✅ Browser launched successfully on Vercel');
    } catch (error) {
      console.error('❌ Failed to launch browser on Vercel:', error);
      console.error('Error details:', error.message);
      console.error('Stack:', error.stack);
      
      // Provide a more helpful error message
      const helpfulError = new Error(
        `Browser launch failed on Vercel. This is a known issue with Chromium on serverless platforms. ` +
        `For Pinterest URLs, the fast scraping method (no browser) should be used instead. ` +
        `Original error: ${error.message}`
      );
      helpfulError.originalError = error;
      throw helpfulError;
    }
  } else {
    // Local development: Use full puppeteer
    try {
      const puppeteer = require('puppeteer');
      
      browserInstance = await puppeteer.launch({
        headless: 'new',
        args: [
          '--no-sandbox',
          '--disable-setuid-sandbox',
          '--disable-dev-shm-usage',
          '--disable-accelerated-2d-canvas',
          '--disable-gpu',
          '--window-size=1920x1080',
        ],
      });
    } catch (error) {
      console.error('❌ Failed to launch local browser. Make sure "puppeteer" is installed in devDependencies.', error);
      throw error;
    }
  }

  console.log('✅ Browser launched successfully');
  return browserInstance;
}

/**
 * Close browser instance
 */
async function closeBrowser() {
  if (browserInstance) {
    await browserInstance.close();
    browserInstance = null;
    console.log('🔒 Browser closed');
  }
}

/**
 * Create a new page with common settings
 */
async function createPage() {
  const browser = await getBrowser();
  const page = await browser.newPage();
  
  // Set user agent to avoid bot detection
  await page.setUserAgent(
    'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36'
  );
  
  // Set viewport
  await page.setViewport({ width: 1920, height: 1080 });
  
  // Set default timeout
  page.setDefaultTimeout(30000);
  page.setDefaultNavigationTimeout(30000);
  
  return page;
}

/**
 * Safe page close
 */
async function closePage(page) {
  try {
    if (page && !page.isClosed()) {
      await page.close();
    }
  } catch (error) {
    console.warn('Warning closing page:', error.message);
  }
}

/**
 * Download image from URL to local file
 */
async function downloadImage(page, imageUrl, savePath) {
  const fs = require('fs');
  const path = require('path');
  
  try {
    // Ensure directory exists
    const dir = path.dirname(savePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    // Download using page context to handle cookies/auth
    const response = await page.goto(imageUrl, { waitUntil: 'networkidle0', timeout: 15000 });
    const buffer = await response.buffer();
    
    fs.writeFileSync(savePath, buffer);
    return true;
  } catch (error) {
    console.warn(`Failed to download ${imageUrl}: ${error.message}`);
    return false;
  }
}

/**
 * Download image using fetch (faster for direct URLs)
 * Saves to disk - for local development
 */
async function downloadImageFetch(imageUrl, savePath) {
  const fs = require('fs');
  const path = require('path');
  const fetch = require('node-fetch');
  
  try {
    // Ensure directory exists
    const dir = path.dirname(savePath);
    if (!fs.existsSync(dir)) {
      fs.mkdirSync(dir, { recursive: true });
    }
    
    const response = await fetch(imageUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
      timeout: 15000,
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    
    const buffer = await response.buffer();
    fs.writeFileSync(savePath, buffer);
    return true;
  } catch (error) {
    console.warn(`Failed to download ${imageUrl}: ${error.message}`);
    return false;
  }
}

/**
 * Download image to memory buffer (Vercel compatible - no disk write)
 * @param {string} imageUrl - URL to download
 * @returns {Promise<Buffer|null>} Image buffer or null on failure
 */
async function downloadImageToBuffer(imageUrl) {
  const fetch = require('node-fetch');
  
  try {
    const response = await fetch(imageUrl, {
      headers: {
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
      },
      timeout: 15000,
    });
    
    if (!response.ok) {
      throw new Error(`HTTP ${response.status}`);
    }
    
    const buffer = await response.buffer();
    return buffer;
  } catch (error) {
    console.warn(`Failed to download ${imageUrl}: ${error.message}`);
    return null;
  }
}

/**
 * Shuffle array using Fisher-Yates algorithm
 */
function shuffleArray(array) {
  const shuffled = [...array];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  return shuffled;
}

module.exports = {
  getBrowser,
  closeBrowser,
  createPage,
  closePage,
  downloadImage,
  downloadImageFetch,
  downloadImageToBuffer,
  shuffleArray,
  isVercel,
};

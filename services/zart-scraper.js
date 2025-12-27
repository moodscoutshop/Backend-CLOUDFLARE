/**
 * ZART Shop Scraper Service for MoodScout
 * Node.js implementation using Puppeteer
 * Extracts proper product names, descriptions, prices, and images
 */

const { createPage, closePage } = require('./puppeteer-service');

const ZART_BASE_URL = 'https://www.shopzart.com';
const ZART_SEARCH_URL = 'https://www.shopzart.com/search';

/**
 * Search ZART shop with keywords and scrape products
 * @param {string} query - Search query (can be comma-separated keywords)
 * @param {number} maxProducts - Maximum number of products to return
 * @returns {Promise<Array>} Array of product objects
 */
async function searchZart(query, maxProducts = 6) {
  console.log(`\n🛍️ Searching ZART for: "${query}"`);
  console.log(`   Max products: ${maxProducts}`);
  
  let page = null;
  const products = [];
  
  try {
    page = await createPage();
    
    // Build search URL
    const searchUrl = `${ZART_SEARCH_URL}?q=${encodeURIComponent(query)}&options%5Bprefix%5D=last`;
    console.log(`   🔗 URL: ${searchUrl}`);
    
    // Navigate to search page
    await page.goto(searchUrl, { 
      waitUntil: 'networkidle2',
      timeout: 30000 
    });
    
    // Wait for products to load
    await page.waitForSelector('.card-wrapper, .product-card, [class*="product"]', { timeout: 10000 })
      .catch(() => console.log('   ⚠️ Product selector timeout, checking page content...'));
    
    // Additional wait for Shopify to render
    await new Promise(resolve => setTimeout(resolve, 2000));
    
    // Extract products from the page
    console.log('   🔍 Extracting product data...');
    
    const extractedProducts = await page.evaluate((baseUrl, max) => {
      const products = [];
      
      // Try multiple selectors for Shopify themes
      const productSelectors = [
        '.card-wrapper',
        '.product-card',
        '.grid__item .card',
        '[class*="product-grid"] > *',
        '.collection-product-card',
        'li.grid__item',
      ];
      
      let productElements = [];
      for (const selector of productSelectors) {
        const elements = document.querySelectorAll(selector);
        if (elements.length > 0) {
          productElements = elements;
          console.log(`Found ${elements.length} products with selector: ${selector}`);
          break;
        }
      }
      
      // Fallback: find all product links
      if (productElements.length === 0) {
        const links = document.querySelectorAll('a[href*="/products/"]');
        const seen = new Set();
        for (const link of links) {
          const card = link.closest('.card, .product-card, .grid__item, li');
          if (card && !seen.has(card)) {
            seen.add(card);
            productElements.push(card);
          }
        }
      }
      
      for (const element of productElements) {
        if (products.length >= max) break;
        
        try {
          // Extract product URL
          const linkEl = element.querySelector('a[href*="/products/"]');
          if (!linkEl) continue;
          
          const productUrl = linkEl.href.startsWith('http') 
            ? linkEl.href 
            : baseUrl + linkEl.getAttribute('href');
          
          // Extract product name - try multiple selectors
          let name = '';
          const nameSelectors = [
            '.card__heading a',
            '.card__heading',
            '.product-card__title',
            '.card-information__text',
            '.card__content .h5',
            'h3 a',
            'h2 a',
            '.title a',
            '[class*="title"]',
            '.product-title',
          ];
          
          for (const selector of nameSelectors) {
            const nameEl = element.querySelector(selector);
            if (nameEl && nameEl.textContent.trim()) {
              name = nameEl.textContent.trim();
              break;
            }
          }
          
          // Fallback: use link text or product URL slug
          if (!name) {
            name = linkEl.textContent.trim();
          }
          if (!name) {
            const slug = productUrl.split('/products/')[1]?.split('?')[0] || '';
            name = slug.replace(/-/g, ' ').replace(/\b\w/g, l => l.toUpperCase());
          }
          
          // Extract price - try multiple selectors
          let price = '';
          const priceSelectors = [
            '.price-item--regular',
            '.price-item--sale',
            '.price',
            '[class*="price"]',
            '.money',
            'span.price',
          ];
          
          for (const selector of priceSelectors) {
            const priceEl = element.querySelector(selector);
            if (priceEl && priceEl.textContent.trim()) {
              const priceText = priceEl.textContent.trim();
              // Extract price format
              const priceMatch = priceText.match(/[\$£€][\d,.]+/);
              if (priceMatch) {
                price = priceMatch[0];
                break;
              }
            }
          }
          
          // Extract image URL - try multiple approaches
          let image = '';
          const imgSelectors = [
            '.card__media img',
            '.media img',
            '.product-card__image img',
            '.card__inner img',
            'img.motion-reduce',
            'img[srcset]',
            'img'
          ];
          
          for (const imgSelector of imgSelectors) {
            const imgEl = element.querySelector(imgSelector);
            if (imgEl) {
              // Try srcset first (usually has higher quality URLs)
              const srcset = imgEl.getAttribute('srcset');
              if (srcset) {
                // Parse srcset and get the largest image
                const srcsetParts = srcset.split(',').map(s => s.trim());
                const lastPart = srcsetParts[srcsetParts.length - 1];
                const srcMatch = lastPart.match(/^(\S+)/);
                if (srcMatch) {
                  image = srcMatch[1];
                }
              }
              
              // Fallback to src or data-src
              if (!image) {
                image = imgEl.src || imgEl.dataset.src || imgEl.getAttribute('data-srcset')?.split(',')[0]?.trim()?.split(' ')[0] || '';
              }
              
              if (image) break;
            }
          }
          
          // Ensure full URL and use https
          if (image) {
            if (image.startsWith('//')) {
              image = 'https:' + image;
            } else if (image.startsWith('/')) {
              image = baseUrl + image;
            }
            // Remove any size restrictions to get full image
            image = image.replace(/\?.*$/, '');
          }
          
          // Extract description (if available on card)
          let description = '';
          const descSelectors = [
            '.card__content p',
            '.product-card__description',
            '[class*="description"]',
          ];
          
          for (const selector of descSelectors) {
            const descEl = element.querySelector(selector);
            if (descEl && descEl.textContent.trim()) {
              description = descEl.textContent.trim().substring(0, 200);
              break;
            }
          }
          
          // Only add if we have valid data
          if (name && name !== 'Filter' && productUrl) {
            products.push({
              name,
              url: productUrl,
              image,
              price: price || 'Price not available',
              description,
            });
          }
          
        } catch (err) {
          console.error('Error extracting product:', err);
        }
      }
      
      return products;
    }, ZART_BASE_URL, maxProducts);
    
    console.log(`   ✅ Extracted ${extractedProducts.length} products`);
    
    // Debug: log product names
    extractedProducts.forEach((p, i) => {
      console.log(`   ${i + 1}. ${p.name.substring(0, 50)}... - ${p.price}`);
    });
    
    return extractedProducts;
    
  } catch (error) {
    console.error(`   ❌ ZART search error: ${error.message}`);
    return [];
    
  } finally {
    await closePage(page);
  }
}

/**
 * Search ZART with combined keywords (single search optimization)
 * @param {string[]} keywords - Array of keywords to combine
 * @param {number} minProducts - Minimum number of products to return
 * @returns {Promise<Array>} Array of product objects with search_query field
 */
async function searchZartCombined(keywords, minProducts = 4) {
  // Combine keywords into single query
  const combinedQuery = keywords.join(', ');
  const productCount = Math.max(keywords.length, minProducts);
  
  console.log(`\n🔍 Combined ZART search:`);
  console.log(`   Keywords: ${keywords.join(', ')}`);
  console.log(`   Target products: ${productCount}`);
  
  const products = await searchZart(combinedQuery, productCount);
  
  // Add search_query field (the combined query used)
  return products.map(product => ({
    ...product,
    search_query: combinedQuery,
  }));
}

/**
 * Get product details from product page (for richer descriptions)
 * @param {string} productUrl - Full product URL
 * @returns {Promise<Object>} Product details
 */
async function getProductDetails(productUrl) {
  let page = null;
  
  try {
    page = await createPage();
    await page.goto(productUrl, { waitUntil: 'networkidle2', timeout: 20000 });
    
    const details = await page.evaluate(() => {
      // Extract full description
      const descEl = document.querySelector('.product__description, [class*="product-description"], .rte');
      const description = descEl ? descEl.textContent.trim().substring(0, 500) : '';
      
      // Extract all images
      const images = [];
      document.querySelectorAll('.product__media img, .product-gallery img').forEach(img => {
        const src = img.src || img.dataset.src;
        if (src && !images.includes(src)) {
          images.push(src);
        }
      });
      
      // Extract tags/categories
      const tags = [];
      document.querySelectorAll('.product__tags a, [class*="tag"]').forEach(tag => {
        tags.push(tag.textContent.trim());
      });
      
      return { description, images, tags };
    });
    
    return details;
    
  } catch (error) {
    console.error(`Error getting product details: ${error.message}`);
    return { description: '', images: [], tags: [] };
    
  } finally {
    await closePage(page);
  }
}

module.exports = {
  searchZart,
  searchZartCombined,
  getProductDetails,
  ZART_BASE_URL,
};

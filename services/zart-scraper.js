/**
 * ZART Shop Scraper Service for MoodScout
 * Node.js implementation using Puppeteer
 * Extracts proper product names, descriptions, prices, and images
 * Includes multi-search fallback for better results
 */

const { createPage, closePage } = require('./puppeteer-service');

const ZART_BASE_URL = 'https://www.shopzart.com';
const ZART_SEARCH_URL = 'https://www.shopzart.com/search';

// Placeholder image for products without images
const NO_IMAGE_PLACEHOLDER = 'https://www.freeiconspng.com/uploads/no-image-icon-6.png';

/**
 * Normalize product URL by removing query parameters for duplicate detection
 * @param {string} url - Product URL
 * @returns {string} Normalized URL without query params
 */
function normalizeProductUrl(url) {
  try {
    const urlObj = new URL(url);
    return `${urlObj.origin}${urlObj.pathname}`;
  } catch {
    // Fallback: just strip everything after ?
    return url.split('?')[0];
  }
}

/**
 * Check if a product is a duplicate based on normalized URL or name
 * @param {Object} product - Product to check
 * @param {Set} seenUrls - Set of normalized URLs already seen
 * @param {Set} seenNames - Set of product names already seen
 * @returns {boolean} True if duplicate
 */
function isDuplicateProduct(product, seenUrls, seenNames) {
  const normalizedUrl = normalizeProductUrl(product.url);
  const normalizedName = product.name?.toLowerCase().trim();
  
  return seenUrls.has(normalizedUrl) || seenNames.has(normalizedName);
}

/**
 * Add product to seen sets for duplicate tracking
 * @param {Object} product - Product to track
 * @param {Set} seenUrls - Set of normalized URLs
 * @param {Set} seenNames - Set of product names
 */
function trackProduct(product, seenUrls, seenNames) {
  seenUrls.add(normalizeProductUrl(product.url));
  if (product.name) {
    seenNames.add(product.name.toLowerCase().trim());
  }
}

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
          if (image && image.trim() !== '') {
            if (image.startsWith('//')) {
              image = 'https:' + image;
            } else if (image.startsWith('/')) {
              image = baseUrl + image;
            }
            // Remove any size restrictions to get full image
            image = image.replace(/\?.*$/, '');
          } else {
            // No image found - mark for placeholder
            image = '';
          }
          
          // Use placeholder if no image found
          if (!image) {
            image = 'PLACEHOLDER'; // Will be replaced with actual placeholder URL in JS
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
    
    // Replace missing images with placeholder URL (check for empty strings too)
    const productsWithPlaceholder = extractedProducts.map(p => ({
      ...p,
      image: (!p.image || p.image === 'PLACEHOLDER' || p.image.trim() === '') ? NO_IMAGE_PLACEHOLDER : p.image,
    }));
    
    // Debug: log product names
    productsWithPlaceholder.forEach((p, i) => {
      console.log(`   ${i + 1}. ${p.name.substring(0, 50)}... - ${p.price}`);
    });
    
    return productsWithPlaceholder;
    
  } catch (error) {
    console.error(`   ❌ ZART search error: ${error.message}`);
    return [];
    
  } finally {
    await closePage(page);
  }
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
    await page.goto(productUrl, { waitUntil: 'domcontentloaded', timeout: 20000 });
    
    // Wait for content to load
    await new Promise(resolve => setTimeout(resolve, 1000));
    
    const details = await page.evaluate(() => {
      // Extract full description - use the specific ZART element
      let description = '';
      
      // Primary selector: ZART's product feature description
      const zartDescEl = document.querySelector('.yv-product-feature-tab-content, #yv-product-feature-description .yv-product-feature-tab-content');
      if (zartDescEl) {
        // Get text content, clean it up
        description = zartDescEl.innerText.trim();
      }
      
      // Fallback selectors
      if (!description) {
        const fallbackSelectors = [
          '.product__description',
          '[class*="product-description"]',
          '.rte',
          '.product-single__description',
          '.product__info-content',
        ];
        
        for (const selector of fallbackSelectors) {
          const el = document.querySelector(selector);
          if (el && el.textContent.trim()) {
            description = el.textContent.trim();
            break;
          }
        }
      }
      
      // Limit description length
      if (description.length > 500) {
        description = description.substring(0, 500) + '...';
      }
      
      // Extract main product image
      let mainImage = '';
      const imageSelectors = [
        '.product__media img',
        '.product-gallery img',
        '.product-single__photo img',
        '.product__main-photos img',
        'img.product-featured-image',
      ];
      
      for (const selector of imageSelectors) {
        const imgEl = document.querySelector(selector);
        if (imgEl) {
          mainImage = imgEl.src || imgEl.dataset.src || '';
          if (mainImage) break;
        }
      }
      
      // Extract tags/categories
      const tags = [];
      document.querySelectorAll('.product__tags a, [class*="tag"]').forEach(tag => {
        const text = tag.textContent.trim();
        if (text && !tags.includes(text)) {
          tags.push(text);
        }
      });
      
      return { description, mainImage, tags };
    });
    
    return details;
    
  } catch (error) {
    console.error(`   ⚠️ Error getting product details: ${error.message}`);
    return { description: '', mainImage: '', tags: [] };
    
  } finally {
    await closePage(page);
  }
}

/**
 * Enrich products with descriptions from their product pages
 * @param {Array} products - Array of product objects
 * @returns {Promise<Array>} Products with enriched descriptions
 */
async function enrichProductsWithDescriptions(products) {
  console.log(`\n📝 Enriching ${products.length} products with descriptions...`);
  
  const enrichedProducts = [];
  
  for (const product of products) {
    // Only fetch description if not already available
    if (!product.description || product.description.length < 20) {
      console.log(`   Fetching description for: ${product.name?.substring(0, 40)}...`);
      const details = await getProductDetails(product.url);
      
      enrichedProducts.push({
        ...product,
        description: details.description || product.description || '',
        image: product.image || details.mainImage || NO_IMAGE_PLACEHOLDER,
      });
    } else {
      enrichedProducts.push({
        ...product,
        image: product.image || NO_IMAGE_PLACEHOLDER,
      });
    }
  }
  
  return enrichedProducts;
}

/**
 * Search ZART with batched keywords (fallback when combined search returns no results)
 * Each batch contains 2 keywords, get top 2 results per batch, avoid duplicates
 * @param {string[]} keywords - Array of keywords to search
 * @returns {Promise<Array>} Array of unique products
 */
async function searchZartBatched(keywords) {
  console.log(`\n🔄 Batched ZART search with ${keywords.length} keywords`);
  
  const allProducts = [];
  const seenUrls = new Set();  // Tracks normalized URLs across batches (not within)
  const seenNames = new Set(); // Tracks product names across batches (not within)
  
  // Create batches of up to 4 keywords each, with smaller remainder batch FIRST
  // This optimizes fetching: smaller batch first = less buffer needed for later batches
  const batches = [];
  const remainder = keywords.length % 4;
  
  // If there's a remainder, create the smaller batch first from the beginning
  if (remainder > 0) {
    batches.push(keywords.slice(0, remainder));
  }
  
  // Then create full batches of 4 from the remaining keywords
  for (let i = remainder; i < keywords.length; i += 4) {
    batches.push(keywords.slice(i, i + 4));
  }
  
  console.log(`   Created ${batches.length} batches (smaller first): ${batches.map(b => `[${b.join(', ')}]`).join(', ')}`);
  
  // Track cumulative count of products fetched from previous batches (for duplicate buffer)
  let previousBatchesTotal = 0;
  
  for (const batchKeywords of batches) {
    const batchQuery = batchKeywords.join(', ');
    const batchLength = batchKeywords.length;
    
    // Fetch batchLength + previousBatchesTotal to have enough products after filtering duplicates
    const fetchCount = batchLength + previousBatchesTotal;
    
    console.log(`\n   🔍 Searching batch (${batchLength} keywords): "${batchQuery}"`);
    console.log(`      Fetching ${fetchCount} products (${batchLength} needed + ${previousBatchesTotal} buffer for duplicates)`);
    
    const batchProducts = await searchZart(batchQuery, fetchCount);
    
    // Add products from this batch, only checking for cross-batch duplicates
    // Store up to batchLength unique products from this batch
    let addedFromBatch = 0;
    for (const product of batchProducts) {
      if (addedFromBatch >= batchLength) break; // Only store up to batchLength products
      
      // Check for duplicates only against products from PREVIOUS batches
      if (!isDuplicateProduct(product, seenUrls, seenNames)) {
        allProducts.push({
          ...product,
          search_query: batchQuery,
        });
        addedFromBatch++;
        console.log(`   ✅ Added: ${product.name?.substring(0, 40)}...`);
      } else {
        console.log(`   ⏭️ Skipped cross-batch duplicate: ${product.name?.substring(0, 40)}...`);
      }
    }
    
    // Track all products from this batch AFTER processing (for next batch comparison)
    for (const product of batchProducts) {
      trackProduct(product, seenUrls, seenNames);
    }
    
    // Update cumulative count for next batch's buffer calculation
    previousBatchesTotal += batchLength;
    
    if (addedFromBatch === 0) {
      console.log(`   ⚠️ No new unique products from this batch`);
    } else {
      console.log(`   📊 Added ${addedFromBatch}/${batchLength} unique product(s) from this batch`);
    }
  }
  
  console.log(`\n   📦 Total unique products from batched search: ${allProducts.length}`);
  return allProducts;
}

/**
 * Search ZART with combined keywords, with fallback to batched search
 * @param {string[]} keywords - Array of keywords to combine
 * @param {number} minProducts - Minimum number of products to return
 * @returns {Promise<Array>} Array of product objects with search_query field
 */
async function searchZartCombined(keywords, minProducts = 4) {
  const productCount = Math.max(keywords.length, minProducts);
  
  console.log(`\n🔍 ZART Search Strategy:`);
  console.log(`   Keywords (${keywords.length}): ${keywords.join(', ')}`);
  console.log(`   Target products: ${productCount}`);
  
  let products = [];
  
  // FIRST: Check keywords length to decide strategy (no search call before this check)
  // If more than 5 keywords, go directly to batched search for better variety
  if (keywords.length > 5) {
    console.log(`\n📋 Keywords > 5: Using batched multi-search strategy directly`);
    products = await searchZartBatched(keywords);
  } else {
    // For 5 or fewer keywords, use combined search
    const combinedQuery = keywords.join(' ');
    console.log(`\n🔗 Keywords ≤ 5: Using combined search`);
    
    products = await searchZart(combinedQuery, productCount);
    
    // Add combinedQuery as search_query for products from combined search
    products = products.map(p => ({ ...p, search_query: p.search_query || combinedQuery }));
  }
  
  // Final deduplication pass to ensure no duplicates in final output
  const finalProducts = [];
  const finalSeenUrls = new Set();
  const finalSeenNames = new Set();
  
  for (const product of products) {
    if (!isDuplicateProduct(product, finalSeenUrls, finalSeenNames)) {
      trackProduct(product, finalSeenUrls, finalSeenNames);
      finalProducts.push(product);
    } else {
      console.log(`   🔄 Final dedup removed: ${product.name?.substring(0, 40)}...`);
    }
  }
  
  console.log(`\n✅ Final unique products: ${finalProducts.length}`);
  return finalProducts;
}

module.exports = {
  searchZart,
  searchZartCombined,
  searchZartBatched,
  getProductDetails,
  enrichProductsWithDescriptions,
  normalizeProductUrl,
  isDuplicateProduct,
  ZART_BASE_URL,
  NO_IMAGE_PLACEHOLDER,
};

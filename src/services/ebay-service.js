/**
 * eBay Browse API Service for MoodScout — Cloudflare Workers Edition
 * Uses eBay Browse API (RESTful) for product search
 * Supports both Sandbox and Production environments
 */

// eBay API Configuration
const EBAY_SANDBOX_API_URL = 'https://api.sandbox.ebay.com';
const EBAY_PRODUCTION_API_URL = 'https://api.ebay.com';

// Placeholder image for products without images
const NO_IMAGE_PLACEHOLDER = 'https://www.freeiconspng.com/uploads/no-image-icon-6.png';

// Get environment-specific base URL
function getApiBaseUrl(env) {
  const isSandbox = String(env?.EBAY_SANDBOX) === 'true';
  return isSandbox ? EBAY_SANDBOX_API_URL : EBAY_PRODUCTION_API_URL;
}

// Get environment-specific OAuth URL
function getOAuthUrl(env) {
  const isSandbox = String(env?.EBAY_SANDBOX) === 'true';
  return isSandbox 
    ? 'https://api.sandbox.ebay.com/identity/v1/oauth2/token'
    : 'https://api.ebay.com/identity/v1/oauth2/token';
}

// Token cache (Note: in Workers, globals persist per isolate but can be reset anytime)
let accessToken = null;
let tokenExpiry = null;

/**
 * Get eBay OAuth2 Access Token (Client Credentials Grant)
 * Required for Browse API calls
 * @param {object} env - Cloudflare Worker env
 * @returns {Promise<string>} Access token
 */
async function getAccessToken(env) {
  // Return cached token if still valid (with 5 min buffer)
  if (accessToken && tokenExpiry && Date.now() < tokenExpiry - 300000) {
    return accessToken;
  }

  const appId = env?.EBAY_APP_ID;
  const certId = env?.EBAY_CERT_ID;

  if (!appId || !certId) {
    throw new Error('eBay API credentials not configured. Please set EBAY_APP_ID and EBAY_CERT_ID');
  }

  const credentials = btoa(`${appId}:${certId}`);
  const authUrl = getOAuthUrl(env);

  try {
    const response = await fetch(authUrl, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': `Basic ${credentials}`
      },
      body: 'grant_type=client_credentials&scope=https://api.ebay.com/oauth/api_scope'
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('eBay Auth Error Response:', errorText);
      throw new Error(`eBay auth failed: ${response.status} ${response.statusText}`);
    }

    const data = await response.json();
    
    // Cache the token
    accessToken = data.access_token;
    tokenExpiry = Date.now() + (data.expires_in * 1000);
    
    console.log('✅ Obtained new eBay access token');
    return accessToken;
  } catch (error) {
    console.error('❌ Error getting eBay access token:', error);
    throw error;
  }
}

/**
 * Parse AI analysis into a robust, fallback-friendly search query
 */
function buildSearchQuery(analysis) {
  if (!analysis) return 'home decor';

  // Extract core keywords
  let keywords = [];
  
  if (Array.isArray(analysis.contents) && analysis.contents.length > 0) {
    keywords = [...analysis.contents];
  }

  // Ensure we have something to search for
  if (keywords.length === 0) {
    if (analysis.category) keywords.push(analysis.category);
    if (analysis.theme) keywords.push(analysis.theme);
  }
  
  if (keywords.length === 0) return 'home decor';

  return keywords.join(' ');
}

/**
 * Perform actual eBay search for specific keywords
 */
async function performEbaySearch(query, limit = 5, categoryId = null, env = {}) {
  const token = await getAccessToken(env);
  const baseUrl = getApiBaseUrl(env);
  
  // Construct search URL
  let searchUrl = `${baseUrl}/buy/browse/v1/item_summary/search?q=${encodeURIComponent(query)}&limit=${limit}`;
  
  // Add category filter if provided
  if (categoryId) {
    searchUrl += `&category_ids=${categoryId}`;
  }
  
  // Add eBay Partner Network (EPN) affiliate tracking if campaign ID is configured
  if (env?.EBAY_CAMPAIGN_ID) {
    searchUrl += `&epn_reference_id=${env.EBAY_CAMPAIGN_ID}`;
  }

  // Fetch from eBay
  const response = await fetch(searchUrl, {
    headers: {
      'Authorization': `Bearer ${token}`,
      'X-EBAY-C-ENDUSERCTX': 'affiliateCampaignId=' + (env?.EBAY_CAMPAIGN_ID || ''),
      'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
      'Content-Language': 'en-US'
    }
  });

  if (!response.ok) {
    const errorText = await response.text();
    throw new Error(`eBay API error: ${response.status} ${errorText}`);
  }

  return await response.json();
}

/**
 * Map eBay API response to standard product format
 */
function mapEbayProduct(item) {
  // Ensure we have an image
  const imageUrl = item.image?.imageUrl || item.thumbnailImages?.[0]?.imageUrl || NO_IMAGE_PLACEHOLDER;
  
  // Format price
  let priceStr = 'Price unavailable';
  if (item.price) {
    priceStr = `${item.price.currency === 'USD' ? '$' : item.price.currency + ' '}${item.price.value}`;
  }
  
  // Strip tracking params from itemAffiliateWebUrl if present, to keep it clean
  // (We'll rely on the X-EBAY-C-ENDUSERCTX header for tracking, or append later)
  let cleanUrl = item.itemAffiliateWebUrl || item.itemWebUrl || '';
  
  return {
    id: item.itemId,
    title: item.title,
    description: item.shortDescription || item.title, // Use title as fallback description
    price: priceStr,
    rawPrice: item.price?.value ? parseFloat(item.price.value) : 0,
    currency: item.price?.currency || 'USD',
    imageUrl: imageUrl,
    url: cleanUrl,
    source: 'ebay',
    condition: item.condition || 'Unknown',
    seller: item.seller?.username || 'Unknown seller',
    shipping: item.shippingOptions?.[0]?.shippingCost?.value === '0.00' ? 'Free shipping' : 'Calculated shipping',
    categories: item.categories?.map(c => c.categoryName) || [],
    categoryIds: item.categories?.map(c => c.categoryId) || []
  };
}

/**
 * Search eBay for products matching AI analysis
 * Strategy: Do one broad search with all keywords
 * 
 * @param {Object} analysis - AI analysis result
 * @param {number} totalProducts - Maximum products to return (default 12)
 * @param {object} env - Cloudflare Worker env bindings
 * @returns {Promise<Array>} Array of mapped products
 */
export async function searchProducts(analysis, totalProducts = 12, env = {}) {
  try {
    const query = buildSearchQuery(analysis);
    console.log(`🔍 eBay Search Query: "${query}"`);
    
    const data = await performEbaySearch(query, totalProducts, null, env);
    
    if (!data.itemSummaries || data.itemSummaries.length === 0) {
      console.log('⚠️ No products found for query.');
      return [];
    }

    const mappedProducts = data.itemSummaries.map(mapEbayProduct);
    console.log(`✅ eBay search returned ${mappedProducts.length} products`);
    
    return mappedProducts;

  } catch (error) {
    console.error('❌ eBay search failed:', error.message);
    return [];
  }
}

/**
 * Perform a specific targeted search on eBay
 * Useful for single-item fallback searches
 * 
 * @param {string} keyword - Search term
 * @param {number} limit - Number of results to return
 * @param {object} env - Cloudflare Worker env bindings
 * @returns {Promise<Array>} Array of mapped products
 */
export async function targetedSearch(keyword, limit = 5, env = {}) {
  try {
    console.log(`🎯 eBay Targeted Search: "${keyword}"`);
    
    const data = await performEbaySearch(keyword, limit, null, env);
    
    if (!data.itemSummaries || data.itemSummaries.length === 0) {
      return [];
    }

    return data.itemSummaries.map(mapEbayProduct);
  } catch (error) {
    console.error(`❌ Targeted search failed for "${keyword}":`, error.message);
    return [];
  }
}

/**
 * Create deep-link items suitable for Shopify/MoodScout integration
 * Format matches exactly what the frontend expects
 * 
 * @param {Array} products - Mapped products from searchProducts/targetedSearch
 * @returns {Array} Deep-link formatted products
 */
export function formatAsDeepLinkItems(products) {
  if (!products || !Array.isArray(products)) return [];
  
  return products.map(p => ({
    id: p.id,
    name: p.title,
    description: p.description,
    price: p.rawPrice,
    currency: p.currency,
    url: p.url,
    imageUrl: p.imageUrl,
    source: p.source,
    score: p.matchScore || 0,
    tags: p.categories || [],
    brand: p.seller // Using seller as brand for eBay items
  }));
}

/**
 * Score a product against an AI analysis
 * @param {Object} product - Mapped eBay product
 * @param {Object} analysis - AI analysis
 * @returns {number} Score from 0 to 100
 */
export function scoreEbayProduct(product, analysis) {
  if (!product || !analysis) return 0;
  
  let score = 0;
  let matches = 0;
  const title = (product.title || '').toLowerCase();
  const desc = (product.description || '').toLowerCase();
  
  // Create searchable text
  const searchText = `${title} ${desc}`;
  
  // 1. Check contents/keywords (Highest weight)
  if (analysis.contents && analysis.contents.length > 0) {
    for (const keyword of analysis.contents) {
      const lowerKeyword = keyword.toLowerCase();
      // Exact match in title gets highest points
      if (title.includes(lowerKeyword)) {
        score += 30;
        matches++;
      } 
      // Match in description gets medium points
      else if (desc.includes(lowerKeyword)) {
        score += 15;
        matches++;
      }
      
      // Partial word matches (if keyword has multiple words)
      const words = lowerKeyword.split(' ');
      if (words.length > 1) {
        let wordMatches = 0;
        for (const word of words) {
          if (word.length > 3 && searchText.includes(word)) {
            wordMatches++;
          }
        }
        
        if (wordMatches > 0 && wordMatches < words.length) {
          score += 5 * wordMatches;
        }
      }
    }
  }
  
  // 2. Check colors
  if (analysis.color_palette && analysis.color_palette.length > 0) {
    for (const color of analysis.color_palette) {
      if (searchText.includes(color.toLowerCase())) {
        score += 10;
        matches++;
        break; // Only give points for one color match to prevent color stuffing
      }
    }
  }
  
  // 3. Check theme/category
  if (analysis.theme && searchText.includes(analysis.theme.toLowerCase())) {
    score += 15;
    matches++;
  }
  
  if (analysis.category && searchText.includes(analysis.category.toLowerCase())) {
    score += 10;
    matches++;
  }
  
  // Bonus: If it matched multiple different criteria
  if (matches > 2) score += 10;
  if (matches > 4) score += 10;
  
  // Ensure score is between 0 and 100
  return Math.min(Math.max(score, 10), 99);
}

/**
 * Filter and sort eBay products based on relevance to AI analysis
 * 
 * @param {Array} products - Products from eBay
 * @param {Object} analysis - AI analysis
 * @param {number} threshold - Minimum score to include (0-100)
 * @returns {Array} Scored and sorted products
 */
export function rankEbayProducts(products, analysis, threshold = 20) {
  if (!products || products.length === 0) return [];
  
  const scoredProducts = products.map(product => {
    const score = scoreEbayProduct(product, analysis);
    return {
      ...product,
      matchScore: score,
      // Add fake visual cues for frontend UI compatibility
      matchReason: `Matched ${Math.floor(score/20)} visual elements`
    };
  });
  
  // Filter and sort by score descending
  return scoredProducts
    .filter(p => p.matchScore >= threshold)
    .sort((a, b) => b.matchScore - a.matchScore);
}

/**
 * Complete pipeline: Search eBay -> Score -> Rank -> Format
 * 
 * @param {Object} analysis - AI analysis from Gemini
 * @param {number} limit - Max products to return
 * @param {object} env - Cloudflare Worker env bindings
 * @returns {Promise<Array>} Ranked and formatted products
 */
export async function getRankedEbayProducts(analysis, limit = 10, env = {}) {
  // Get raw products
  const rawProducts = await searchProducts(analysis, limit * 2, env);
  
  // Rank them against the analysis
  const rankedProducts = rankEbayProducts(rawProducts, analysis, 15);
  
  // Take top N
  const topProducts = rankedProducts.slice(0, limit);
  
  // Format for frontend
  return formatAsDeepLinkItems(topProducts);
}

// Extracted from server.js
export async function searchProductsHybridByKeywords({
  shop,
  keywords,
  productsPerKeyword = 4,
  keywordOffsetMap = {},
}) {
  const normalizedKeywords = normalizeSearchKeywords(keywords);
  const perKeywordLimit = Number.isFinite(Number(productsPerKeyword))
    ? Math.max(1, Number(productsPerKeyword))
    : 4;

  if (normalizedKeywords.length === 0) {
    return { success: false, total: 0, products: [], error: 'No keywords provided' };
  }

  const normalizedShop = String(shop || '').trim().toLowerCase();
  const canUseDb = isShopifyDbSearchEnabled() && !!normalizedShop;

  // Keep the existing eBay pipeline unchanged whenever DB mode is off.
  if (!canUseDb) {
    return searchEbayWithKeywords(normalizedKeywords, perKeywordLimit);
  }

  const allProducts = [];
  const seenIds = new Set();
  const keywordResults = {};

  for (const keyword of normalizedKeywords) {
    const offset = getKeywordOffset(keywordOffsetMap, keyword);
    let dbResults = [];

    try {
      dbResults = await searchProductsFromDB({
        shop: normalizedShop,
        keywords: [keyword],
        limit: perKeywordLimit,
        offset,
      });
    } catch (error) {
      console.warn(`[Search] DB search failed for "${keyword}": ${error.message}`);
      dbResults = [];
    }

    let keywordProducts = dbResults.map((product) => ({
      ...product,
      search_query: product.search_query || keyword,
    }));

    if (dbResults.length > 0) {
      console.log('[Search] Using DB results', {
        keyword,
        count: dbResults.length,
        offset,
      });
    }

    const fallbackNeeded = dbResults.length < perKeywordLimit;
    if (fallbackNeeded) {
      console.log('[Search] Falling back to original pipeline', {
        keyword,
        reason: dbResults.length === 0 ? 'empty_db' : 'insufficient_db',
        dbCount: dbResults.length,
        requested: perKeywordLimit,
      });

      const fallbackLimit = perKeywordLimit - dbResults.length;
      if (fallbackLimit > 0) {
        const fallbackResult = await searchEbay(keyword, fallbackLimit);
        if (fallbackResult.success) {
          const existingKeywordKeys = new Set(
            keywordProducts
              .map((product) => product.id || product.url)
              .filter(Boolean),
          );

          for (const product of (fallbackResult.products || [])) {
            const productKey = product.id || product.url;
            if (productKey && existingKeywordKeys.has(productKey)) {
              continue;
            }

            if (productKey) {
              existingKeywordKeys.add(productKey);
            }

            keywordProducts.push({
              ...product,
              search_query: product.search_query || keyword,
            });

            if (keywordProducts.length >= perKeywordLimit) {
              break;
            }
          }
        }
      }
    }

    keywordResults[keyword] = {
      success: keywordProducts.length > 0,
      count: keywordProducts.length,
      source: dbResults.length === 0
        ? 'fallback'
        : (fallbackNeeded ? 'hybrid' : 'db'),
    };

    for (const product of keywordProducts) {
      const productKey = product.id || product.url;
      if (productKey && seenIds.has(productKey)) {
        continue;
      }
      if (productKey) {
        seenIds.add(productKey);
      }
      allProducts.push(product);
    }
  }

  return {
    success: true,
    total: allProducts.length,
    products: allProducts,
    keywordResults,
  };
}

export function isShopifyDbSearchEnabled() {
  const raw = String(process.env.USE_SHOPIFY_DB || '').trim().toLowerCase();
  return raw === 'true' || raw === '1' || raw === 'yes' || raw === 'on';
}

export function normalizeSearchKeywords(keywords) {
  if (!Array.isArray(keywords)) {
    return [];
  }

  return keywords
    .map((keyword) => String(keyword || '').trim())
    .filter(Boolean);
}

export function getKeywordOffset(keywordOffsetMap, keyword) {
  const rawOffset = keywordOffsetMap && Object.prototype.hasOwnProperty.call(keywordOffsetMap, keyword)
    ? Number(keywordOffsetMap[keyword])
    : 0;
  if (!Number.isFinite(rawOffset)) {
    return 0;
  }
  return Math.max(0, Math.floor(rawOffset));
}


// Extracted from services/ebay-service.js
export function generateEbayWidgetEmbed(products, options = {}

export async function searchEbayWithKeywords(keywords, productsPerKeyword = 4) {
  console.log(`\n🔍 eBay Multi-Keyword Search (Individual)`);
  console.log(`   Keywords (${keywords.length}): ${keywords.join(', ')}`);
  console.log(`   Products per keyword: ${productsPerKeyword}`);

  if (!keywords || keywords.length === 0) {
    return { success: false, total: 0, products: [], error: 'No keywords provided' };
  }

  // Search each keyword individually - NO combined search, NO limit on keywords
  console.log(`   Searching ${keywords.length} keywords individually...`);
  const allProducts = [];
  const seenIds = new Set();
  const keywordResults = {}; // Track results per keyword

  for (const keyword of keywords) {
    console.log(`\n   🔎 Searching for: "${keyword}"`);
    const keywordResult = await searchEbay(keyword, productsPerKeyword);
    
    keywordResults[keyword] = {
      success: keywordResult.success,
      count: 0
    };
    
    if (keywordResult.success) {
      for (const product of keywordResult.products) {
        if (!seenIds.has(product.id)) {
          seenIds.add(product.id);
          // Ensure search_query is set to this specific keyword
          allProducts.push({
            ...product,
            search_query: keyword
          });
          keywordResults[keyword].count++;
        }
      }
      console.log(`   ✅ Found ${keywordResults[keyword].count} unique products for "${keyword}"`);
    } else {
      console.log(`   ⚠️ No results for "${keyword}"`);
    }
  }

  console.log(`\n   📊 Search Summary:`);
  console.log(`   Total keywords searched: ${keywords.length}`);
  console.log(`   Total unique products: ${allProducts.length}`);
  Object.entries(keywordResults).forEach(([kw, result]) => {
    console.log(`      - "${kw}": ${result.count} products`);
  });
  
  return {
    success: true,
    total: allProducts.length,
    products: allProducts,
    keywordResults: keywordResults // Include breakdown by keyword
  };
}

export async function searchEbay(query, limit = 10, options = {}


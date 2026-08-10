/**
 * eBay Browse API Service for MoodScout
 * Uses eBay Browse API (RESTful) for product search
 * Supports both Sandbox and Production environments
 */

const fetch = require('node-fetch');

// eBay API Configuration
const EBAY_SANDBOX_API_URL = 'https://api.sandbox.ebay.com';
const EBAY_PRODUCTION_API_URL = 'https://api.ebay.com';

// Placeholder image for products without images
const NO_IMAGE_PLACEHOLDER = 'https://www.freeiconspng.com/uploads/no-image-icon-6.png';

// Get environment-specific base URL
function getApiBaseUrl() {
  const isSandbox = process.env.EBAY_SANDBOX === 'true';
  return isSandbox ? EBAY_SANDBOX_API_URL : EBAY_PRODUCTION_API_URL;
}

// Get environment-specific OAuth URL
function getOAuthUrl() {
  const isSandbox = process.env.EBAY_SANDBOX === 'true';
  return isSandbox 
    ? 'https://api.sandbox.ebay.com/identity/v1/oauth2/token'
    : 'https://api.ebay.com/identity/v1/oauth2/token';
}

// Token cache
let accessToken = null;
let tokenExpiry = null;

/**
 * Get eBay OAuth2 Access Token (Client Credentials Grant)
 * Required for Browse API calls
 * @returns {Promise<string>} Access token
 */
async function getAccessToken() {
  // Return cached token if still valid (with 5 min buffer)
  if (accessToken && tokenExpiry && Date.now() < tokenExpiry - 300000) {
    return accessToken;
  }

  const appId = process.env.EBAY_APP_ID;
  const certId = process.env.EBAY_CERT_ID;

  if (!appId || !certId) {
    throw new Error('eBay API credentials not configured. Please set EBAY_APP_ID and EBAY_CERT_ID in .env');
  }

  // Create Base64 encoded credentials
  const credentials = Buffer.from(`${appId}:${certId}`).toString('base64');

  console.log('🔑 Requesting eBay OAuth token...');
  console.log(`   Mode: ${process.env.EBAY_SANDBOX === 'true' ? 'Sandbox' : 'Production'}`);

  try {
    const response = await fetch(getOAuthUrl(), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        'Authorization': `Basic ${credentials}`,
      },
      body: 'grant_type=client_credentials&scope=https://api.ebay.com/oauth/api_scope',
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('❌ OAuth Error:', errorText);
      throw new Error(`Failed to get eBay access token: ${response.status} ${errorText}`);
    }

    const data = await response.json();
    accessToken = data.access_token;
    // Token expires in seconds, convert to milliseconds
    tokenExpiry = Date.now() + (data.expires_in * 1000);

    console.log('✅ eBay OAuth token obtained');
    return accessToken;
  } catch (error) {
    console.error('❌ Failed to get eBay access token:', error.message);
    throw error;
  }
}

/**
 * Generate eBay Partner Network affiliate URL
 * @param {string} itemUrl - Original eBay item URL
 * @param {string} itemId - eBay item ID (may be versioned like "v1|123456|789")
 * @returns {string} Affiliate URL with campaign tracking
 */
function generateAffiliateUrl(itemUrl, itemId) {
  const campaignId = process.env.EBAY_CAMPAIGN_ID;
  
  // If no campaign ID is set, return original URL
  if (!campaignId) {
    console.log('   ⚠️ No EBAY_CAMPAIGN_ID set - using standard URLs');
    return itemUrl;
  }

  // Extract numeric item ID from versioned format
  // eBay sometimes returns IDs like "v1|317368199493|615915272291"
  // We need just the numeric part (middle segment)
  let cleanItemId = itemId;
  if (itemId && itemId.includes('|')) {
    const parts = itemId.split('|');
    // Use the middle part which is the actual item ID
    cleanItemId = parts[1] || parts[0];
  }

  // eBay Partner Network (EPN) affiliate link format
  // Format: https://www.ebay.com/itm/ITEM_ID?mkcid=1&mkrid=711-53200-19255-0&siteid=0&campid=CAMPAIGN_ID&toolid=10001&mkevt=1
  const affiliateUrl = `https://www.ebay.com/itm/${cleanItemId}?mkcid=1&mkrid=711-53200-19255-0&siteid=0&campid=${campaignId}&customid=moodscout&toolid=10001&mkevt=1`;
  
  return affiliateUrl;
}

/**
 * Search eBay using Browse API
 * @param {string} query - Search query (keywords)
 * @param {number} limit - Maximum number of results (default: 10, max: 200)
 * @param {Object} options - Additional search options
 * @returns {Promise<Object>} Search results with items
 */
async function searchEbay(query, limit = 10, options = {}) {
  console.log(`\n🛍️ Searching eBay for: "${query}"`);
  console.log(`   Limit: ${limit}`);

  const token = await getAccessToken();
  const baseUrl = getApiBaseUrl();

  // Build search parameters
  const params = new URLSearchParams({
    q: query,
    limit: Math.min(limit, 200).toString(), // Max 200 per request
  });

  // Add optional filters
  if (options.categoryId) {
    params.append('category_ids', options.categoryId);
  }
  if (options.sort) {
    // Options: price, -price, newlyListed, endingSoonest
    params.append('sort', options.sort);
  }
  if (options.filter) {
    // e.g., "price:[10..50],priceCurrency:USD"
    params.append('filter', options.filter);
  }

  const searchUrl = `${baseUrl}/buy/browse/v1/item_summary/search?${params.toString()}`;
  console.log(`   URL: ${searchUrl}`);

  try {
    const response = await fetch(searchUrl, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US', // US marketplace
        // eBay Partner Network affiliate tracking - uses campaign ID from environment
        'X-EBAY-C-ENDUSERCTX': `affiliateCampaignId=${process.env.EBAY_CAMPAIGN_ID || ''},affiliateReferenceId=moodscout`,
      },
    });

    if (!response.ok) {
      const errorText = await response.text();
      console.error('❌ eBay Search Error:', errorText);
      throw new Error(`eBay search failed: ${response.status}`);
    }

    const data = await response.json();
    
    // ============================================================================
    // DEBUG: Log raw API response structure
    // ============================================================================
    console.log('\n📦 RAW eBay API Response:');
    console.log(`   Total items in response: ${data.total || 'N/A'}`);
    console.log(`   itemSummaries count: ${data.itemSummaries?.length || 0}`);
    console.log(`   Refinement available: ${data.refinement ? 'Yes' : 'No'}`);
    console.log(`   Warnings: ${data.warnings ? JSON.stringify(data.warnings) : 'None'}`);
    
    // Log first item structure for debugging
    if (data.itemSummaries && data.itemSummaries.length > 0) {
      const firstItem = data.itemSummaries[0];
      console.log('\n🔍 FIRST ITEM RAW STRUCTURE:');
      console.log(`   itemId: ${firstItem.itemId}`);
      console.log(`   title: ${firstItem.title}`);
      console.log(`   itemWebUrl: ${firstItem.itemWebUrl}`);
      console.log(`   image object: ${JSON.stringify(firstItem.image)}`);
      console.log(`   thumbnailImages: ${JSON.stringify(firstItem.thumbnailImages)}`);
      console.log(`   additionalImages: ${JSON.stringify(firstItem.additionalImages)}`);
      console.log(`   price: ${JSON.stringify(firstItem.price)}`);
      console.log(`   marketingPrice: ${JSON.stringify(firstItem.marketingPrice)}`);
      console.log(`   condition: ${firstItem.condition}`);
      console.log(`   seller: ${JSON.stringify(firstItem.seller)}`);
      console.log(`   shortDescription: ${firstItem.shortDescription?.substring(0, 100) || 'N/A'}`);
      console.log(`   categories: ${JSON.stringify(firstItem.categories)}`);
      console.log(`   categoryPath: ${firstItem.categoryPath}`);
      console.log(`   leafCategoryIds: ${JSON.stringify(firstItem.leafCategoryIds)}`);

      const withMarketingPrice = data.itemSummaries.filter((item) => item.marketingPrice?.originalPrice).length;
      console.log(`   items with marketingPrice.originalPrice: ${withMarketingPrice}/${data.itemSummaries.length}`);
    } else {
      console.log('\n⚠️ NO ITEMS RETURNED - Possible reasons:');
      console.log('   1. Sandbox mode has very limited test data (~100 items)');
      console.log('   2. Query too specific for sandbox test items');
      console.log('   3. Try simpler queries: "test", "item", "shirt", "phone"');
    }
    
    // Transform eBay response to our standard format
    const products = (data.itemSummaries || []).map((item, index) => {
      // Try multiple image sources
      const imageUrl = item.image?.imageUrl 
        || item.thumbnailImages?.[0]?.imageUrl 
        || item.additionalImages?.[0]?.imageUrl
        || null;
      
      // Debug log each product's image
      if (index < 3) { // Log first 3 items
        console.log(`\n🖼️ Product ${index + 1} Image Debug:`);
        console.log(`   Name: ${item.title?.substring(0, 50)}`);
        console.log(`   image.imageUrl: ${item.image?.imageUrl || 'NULL'}`);
        console.log(`   thumbnailImages[0]: ${item.thumbnailImages?.[0]?.imageUrl || 'NULL'}`);
        console.log(`   Final imageUrl: ${imageUrl || 'NO IMAGE - using placeholder'}`);
      }
      
      // Generate affiliate URL for this product
      const affiliateUrl = generateAffiliateUrl(item.itemWebUrl, item.itemId);
      
      // Debug log affiliate URL for first 3 products
      if (index < 3) {
        console.log(`   Original URL: ${item.itemWebUrl?.substring(0, 80)}...`);
        console.log(`   Affiliate URL: ${affiliateUrl?.substring(0, 80)}...`);
      }
      
      const original = item.marketingPrice?.originalPrice;
      const originalPriceValue = original?.value != null ? parseFloat(original.value) : null;

      return {
        id: item.itemId,
        name: item.title,
        // Use generated affiliate URL
        url: affiliateUrl,
        image: imageUrl || NO_IMAGE_PLACEHOLDER, // Use placeholder if no image
        price: item.price ? `${item.price.currency} ${item.price.value}` : null,
        priceValue: item.price?.value ? parseFloat(item.price.value) : null,
        priceCurrency: item.price?.currency || 'USD',
        // Promotional "was" price from Browse marketingPrice (when present)
        originalPrice: original ? `${original.currency || item.price?.currency || 'USD'} ${original.value}` : null,
        originalPriceValue: Number.isFinite(originalPriceValue) ? originalPriceValue : null,
        originalPriceCurrency: original?.currency || item.price?.currency || null,
        discountPercentage: item.marketingPrice?.discountPercentage || null,
        priceTreatment: item.marketingPrice?.priceTreatment || null,
        condition: item.condition,
        conditionId: item.conditionId,
        seller: item.seller?.username,
        sellerFeedbackPercentage: item.seller?.feedbackPercentage,
        sellerFeedbackScore: item.seller?.feedbackScore,
        location: item.itemLocation?.country,
        shippingCost: item.shippingOptions?.[0]?.shippingCost?.value,
        // Categories: try categoryPath first (if available), then build from categories array
        categories: item.categoryPath 
          ? [item.categoryPath] 
          : (item.categories?.map(c => c.categoryName) || []),
        // Also store raw category data for potential future use
        categoryIds: item.categories?.map(c => c.categoryId) || [],
        leafCategoryIds: item.leafCategoryIds || [],
        itemGroupHref: item.itemGroupHref,
        itemGroupType: item.itemGroupType,
        // For scoring compatibility
        description: item.shortDescription || item.title,
        search_query: query,
        _index: index,
      };
    });

    console.log(`\n   ✅ Found ${products.length} products`);
    
    // Summary of images
    const withImages = products.filter(p => p.image).length;
    const withoutImages = products.filter(p => !p.image).length;
    console.log(`   📸 Products with images: ${withImages}`);
    console.log(`   🚫 Products without images: ${withoutImages}`);
    
    return {
      success: true,
      total: data.total || products.length,
      products: products,
      refinement: data.refinement || null,
    };
  } catch (error) {
    console.error('❌ eBay search error:', error.message);
    return {
      success: false,
      total: 0,
      products: [],
      error: error.message,
    };
  }
}

/**
 * Search eBay with multiple keywords (individual searches only)
 * Searches each keyword individually and combines results (no combined search)
 * @param {string[]} keywords - Array of keywords (no limit)
 * @param {number} productsPerKeyword - Number of products to fetch per keyword (default: 4)
 * @returns {Promise<Object>} Combined search results with keyword tracking
 */
async function searchEbayWithKeywords(keywords, productsPerKeyword = 4) {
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

/**
 * Get item details by ID (for enrichment)
 * @param {string} itemId - eBay item ID
 * @returns {Promise<Object>} Item details
 */
async function getItemDetails(itemId) {
  console.log(`   Fetching details for item: ${itemId}`);

  const token = await getAccessToken();
  const baseUrl = getApiBaseUrl();

  try {
    const response = await fetch(`${baseUrl}/buy/browse/v1/item/${itemId}`, {
      method: 'GET',
      headers: {
        'Authorization': `Bearer ${token}`,
        'Content-Type': 'application/json',
        'X-EBAY-C-MARKETPLACE-ID': 'EBAY_US',
      },
    });

    if (!response.ok) {
      throw new Error(`Failed to get item details: ${response.status}`);
    }

    const item = await response.json();

    const original = item.marketingPrice?.originalPrice;
    const originalPriceValue = original?.value != null ? parseFloat(original.value) : null;

    return {
      success: true,
      id: item.itemId,
      name: item.title,
      description: item.description || item.shortDescription || '',
      price: item.price ? `${item.price.currency} ${item.price.value}` : null,
      originalPrice: original ? `${original.currency || item.price?.currency || 'USD'} ${original.value}` : null,
      originalPriceValue: Number.isFinite(originalPriceValue) ? originalPriceValue : null,
      originalPriceCurrency: original?.currency || item.price?.currency || null,
      discountPercentage: item.marketingPrice?.discountPercentage || null,
      priceTreatment: item.marketingPrice?.priceTreatment || null,
      image: item.image?.imageUrl,
      images: item.additionalImages?.map(img => img.imageUrl) || [],
      condition: item.condition,
      seller: item.seller?.username,
      // Generate affiliate URL
      url: generateAffiliateUrl(item.itemWebUrl, item.itemId),
    };
  } catch (error) {
    console.error(`   ❌ Failed to get item details: ${error.message}`);
    return { success: false, error: error.message };
  }
}

/**
 * Enrich products with full descriptions
 * @param {Array} products - Array of product objects
 * @param {Function} onEnriched - Callback for each enriched product
 * @returns {Promise<Array>} Enriched products
 */
async function enrichProductsWithDetails(products, onEnriched = null) {
  console.log(`\n📝 Enriching ${products.length} eBay products...`);

  const enrichedProducts = [];

  for (let i = 0; i < products.length; i++) {
    const product = products[i];
    
    try {
      const details = await getItemDetails(product.id);
      
      const enriched = {
        ...product,
        description: details.description || product.description,
        images: details.images || [product.image],
        _enriched: true,
      };

      enrichedProducts.push(enriched);

      if (onEnriched) {
        onEnriched(enriched, i);
      }

      console.log(`   ✅ [${i + 1}/${products.length}] Enriched: ${product.name?.substring(0, 40)}...`);
    } catch (error) {
      // Use original product if enrichment fails
      enrichedProducts.push({ ...product, _enriched: false });
      
      if (onEnriched) {
        onEnriched(product, i);
      }
    }
  }

  return enrichedProducts;
}

/**
 * Generate eBay Partner Network widget embed code
 * @param {Array} products - Array of product objects with eBay item IDs
 * @param {Object} options - Widget configuration options
 * @returns {string} HTML embed code for eBay widget
 */
function generateEbayWidgetEmbed(products, options = {}) {
  const {
    campaignId = process.env.EBAY_CAMPAIGN_ID || '',
    columns = 4,
    rows = 3,
    width = '100%',
    height = 'auto',
  } = options;

  // Extract item IDs
  const itemIds = products
    .filter(p => p.id)
    .slice(0, columns * rows)
    .map(p => p.id)
    .join(',');

  if (!itemIds) {
    return null;
  }

  // eBay Partner Network widget script
  // Note: This is a basic template - actual widget code may vary based on your EPN account
  return {
    type: 'ebay_widget',
    itemIds: itemIds.split(','),
    campaignId,
    widgetConfig: {
      columns,
      rows,
      width,
      height,
    },
    // URL for manual integration
    searchUrl: `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(products[0]?.search_query || '')}&campid=${campaignId}`,
  };
}

/**
 * Get eBay categories for filtering
 * @returns {Object} Common eBay category mappings
 */
function getEbayCategories() {
  return {
    "Art & Collectibles": "550",
    "Bags & Purses": "169291",
    "Bath & Beauty": "26395",
    "Books, Movies & Music": "267",
    "Clothing": "11450",
    "Craft Supplies & Tools": "14339",
    "Electronics & Accessories": "293",
    "Home & Living": "11700",
    "Jewelry": "281",
    "Paper & Party Supplies": "1249",
    "Pet Supplies": "1281",
    "Shoes": "3034",
    "Toys & Games": "220",
    "Weddings": "31769",
  };
}

module.exports = {
  searchEbay,
  searchEbayWithKeywords,
  getItemDetails,
  enrichProductsWithDetails,
  generateEbayWidgetEmbed,
  getAccessToken,
  getEbayCategories,
  EBAY_SANDBOX_API_URL,
  EBAY_PRODUCTION_API_URL,
};

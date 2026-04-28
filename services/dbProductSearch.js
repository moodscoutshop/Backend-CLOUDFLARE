let getClientFactory = null;
const NO_IMAGE_PLACEHOLDER = 'https://www.freeiconspng.com/uploads/no-image-icon-6.png';

function configureDBProductSearch({ getClient }) {
  if (typeof getClient !== 'function') {
    throw new Error('configureDBProductSearch requires a getClient function');
  }
  getClientFactory = getClient;
}

function requireGetClient() {
  if (!getClientFactory) {
    throw new Error('DB product search service is not configured with a database client factory');
  }
  return getClientFactory;
}

function normalizeShop(shop) {
  return String(shop || '').trim().toLowerCase();
}

function normalizeKeywords(keywords) {
  if (!Array.isArray(keywords)) {
    return [];
  }

  return keywords
    .map((keyword) => String(keyword || '').trim().toLowerCase())
    .filter(Boolean);
}

/**
 * Normalize a single keyword for fuzzy search.
 * Strips punctuation/special chars, lowercases, and trims.
 */
function normalizeKeyword(input) {
  return String(input || '')
    .toLowerCase()
    .replace(/[^\w\s]/g, '')
    .trim();
}

function normalizeTags(rawTags) {
  if (!rawTags) {
    return [];
  }
  if (Array.isArray(rawTags)) {
    return rawTags.map((tag) => String(tag || '').trim()).filter(Boolean);
  }

  return String(rawTags)
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function buildAbsoluteUrl(url, shop) {
  const normalized = String(url || '').trim();
  if (!normalized) {
    return '';
  }

  if (/^https?:\/\//i.test(normalized)) {
    return normalized;
  }

  if (normalized.startsWith('//')) {
    return `https:${normalized}`;
  }

  if (normalized.startsWith('/')) {
    const normalizedShop = normalizeShop(shop);
    if (normalizedShop) {
      return `https://${normalizedShop}${normalized}`;
    }
  }

  return normalized;
}

function resolveProductUrl(product, shop, title) {
  const directCandidates = [
    product?.url,
    product?.product_url,
    product?.storefront_url,
    product?.online_store_url,
    product?.permalink,
  ];

  for (const candidate of directCandidates) {
    const absolute = buildAbsoluteUrl(candidate, shop);
    if (absolute) {
      return absolute;
    }
  }

  const handle = String(product?.handle || '').trim();
  const normalizedShop = normalizeShop(shop);
  if (handle && normalizedShop) {
    return `https://${normalizedShop}/products/${encodeURIComponent(handle)}`;
  }

  if (title) {
    return `https://www.ebay.com/sch/i.html?_nkw=${encodeURIComponent(title)}`;
  }

  return 'https://www.ebay.com';
}

function resolveProductImage(product) {
  const candidates = [
    product?.image,
    product?.image_url,
    product?.featured_image,
    product?.product_image,
    product?.thumbnail,
    product?.thumbnail_url,
    product?.preview_image?.src,
  ];

  for (const candidate of candidates) {
    const value = String(candidate || '').trim();
    if (value) {
      return value;
    }
  }

  return NO_IMAGE_PLACEHOLDER;
}

function resolvePrice(rawPrice, rawCurrency) {
  let priceValue = null;
  let price = null;

  if (typeof rawPrice === 'number' && Number.isFinite(rawPrice)) {
    priceValue = rawPrice;
  } else if (typeof rawPrice === 'string') {
    const trimmed = rawPrice.trim();
    if (trimmed) {
      const parsed = Number(trimmed.replace(/[^0-9.]/g, ''));
      if (Number.isFinite(parsed)) {
        priceValue = parsed;
      }

      if (/[$A-Za-z]/.test(trimmed)) {
        price = trimmed;
      }
    }
  }

  const priceCurrency = String(rawCurrency || 'USD').trim() || 'USD';

  if (!price && Number.isFinite(priceValue)) {
    price = `${priceCurrency} ${priceValue.toFixed(2)}`;
  }

  return {
    price,
    priceValue: Number.isFinite(priceValue) ? priceValue : null,
    priceCurrency,
  };
}

function mapDBProductToFrontend(product, shop) {
  const productId = String(product?.product_id || product?.id || '').trim();
  const title = String(product?.title || '').trim();
  const description = String(product?.description || '');
  const tags = normalizeTags(product?.tags);
  const productType = String(product?.product_type || '').trim();
  const { price, priceValue, priceCurrency } = resolvePrice(
    product?.price ?? product?.price_value ?? product?.min_price ?? product?.variant_price,
    product?.price_currency ?? product?.currency,
  );

  return {
    id: productId,
    product_id: productId,
    name: title,
    title,
    url: resolveProductUrl(product, shop, title),
    image: resolveProductImage(product),
    price,
    priceValue,
    priceCurrency,
    condition: String(product?.condition || 'New').trim(),
    seller: normalizeShop(shop) || null,
    description,
    tags,
    product_type: productType,
    categories: productType ? [productType] : [],
    source: 'shopify_db',
  };
}

// ============================================================================
// FUZZY SEARCH — pg_trgm powered
// ============================================================================
// Uses PostgreSQL trigram similarity for typo-tolerant, partial matching.
// Weighted relevance: title (50%) > description (30%) > tags (10%) > type (10%)
// Minimum similarity threshold: 0.15 to filter noise.
// ============================================================================

const FUZZY_SEARCH_SQL = `
  SELECT *,
    (
      similarity(COALESCE(title, ''), $1) * 0.5 +
      similarity(COALESCE(description, ''), $1) * 0.3 +
      similarity(COALESCE(array_to_string(tags, ' '), ''), $1) * 0.1 +
      similarity(COALESCE(product_type, ''), $1) * 0.1
    ) AS relevance_score
  FROM shop_products
  WHERE shop = $2
  AND (
    COALESCE(title, '') % $1 OR
    COALESCE(description, '') % $1 OR
    COALESCE(array_to_string(tags, ' '), '') % $1 OR
    COALESCE(product_type, '') % $1
  )
  ORDER BY relevance_score DESC
  LIMIT 50
`;

/** Minimum weighted relevance score to keep a result */
const MIN_RELEVANCE_SCORE = 0.15;

async function searchProductsFromDB({ shop, keywords, limit = 4, offset = 0 }) {
  const normalizedShop = normalizeShop(shop);
  const normalizedKeywords = normalizeKeywords(keywords);

  if (!normalizedShop || normalizedKeywords.length === 0) {
    return [];
  }

  const safeLimit = Number.isFinite(Number(limit)) ? Math.max(1, Number(limit)) : 4;
  const safeOffset = Number.isFinite(Number(offset)) ? Math.max(0, Number(offset)) : 0;

  const getClient = requireGetClient();
  const client = await getClient();

  try {
    // Lower the default similarity threshold so the % operator catches more candidates.
    // The WHERE clause uses % (default threshold 0.3) — we lower it to 0.1 to
    // let in more candidates, then filter precisely via MIN_RELEVANCE_SCORE.
    await client.query(`SET pg_trgm.similarity_threshold = 0.1`);

    // Query per keyword, collect all matches
    const allResults = [];

    for (const keyword of normalizedKeywords) {
      const normalized = normalizeKeyword(keyword);
      if (!normalized) continue;

      const result = await client.query(FUZZY_SEARCH_SQL, [normalized, normalizedShop]);
      allResults.push(...(result.rows || []));
    }

    // Deduplicate by product_id — keep highest relevance_score
    const uniqueMap = new Map();
    for (const product of allResults) {
      const key = String(product.product_id || product.id || '');
      if (!key) continue;

      const existing = uniqueMap.get(key);
      if (!existing || (product.relevance_score || 0) > (existing.relevance_score || 0)) {
        uniqueMap.set(key, product);
      }
    }

    // Filter weak matches and sort by relevance
    const filtered = Array.from(uniqueMap.values())
      .filter((p) => (p.relevance_score || 0) > MIN_RELEVANCE_SCORE)
      .sort((a, b) => (b.relevance_score || 0) - (a.relevance_score || 0));

    console.log(`[MoodScout] DB fuzzy search — keywords: [${normalizedKeywords.join(', ')}] | candidates: ${allResults.length} | unique: ${uniqueMap.size} | after filter: ${filtered.length}`);

    // Apply offset and limit for pagination compatibility
    const paginated = filtered.slice(safeOffset, safeOffset + safeLimit);

    return paginated.map((row) => mapDBProductToFrontend(row, normalizedShop));
  } finally {
    await client.end();
  }
}

module.exports = {
  configureDBProductSearch,
  searchProductsFromDB,
  mapDBProductToFrontend,
};

// import fetch from "node-fetch"; // Native fetch is used

const SHOPIFY_API_VERSION = process.env.SHOPIFY_API_VERSION || '2026-04';

let getClientFactory = null;

function configureShopifyProductSync({ getClient }) {
  if (typeof getClient !== 'function') {
    throw new Error('configureShopifyProductSync requires a getClient function');
  }
  getClientFactory = getClient;
}

function requireGetClient() {
  if (!getClientFactory) {
    throw new Error('Shopify product sync service is not configured with a database client factory');
  }
  return getClientFactory;
}

function normalizeShop(shop) {
  return String(shop || '').trim().toLowerCase();
}

function normalizeTags(rawTags) {
  if (!rawTags) {
    return [];
  }

  if (Array.isArray(rawTags)) {
    return rawTags
      .map((tag) => String(tag || '').trim())
      .filter(Boolean);
  }

  return String(rawTags)
    .split(',')
    .map((tag) => tag.trim())
    .filter(Boolean);
}

function mapProduct(product) {
  return {
    productId: String(product?.id || '').trim(),
    title: String(product?.title || '').trim(),
    description: String(product?.body_html || ''),
    tags: normalizeTags(product?.tags),
    productType: String(product?.product_type || '').trim(),
  };
}

async function upsertProductWithClient(client, shop, product) {
  const normalizedShop = normalizeShop(shop);
  const mapped = mapProduct(product);

  if (!normalizedShop) {
    throw new Error('shop is required for upsertProduct');
  }
  if (!mapped.productId) {
    throw new Error('product.id is required for upsertProduct');
  }

  await client.query(
    `INSERT INTO shop_products (shop, product_id, title, description, tags, product_type, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, NOW())
     ON CONFLICT (shop, product_id)
     DO UPDATE SET
       title = EXCLUDED.title,
       description = EXCLUDED.description,
       tags = EXCLUDED.tags,
       product_type = EXCLUDED.product_type,
       updated_at = NOW()`,
    [
      normalizedShop,
      mapped.productId,
      mapped.title,
      mapped.description,
      mapped.tags,
      mapped.productType,
    ],
  );

  console.log('[Product Sync] Stored:', mapped.title || mapped.productId);
}

async function upsertProduct(shop, product) {
  const getClient = requireGetClient();
  const client = await getClient();
  try {
    await upsertProductWithClient(client, shop, product);
  } finally {
    await client.end();
  }
}

async function deleteProduct(shop, productId) {
  const normalizedShop = normalizeShop(shop);
  const normalizedProductId = String(productId || '').trim();

  if (!normalizedShop) {
    throw new Error('shop is required for deleteProduct');
  }
  if (!normalizedProductId) {
    throw new Error('productId is required for deleteProduct');
  }

  const getClient = requireGetClient();
  const client = await getClient();
  try {
    await client.query(
      `DELETE FROM shop_products
       WHERE shop = $1 AND product_id = $2`,
      [normalizedShop, normalizedProductId],
    );
  } finally {
    await client.end();
  }
}

async function deleteAllProductsForShop(shop) {
  const normalizedShop = normalizeShop(shop);
  if (!normalizedShop) {
    throw new Error('shop is required for deleteAllProductsForShop');
  }

  const getClient = requireGetClient();
  const client = await getClient();
  try {
    await client.query(
      `DELETE FROM shop_products
       WHERE shop = $1`,
      [normalizedShop],
    );
  } finally {
    await client.end();
  }
}

function getNextPageInfo(linkHeader) {
  if (!linkHeader) {
    return null;
  }

  const links = String(linkHeader).split(',');
  for (const link of links) {
    const [urlPart, relPart] = link.split(';').map((part) => part.trim());
    if (!urlPart || !relPart || !relPart.includes('rel="next"')) {
      continue;
    }

    const cleanUrl = urlPart.replace(/^</, '').replace(/>$/, '');
    try {
      const parsed = new URL(cleanUrl);
      return parsed.searchParams.get('page_info');
    } catch (_) {
      return null;
    }
  }

  return null;
}

async function fetchProductsPage(session, shop, pageInfo) {
  const normalizedShop = normalizeShop(shop);
  const accessToken = String(session?.accessToken || '').trim();

  if (!normalizedShop) {
    throw new Error('shop is required for syncAllProducts');
  }
  if (!accessToken) {
    throw new Error('session.accessToken is required for syncAllProducts');
  }

  const url = new URL(`https://${normalizedShop}/admin/api/${SHOPIFY_API_VERSION}/products.json`);
  url.searchParams.set('limit', '250');
  url.searchParams.set('fields', 'id,title,body_html,tags,product_type');
  if (pageInfo) {
    url.searchParams.set('page_info', pageInfo);
  }

  const response = await fetch(url.toString(), {
    method: 'GET',
    headers: {
      'X-Shopify-Access-Token': accessToken,
      Accept: 'application/json',
    },
  });

  if (!response.ok) {
    const details = await response.text();
    throw new Error(`Shopify products fetch failed (${response.status}): ${details.slice(0, 300)}`);
  }

  const json = await response.json();
  const products = Array.isArray(json?.products) ? json.products : [];
  const nextPageInfo = getNextPageInfo(response.headers.get('link'));

  return { products, nextPageInfo };
}

async function syncAllProducts(session, shop) {
  const normalizedShop = normalizeShop(shop);
  if (!normalizedShop) {
    throw new Error('shop is required for syncAllProducts');
  }

  const getClient = requireGetClient();
  const client = await getClient();
  let storedCount = 0;
  let pageInfo = null;

  try {
    console.log('[Product Sync] Fetching products...');

    do {
      const { products, nextPageInfo } = await fetchProductsPage(session, normalizedShop, pageInfo);

      for (const product of products) {
        await upsertProductWithClient(client, normalizedShop, product);
        storedCount += 1;
      }

      pageInfo = nextPageInfo;
    } while (pageInfo);

    return { shop: normalizedShop, storedCount };
  } finally {
    await client.end();
  }
}

export { 
  configureShopifyProductSync,
  syncAllProducts,
  upsertProduct,
  deleteProduct,
  deleteAllProductsForShop,
  normalizeTags,
 };

/**
 * Request Context Utility
 * 
 * Extracts context (like Shopify store domain) from various places in the Hono context.
 */

export function getRequestContext(c) {
  // Try to get user from context
  const user = c.get('user');
  
  // Try to get body if it was parsed
  let body = {};
  try {
    body = c.get('parsedBody') || {};
  } catch (e) {
    // Ignore
  }

  const sessionShop = String(
    body?.shop ||
    body?.shopDomain ||
    user?.shopDomain ||
    user?.shop ||
    ''
  ).trim();

  const shopId = sessionShop;
  if (shopId) {
    return {
      source: 'shopify',
      shopId,
    };
  }

  return { source: 'website' };
}

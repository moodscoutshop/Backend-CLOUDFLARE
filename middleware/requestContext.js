function getRequestContext(req) {
  const sessionShop = String(
    req?.session?.shop ||
    req?.shop ||
    req?.shopDomain ||
    req?.user?.shopDomain ||
    req?.user?.shop ||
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

module.exports = { getRequestContext };

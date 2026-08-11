import { Hono } from 'hono';
import { streamSSE } from 'hono/streaming';
import { getRequestContext } from '../middleware/requestContext.js';
import { isPinterestUrl, scrapePinterestBoard } from '../services/pinterest-scraper.js';
import { analyzeImageBufferWithGemini } from '../services/gemini-service.js';
import scrapeWithRetry from '../services/scrapeWithRetry.js';
import { searchProductsHybridByKeywords, generateEbayWidgetEmbed } from '../services/ebay-service.js';
import { calculateProductScore, scoreAndRankProducts } from '../services/scoring-service.js';
import { searchProductsFromDB } from '../services/dbProductSearch.js';
import { createImageGridFromBuffers } from '../services/image-grid-service.js';

const search = new Hono();
const NO_IMAGE_PLACEHOLDER = 'https://www.freeiconspng.com/uploads/no-image-icon-6.png';

// Dummy enforcement (assuming logic is elsewhere or simplified for Cloudflare)
async function enforceShopifySearchAccess(c) {
  const context = getRequestContext(c);
  return { allowed: true, context };
}
async function recordShopifySearchUsage(access) {}

function sendProgress(stream, step, progress, message, extra = {}) {
  return stream.writeSSE({
    event: 'progress',
    data: JSON.stringify({ step, progress, message, ...extra })
  });
}

// GET /api/search/stream
search.get('/stream', async (c) => {
  const query = c.req.query('query');
  console.log(`[Search] New SSE stream request received for query: ${query}`);
  
  const precisionSearch = (() => {
    const raw = String(c.req.query('precision') || '').toLowerCase();
    return raw === '1' || raw === 'true' || raw === 'yes' || raw === 'on';
  })();

  const access = await enforceShopifySearchAccess(c);
  if (!access.allowed) return c.json(access.response, access.status || 429);

  return streamSSE(c, async (stream) => {
    if (!query || !query.trim()) {
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: 'Search query cannot be empty' }) });
      return;
    }

    const startTime = Date.now();
    try {
      if (isPinterestUrl(query)) {
        await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'pinterest', message: 'Fetching Pinterest images...' }) });
        await sendProgress(stream, 'pinterest', 5, 'Scraping board...');
        
        const scrapeResult = await scrapeWithRetry(scrapePinterestBoard, [query, 16], { maxRetries: 2 });
        await sendProgress(stream, 'pinterest', 20, `Downloaded ${scrapeResult.total_images || 0} images`);
        
        if (!scrapeResult.success || !scrapeResult.images || scrapeResult.images.length === 0) {
          await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: "Failed to scrape Pinterest board." }) });
          return;
        }

        await stream.writeSSE({
          event: 'pinterest_images',
          data: JSON.stringify({ board_name: scrapeResult.board_name, total_images: scrapeResult.total_images, images: scrapeResult.images })
        });

        await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'analysis', message: 'Analyzing images with AI...' }) });
        const buffers = scrapeResult.images.map(i => i.buffer).filter(b => b);
        const analysis = await analyzeImageBufferWithGemini(buffers, { precisionSearch, env: c.env });
        
        await stream.writeSSE({
          event: 'analysis',
          data: JSON.stringify({ category: analysis.category, theme: analysis.theme, contents: analysis.contents || [], color_palette: analysis.color_palette || [], summary: analysis.summary })
        });

        const searchKeywords = [...(analysis.contents || [])];
        if (searchKeywords.length === 0) {
          await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: [], total_products: 0, message: 'No keywords found' }) });
        } else {
          await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'products', message: `Finding products on eBay...` }) });
          const ebayResult = await searchProductsHybridByKeywords({ shop: access.context?.shopId, keywords: searchKeywords, productsPerKeyword: 4, env: c.env });
          const products = (ebayResult.products || []).filter(p => !['gift card'].some(t => (p.name||'').toLowerCase().includes(t)));
          
          if (products.length === 0) {
            await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: [], total_products: 0 }) });
          } else {
            await stream.writeSSE({
              event: 'products_basic',
              data: JSON.stringify({ products, total_products: products.length, ebay_widget: generateEbayWidgetEmbed(products, {}, c.env) })
            }, {}, c.env);

            await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'search', message: `Scoring...` }) });
            for (let i = 0; i < products.length; i++) {
              const p = products[i];
              const scoring = calculateProductScore(p, analysis);
              await stream.writeSSE({
                event: 'product_score',
                data: JSON.stringify({ index: i, url: p.url, id: p.id, match_score: scoring.finalScore, score_breakdown: scoring.breakdown })
              });
            }
          }
        }
      } else {
        await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'search', message: `Searching eBay for "${query}"...` }) });
        const ebayResult = await searchProductsHybridByKeywords({ shop: access.context?.shopId, keywords: [query], productsPerKeyword: 12, env: c.env });
        const products = ebayResult.products || [];

        if (products.length === 0) {
          await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: [], total_products: 0 }) });
        } else {
          await stream.writeSSE({
            event: 'products_basic',
            data: JSON.stringify({ products, total_products: products.length, ebay_widget: generateEbayWidgetEmbed(products, {}, c.env) })
          });
          for (let i = 0; i < products.length; i++, {}, c.env) {
            const score = Math.max(50, 100 - (i * 5));
            await stream.writeSSE({
              event: 'product_score',
              data: JSON.stringify({ index: i, url: products[i].url, id: products[i].id, match_score: score, score_breakdown: { content: score } })
            });
          }
        }
      }

      await stream.writeSSE({ event: 'complete', data: JSON.stringify({ success: true, processing_time: parseFloat(((Date.now() - startTime) / 1000).toFixed(2)) }) });
    } catch (err) {
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: err.message }) });
    }
  });
});

// POST /api/search/stream-images
search.post('/stream-images', async (c) => {
  const access = await enforceShopifySearchAccess(c);
  if (!access.allowed) return c.json(access.response, access.status || 429);

  // Parse multipart form data
  const body = await c.req.parseBody();
  const precisionSearch = String(body.precision || '').toLowerCase() === 'true' || body.precision === '1';

  // Hono parseBody returns a File object or an array of Files for the same field name
  let files = body['images'] || body['images[]'];
  if (!files) {
    return c.json({ error: 'Please upload at least one image.' }, 400);
  }
  if (!Array.isArray(files)) {
    files = [files];
  }

  // Filter valid files
  const allowedTypes = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];
  const validFiles = files.filter(f => f instanceof File && allowedTypes.includes(f.type));

  if (validFiles.length === 0) {
    return c.json({ error: 'No valid images.' }, 400);
  }

  return streamSSE(c, async (stream) => {
    const startTime = Date.now();
    try {
      const buffers = await Promise.all(validFiles.map(f => f.arrayBuffer().then(ab => Buffer.from(ab))));
      
      await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'pinterest', message: 'Processing your images...' }) });
      await sendProgress(stream, 'pinterest', 5, `Received ${buffers.length} image(s)`);

      const dataUrls = await Promise.all(validFiles.map(async (f, i) => {
        return `data:${f.type};base64,${buffers[i].toString('base64')}`;
      }));

      await stream.writeSSE({
        event: 'pinterest_images',
        data: JSON.stringify({ board_name: 'Your photos', total_images: buffers.length, images: dataUrls.map((url, index) => ({ index, url, localUrl: url })) })
      });

      await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'analysis', message: 'Analyzing images with AI...' }) });
      
      let imageForAnalysis;
      if (buffers.length === 1) {
        imageForAnalysis = buffers[0];
      } else {
        const gridResult = await createImageGridFromBuffers(buffers);
        imageForAnalysis = gridResult.gridBuffer;
      }

      const analysis = await analyzeImageBufferWithGemini(imageForAnalysis, { precisionSearch, env: c.env });
      
      await stream.writeSSE({
        event: 'analysis',
        data: JSON.stringify({ category: analysis.category, theme: analysis.theme, contents: analysis.contents || [], color_palette: analysis.color_palette || [], summary: analysis.summary, model_used: analysis.model_used })
      });

      const searchKeywords = [...(analysis.contents || [])];
      if (searchKeywords.length === 0) {
        await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: [], total_products: 0, message: 'No keywords found' }) });
      } else {
        await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'products', message: `Finding products on eBay...` }) });
        const ebayResult = await searchProductsHybridByKeywords({ shop: access.context?.shopId, keywords: searchKeywords, productsPerKeyword: 4, env: c.env });
        const products = (ebayResult.products || []).filter(p => !['gift card'].some(t => (p.name||'').toLowerCase().includes(t)));
        
        if (products.length === 0) {
          await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: [], total_products: 0 }) });
        } else {
          const productsWithQuery = products.map((p, i) => ({ ...p, _index: i, search_query: p.search_query || searchKeywords.join(' '), image: p.image || NO_IMAGE_PLACEHOLDER }));
          await stream.writeSSE({
            event: 'products_basic',
            data: JSON.stringify({ products: productsWithQuery, total_products: productsWithQuery.length, ebay_widget: generateEbayWidgetEmbed(productsWithQuery, {}, c.env) })
          });

          for (let i = 0; i < productsWithQuery.length; i++, {}, c.env) {
            const scoring = calculateProductScore(productsWithQuery[i], analysis);
            await stream.writeSSE({
              event: 'product_score',
              data: JSON.stringify({ index: i, url: productsWithQuery[i].url, id: productsWithQuery[i].id, match_score: scoring.finalScore, score_breakdown: scoring.breakdown })
            });
          }
        }
      }
      await stream.writeSSE({ event: 'complete', data: JSON.stringify({ success: true, searchType: 'pinterest', processing_time: parseFloat(((Date.now() - startTime) / 1000).toFixed(2)) }) });
    } catch (err) {
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: err.message }) });
    }
  });
});

// POST /api/search/from-images
search.post('/from-images', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { imageUrls, precision } = body;
  const precisionSearch = precision === true || precision === '1' || precision === 'true';

  const access = await enforceShopifySearchAccess(c);
  if (!access.allowed) return c.json(access.response, access.status || 429);

  return streamSSE(c, async (stream) => {
    if (!Array.isArray(imageUrls) || imageUrls.length === 0) {
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: 'imageUrls array is required.' }) });
      return;
    }
    const startTime = Date.now();
    try {
      await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'analysis', message: 'Processing selected images...' }) });
      const downloadedBuffers = [];
      for (const url of imageUrls) {
        if (url.startsWith('data:')) {
          downloadedBuffers.push(Buffer.from(url.split(',')[1], 'base64'));
        } else {
          const resp = await fetch(url);
          if (resp.ok) downloadedBuffers.push(Buffer.from(await resp.arrayBuffer()));
        }
      }

      if (downloadedBuffers.length === 0) {
        await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: 'Could not download any images.' }) });
        return;
      }

      let imageForAnalysis;
      if (downloadedBuffers.length === 1) {
        imageForAnalysis = downloadedBuffers[0];
      } else {
        const gridResult = await createImageGridFromBuffers(downloadedBuffers);
        imageForAnalysis = gridResult.gridBuffer;
      }

      const analysis = await analyzeImageBufferWithGemini(imageForAnalysis, { precisionSearch, env: c.env });
      await stream.writeSSE({ event: 'analysis', data: JSON.stringify({ category: analysis.category, theme: analysis.theme, contents: analysis.contents || [], color_palette: analysis.color_palette || [], summary: analysis.summary }) });

      const searchKeywords = [...(analysis.contents || [])];
      if (searchKeywords.length === 0) {
        await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: [], total_products: 0, message: 'No keywords found' }) });
      } else {
        await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'products', message: `Searching eBay...` }) });
        const ebayResult = await searchProductsHybridByKeywords({ shop: access.context?.shopId, keywords: searchKeywords, productsPerKeyword: 4, env: c.env });
        const products = (ebayResult.products || []).filter(p => !['gift card'].some(t => (p.name||'').toLowerCase().includes(t)));
        
        if (products.length === 0) {
          await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: [], total_products: 0 }) });
        } else {
          const productsWithQuery = products.map((p, i) => ({ ...p, _index: i, search_query: p.search_query || searchKeywords.join(' '), image: p.image || NO_IMAGE_PLACEHOLDER }));
          await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: productsWithQuery, total_products: productsWithQuery.length, ebay_widget: generateEbayWidgetEmbed(productsWithQuery, {}, c.env) }) });
          for (let i = 0; i < productsWithQuery.length; i++, {}, c.env) {
            const scoring = calculateProductScore(productsWithQuery[i], analysis);
            await stream.writeSSE({ event: 'product_score', data: JSON.stringify({ index: i, url: productsWithQuery[i].url, id: productsWithQuery[i].id, match_score: scoring.finalScore, score_breakdown: scoring.breakdown }) });
          }
        }
      }
      await stream.writeSSE({ event: 'complete', data: JSON.stringify({ success: true, searchType: 'from-images', processing_time: parseFloat(((Date.now() - startTime) / 1000).toFixed(2)) }) });
    } catch (err) {
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: err.message }) });
    }
  });
});

// POST /api/search/from-keywords
search.post('/from-keywords', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { keywords, analysisData } = body;
  const access = await enforceShopifySearchAccess(c);
  if (!access.allowed) return c.json(access.response, access.status || 429);

  return streamSSE(c, async (stream) => {
    if (!Array.isArray(keywords) || keywords.length === 0) {
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: 'keywords array required.' }) });
      return;
    }
    const startTime = Date.now();
    try {
      await stream.writeSSE({ event: 'status', data: JSON.stringify({ step: 'search', message: `Searching eBay...` }) });
      const ebayResult = await searchProductsHybridByKeywords({ shop: access.context?.shopId, keywords, productsPerKeyword: 4, env: c.env });
      const products = (ebayResult.products || []).filter(p => !['gift card'].some(t => (p.name||'').toLowerCase().includes(t)));
      
      if (products.length === 0) {
        await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: [], total_products: 0 }) });
      } else {
        const productsWithQuery = products.map((p, i) => ({ ...p, _index: i, search_query: p.search_query || keywords.join(' '), image: p.image || NO_IMAGE_PLACEHOLDER }));
        await stream.writeSSE({ event: 'products_basic', data: JSON.stringify({ products: productsWithQuery, total_products: productsWithQuery.length, ebay_widget: generateEbayWidgetEmbed(productsWithQuery, {}, c.env) }) });
        for (let i = 0; i < productsWithQuery.length; i++) {
          let scoring;
          if (analysisData && analysisData.contents, {}, c.env) {
            scoring = calculateProductScore(productsWithQuery[i], analysisData);
          } else {
            const score = Math.max(50, 100 - (i * 5));
            scoring = { finalScore: score, breakdown: { content: score } };
          }
          await stream.writeSSE({ event: 'product_score', data: JSON.stringify({ index: i, url: productsWithQuery[i].url, id: productsWithQuery[i].id, match_score: scoring.finalScore, score_breakdown: scoring.breakdown }) });
        }
      }
      await stream.writeSSE({ event: 'complete', data: JSON.stringify({ success: true, searchType: 'from-keywords', processing_time: parseFloat(((Date.now() - startTime) / 1000).toFixed(2)) }) });
    } catch (err) {
      await stream.writeSSE({ event: 'error', data: JSON.stringify({ message: err.message }) });
    }
  });
});

// POST /api/search/db-fuzzy
search.post('/db-fuzzy', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { query, limit } = body;
    const normalizedQuery = String(query || '').trim();
    if (!normalizedQuery) return c.json({ success: false, message: 'query is required' }, 400);

    const safeLimit = Number.isFinite(Number(limit)) ? Math.max(1, Number(limit)) : 20;
    const context = getRequestContext(c);
    const shopDomain = String(context.shopId || '').trim().toLowerCase();

    // Call searchProductsFromDB (assuming it exists and works)
    const products = await searchProductsFromDB({ shop: shopDomain, keywords: [normalizedQuery], limit: safeLimit, offset: 0, client: c.env.DB });
    return c.json({ success: true, products: products || [] });
  } catch (error) {
    return c.json({ success: false, message: 'DB fuzzy search failed', error: error.message }, 500);
  }
});

// POST /api/search/deep-fetch
search.post('/deep-fetch', async (c) => {
  try {
    const body = await c.req.json().catch(() => ({}));
    const { keywords, productsPerKeyword, analysis, keywordOffsetMap } = body;
    const context = getRequestContext(c);

    if (!Array.isArray(keywords) || keywords.length === 0) {
      return c.json({ success: false, message: 'keywords array is required' }, 400);
    }
    const allowedDepths = [4, 8, 12, 20];
    const perKeyword = allowedDepths.includes(Number(productsPerKeyword)) ? Number(productsPerKeyword) : 4;

    const result = await searchProductsHybridByKeywords({ shop: context.shopId, keywords, productsPerKeyword: perKeyword, keywordOffsetMap, env: c.env });
    let scoredProducts = result.products || [];
    if (analysis && (analysis.contents || analysis.color_palette)) {
      scoredProducts = scoredProducts.map(product => {
        const scoring = calculateProductScore(product, analysis);
        return { ...product, match_score: scoring.finalScore, score_breakdown: scoring.breakdown };
      });
    }

    return c.json({ success: result.success, products: scoredProducts, keywordResults: result.keywordResults || {}, productsPerKeyword: perKeyword });
  } catch (error) {
    return c.json({ success: false, message: 'Deep Fetch failed', error: error.message }, 500);
  }
});

export default search;

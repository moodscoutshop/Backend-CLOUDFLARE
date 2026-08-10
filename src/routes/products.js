import { Hono } from 'hono';
import { explainProductRelevance } from '../services/gemini-service.js';

const products = new Hono();

// POST /api/product/relevance
products.post('/relevance', async (c) => {
  const body = await c.req.json().catch(() => ({}));
  const { searchQuery, visualContext, keywords, product } = body;
  
  const effectiveContext = searchQuery || visualContext || '';
  
  if (!effectiveContext) {
    return c.json({ success: false, message: 'searchQuery or visualContext is required' }, 400);
  }
  
  if (!product || !product.name) {
    return c.json({ success: false, message: 'product with name is required' }, 400);
  }
  
  try {
    const explanation = await explainProductRelevance(
      effectiveContext,
      keywords || [],
      product,
      !!visualContext,
      c.env
    );
    
    return c.json({ success: true, explanation });
  } catch (error) {
    console.error('❌ Error generating relevance explanation:', error.message);
    return c.json({ success: false, message: 'Failed to generate explanation', error: error.message }, 500);
  }
});

export default products;

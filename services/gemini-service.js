/**
 * Vision AI Service for MoodScout
 * Uses OpenRouter API to analyze Pinterest board images
 * Supports multiple models with automatic fallback on rate limiting 
 */

const fetch = require('node-fetch');
const fs = require('fs');
const path = require('path');

// OpenRouter API configuration
const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1/chat/completions';

// Vision models in order of preference (paid models for reliability)
const VISION_MODELS = [
  'google/gemini-2.0-flash-001',  // Primary - Gemini 2.0 Flash (paid, reliable, vision capable)
  //'google/gemini-2.0-flash-lite-001',
];

// Retry configuration
const MAX_RETRIES = 3;
const INITIAL_RETRY_DELAY = 2000; // 2 seconds
const API_REQUEST_TIMEOUT = 30000; // 30 seconds timeout for API requests

/**
 * Sleep helper for retry delays
 * @param {number} ms - Milliseconds to sleep
 */
function sleep(ms) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

/**
 * Convert image file to base64 data URL
 * @param {string} imagePath - Path to the image file
 * @returns {string} Base64 data URL
 */
function imageToBase64DataUrl(imagePath) {
  const imageBuffer = fs.readFileSync(imagePath);
  const base64 = imageBuffer.toString('base64');
  const ext = path.extname(imagePath).toLowerCase();
  
  const mimeTypes = {
    '.jpg': 'image/jpeg',
    '.jpeg': 'image/jpeg',
    '.png': 'image/png',
    '.gif': 'image/gif',
    '.webp': 'image/webp'
  };
  
  const mimeType = mimeTypes[ext] || 'image/jpeg';
  return `data:${mimeType};base64,${base64}`;
}

/**
 * Convert image buffer to base64 data URL (for in-memory processing)
 * @param {Buffer} imageBuffer - Image buffer
 * @param {string} mimeType - MIME type (default: image/jpeg)
 * @returns {string} Base64 data URL
 */
function bufferToBase64DataUrl(imageBuffer, mimeType = 'image/jpeg') {
  const base64 = imageBuffer.toString('base64');
  return `data:${mimeType};base64,${base64}`;
}

/**
 * Make text-only API request to Gemini (no images)
 * @param {string} model - Model identifier
 * @param {string} prompt - Text prompt
 * @param {string} apiKey - OpenRouter API key
 * @returns {Promise<Object>} API response
 */
async function callTextModel(model, prompt, apiKey) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT);

  try {
    const response = await fetch(OPENROUTER_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://moodscout.shop',
        'X-Title': 'MoodScout'
      },
      body: JSON.stringify({
        model: model,
        messages: [
          {
            role: 'user',
            content: prompt
          }
        ],
        max_tokens: 200,
        temperature: 0.5
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);
    return response;
  } catch (error) {
    clearTimeout(timeoutId);
    if (error.name === 'AbortError') {
      throw new Error(`API request timed out after ${API_REQUEST_TIMEOUT / 1000} seconds`);
    }
    throw error;
  }
}

/**
 * Make API request to a specific model
 * @param {string} model - Model identifier
 * @param {string} imageDataUrl - Base64 image data URL
 * @param {string} prompt - Analysis prompt
 * @param {string} apiKey - OpenRouter API key
 * @returns {Promise<Object>} API response
 */
async function callVisionModel(model, imageDataUrl, prompt, apiKey) {
  const controller = new AbortController();
  const timeoutId = setTimeout(() => controller.abort(), API_REQUEST_TIMEOUT);

  try {
    const response = await fetch(OPENROUTER_API_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Authorization': `Bearer ${apiKey}`,
        'HTTP-Referer': 'https://moodscout.shop',
        'X-Title': 'MoodScout'
      },
      body: JSON.stringify({
        model: model,
        messages: [
          {
            role: 'user',
            content: [
              {
                type: 'text',
                text: prompt
              },
              {
                type: 'image_url',
                image_url: {
                  url: imageDataUrl
                }
              }
            ]
          }
        ],
        max_tokens: 1000,
        temperature: 0.3
      }),
      signal: controller.signal
    });

    clearTimeout(timeoutId);
    return response;
  } catch (error) {
    clearTimeout(timeoutId);
    if (error.name === 'AbortError') {
      throw new Error(`API request timed out after ${API_REQUEST_TIMEOUT / 1000} seconds`);
    }
    throw error;
  }
}

/**
 * Analyze a combined grid image using Vision AI with retry and fallback
 * @param {string} gridImagePath - Path to the combined grid image
 * @returns {Promise<Object>} Analysis result with category, theme, contents, color_palette, summary
 */
async function analyzeImageWithGemini(gridImagePath) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY not found in environment variables');
  }
  
  // Convert image to base64
  const imageDataUrl = imageToBase64DataUrl(gridImagePath);
  
  // Construct the prompt
  const analysisPrompt = `Analyze this mood board image and provide a JSON response with the following structure. Be concise and specific. Focus on identifying products, items, and styles that could be searched for on an e-commerce platform.

Return ONLY valid JSON in this exact format (no markdown, no code blocks, just pure JSON):
{
  "category": "Main category (e.g., Home Decor, Fashion, Art, Jewelry, etc.)",
  "theme": "Overall theme/style in 2-4 words (e.g., minimalist scandinavian, bohemian vintage)",
  "contents": ["item1", "item2", "item3", "item4", "item5"],
  "color_palette": ["color1", "color2", "color3", "color4"],
  "summary": "A brief 1-2 sentence summary of the overall aesthetic and mood"
}

For "contents", list 5-8 specific, searchable product types or items visible in the images (e.g., "wooden shelf", "macrame wall hanging", "ceramic vase", "linen throw pillow").
For "color_palette", list 3-5 dominant colors using common color names.`;

  let lastError = null;
  
  // Try each model with retries
  for (const model of VISION_MODELS) {
    console.log(`🤖 Trying model: ${model}`);
    
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        console.log(`   Attempt ${attempt}/${MAX_RETRIES}...`);
        
        const response = await callVisionModel(model, imageDataUrl, analysisPrompt, apiKey);
        
        console.log(`   📡 Response Status: ${response.status}`);
        
        // Handle rate limiting
        if (response.status === 429) {
          const errorData = await response.text();
          console.log(`   ⚠️ Rate limited on ${model}`);
          
          if (attempt < MAX_RETRIES) {
            const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
            console.log(`   ⏳ Waiting ${delay/1000}s before retry...`);
            await sleep(delay);
            continue;
          }
          
          // Move to next model after max retries
          lastError = new Error(`Rate limited: ${errorData}`);
          break;
        }
        
        // Handle other errors
        if (!response.ok) {
          const errorText = await response.text();
          console.error(`   ❌ API error: ${errorText}`);
          lastError = new Error(`API error: ${response.status} - ${errorText}`);
          
          if (attempt < MAX_RETRIES) {
            const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
            await sleep(delay);
            continue;
          }
          break;
        }
        
        // Success! Parse the response
        const data = await response.json();
        const content = data.choices?.[0]?.message?.content;
        
        if (!content) {
          throw new Error('No content in API response');
        }
        
        console.log(`   ✅ Got response from ${model}`);
        
        // Parse JSON from response
        let jsonContent = content;
        
        // Remove markdown code blocks if present
        const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (jsonMatch) {
          jsonContent = jsonMatch[1].trim();
        }
        
        // Try to find JSON object in the response
        const jsonObjectMatch = jsonContent.match(/\{[\s\S]*\}/);
        if (jsonObjectMatch) {
          jsonContent = jsonObjectMatch[0];
        }
        
        const analysis = JSON.parse(jsonContent);
        
        // Validate and fill missing fields
        const requiredFields = ['category', 'theme', 'contents', 'color_palette', 'summary'];
        for (const field of requiredFields) {
          if (!analysis[field]) {
            console.warn(`   ⚠️ Missing field: ${field}`);
            analysis[field] = field === 'contents' || field === 'color_palette' ? [] : 'Unknown';
          }
        }
        
        // Ensure arrays
        if (!Array.isArray(analysis.contents)) {
          analysis.contents = [analysis.contents].filter(Boolean);
        }
        if (!Array.isArray(analysis.color_palette)) {
          analysis.color_palette = [analysis.color_palette].filter(Boolean);
        }
        
        // Add model info
        analysis.model_used = model;
        
        console.log('✅ Vision analysis complete:');
        console.log(`   Model: ${model}`);
        console.log(`   Category: ${analysis.category}`);
        console.log(`   Theme: ${analysis.theme}`);
        console.log(`   Contents: ${analysis.contents.join(', ')}`);
        console.log(`   Colors: ${analysis.color_palette.join(', ')}`);
        
        return analysis;
        
      } catch (parseError) {
        console.error(`   ❌ Parse error: ${parseError.message}`);
        lastError = parseError;
        
        if (attempt < MAX_RETRIES) {
          const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
          await sleep(delay);
        }
      }
    }
    
    console.log(`   ⏭️ Moving to next model...`);
  }
  
  // All models failed - return fallback
  console.error('❌ All vision models failed:', lastError?.message);
  console.log('⚠️ Using fallback values');
  
  return {
    category: 'General',
    theme: 'mixed style',
    contents: ['home decor', 'accessories'],
    color_palette: ['neutral', 'earth tones'],
    summary: 'Unable to analyze image. Using default values.',
    error: lastError?.message,
    model_used: 'fallback'
  };
}

/**
 * Analyze multiple images by creating a grid and sending to Gemini
 * This is a wrapper that expects the grid to already be created
 * @param {string} gridImagePath - Path to the pre-created grid image
 * @returns {Promise<Object>} Analysis result
 */
async function analyzePinterestBoard(gridImagePath) {
  return await analyzeImageWithGemini(gridImagePath);
}

/**
 * Analyze an image buffer using Vision AI (for in-memory/Vercel processing)
 * @param {Buffer} imageBuffer - Image buffer
 * @returns {Promise<Object>} Analysis result with category, theme, contents, color_palette, summary
 */
async function analyzeImageBufferWithGemini(imageBuffer) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY not found in environment variables');
  }
  
  // Convert buffer to base64
  const imageDataUrl = bufferToBase64DataUrl(imageBuffer);
  
  // Construct the prompt
  const analysisPrompt = `Analyze this mood board image and provide a JSON response with the following structure. Be concise and specific. Focus on identifying products, items, and styles that could be searched for on an e-commerce platform.

Return ONLY valid JSON in this exact format (no markdown, no code blocks, just pure JSON):
{
  "category": "Main category (e.g., Home Decor, Fashion, Art, Jewelry, etc.)",
  "theme": "Overall theme/style in 2-4 words (e.g., minimalist scandinavian, bohemian vintage)",
  "contents": ["item1", "item2", "item3", "item4", "item5"],
  "color_palette": ["color1", "color2", "color3", "color4"],
  "summary": "A brief 1-2 sentence summary of the overall aesthetic and mood"
}

For "contents", list 5-8 specific, searchable product types or items visible in the images (e.g., "wooden shelf", "macrame wall hanging", "ceramic vase", "linen throw pillow").
For "color_palette", list 3-5 dominant colors using common color names.`;

  let lastError = null;
  
  // Try each model with retries
  for (const model of VISION_MODELS) {
    console.log(`🤖 Trying model: ${model} (buffer mode)`);
    
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        console.log(`   Attempt ${attempt}/${MAX_RETRIES}...`);
        
        const response = await callVisionModel(model, imageDataUrl, analysisPrompt, apiKey);
        
        console.log(`   📡 Response Status: ${response.status}`);
        
        // Handle rate limiting
        if (response.status === 429) {
          const errorData = await response.text();
          console.log(`   ⚠️ Rate limited on ${model}`);
          
          if (attempt < MAX_RETRIES) {
            const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
            console.log(`   ⏳ Waiting ${delay/1000}s before retry...`);
            await sleep(delay);
            continue;
          }
          
          lastError = new Error(`Rate limited: ${errorData}`);
          break;
        }
        
        // Handle other errors
        if (!response.ok) {
          const errorText = await response.text();
          console.error(`   ❌ API error: ${errorText}`);
          lastError = new Error(`API error: ${response.status} - ${errorText}`);
          
          if (attempt < MAX_RETRIES) {
            const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
            await sleep(delay);
            continue;
          }
          break;
        }
        
        // Success! Parse the response
        const data = await response.json();
        const content = data.choices?.[0]?.message?.content;
        
        if (!content) {
          throw new Error('No content in API response');
        }
        
        console.log(`   ✅ Got response from ${model} (buffer mode)`);
        
        // Parse JSON from response
        let jsonContent = content;
        
        // Remove markdown code blocks if present
        const jsonMatch = content.match(/```(?:json)?\s*([\s\S]*?)```/);
        if (jsonMatch) {
          jsonContent = jsonMatch[1].trim();
        }
        
        // Try to find JSON object in the response
        const jsonObjectMatch = jsonContent.match(/\{[\s\S]*\}/);
        if (jsonObjectMatch) {
          jsonContent = jsonObjectMatch[0];
        }
        
        const analysis = JSON.parse(jsonContent);
        
        // Validate and fill missing fields
        const requiredFields = ['category', 'theme', 'contents', 'color_palette', 'summary'];
        for (const field of requiredFields) {
          if (!analysis[field]) {
            console.warn(`   ⚠️ Missing field: ${field}`);
            analysis[field] = field === 'contents' || field === 'color_palette' ? [] : 'Unknown';
          }
        }
        
        // Ensure arrays
        if (!Array.isArray(analysis.contents)) {
          analysis.contents = [analysis.contents].filter(Boolean);
        }
        if (!Array.isArray(analysis.color_palette)) {
          analysis.color_palette = [analysis.color_palette].filter(Boolean);
        }
        
        // Add model info
        analysis.model_used = model;
        
        return analysis;
        
      } catch (parseError) {
        console.error(`   ❌ Parse error: ${parseError.message}`);
        lastError = parseError;
        
        if (attempt < MAX_RETRIES) {
          const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
          await sleep(delay);
        }
      }
    }
  }
  
  // All models failed - return fallback
  console.error('❌ All vision models failed (buffer mode):', lastError?.message);
  
  return {
    category: 'General',
    theme: 'mixed style',
    contents: ['home decor', 'accessories'],
    color_palette: ['neutral', 'earth tones'],
    summary: 'Unable to analyze image. Using default values.',
    error: lastError?.message,
    model_used: 'fallback'
  };
}

/**
 * Generate a short explanation of why a product is relevant to a search query
 * @param {string} searchQuery - User's search query
 * @param {Array<string>} keywords - Keywords/filters used to retrieve the product
 * @param {Object} product - Product metadata (name, description, etc.)
 * @returns {Promise<string>} Short explanation text
 */
async function explainProductRelevance(searchQuery, keywords, product) {
  const apiKey = process.env.OPENROUTER_API_KEY;
  
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY not found in environment variables');
  }

  const keywordsText = Array.isArray(keywords) ? keywords.join(', ') : (keywords || '');
  const productName = product.name || 'this product';
  const productDescription = product.description || '';
  
  const prompt = `Explain why "${productName}" is relevant to the search query "${searchQuery}"${keywordsText ? ` and keywords: ${keywordsText}` : ''}.

Product details: ${productDescription ? productDescription.substring(0, 300) : 'No description available'}

Provide a very short, concise explanation (2-3 sentences maximum) describing:
1. Why this product is being shown
2. How it matches or relates to the search query and keywords

Be specific and helpful. Do not use markdown formatting.`;

  let lastError = null;
  
  // Try each model with retries
  for (const model of VISION_MODELS) {
    console.log(`🤖 Generating relevance explanation with model: ${model}`);
    
    for (let attempt = 1; attempt <= MAX_RETRIES; attempt++) {
      try {
        console.log(`   Attempt ${attempt}/${MAX_RETRIES}...`);
        
        const response = await callTextModel(model, prompt, apiKey);
        
        console.log(`   📡 Response Status: ${response.status}`);
        
        // Handle rate limiting
        if (response.status === 429) {
          const errorData = await response.text();
          console.log(`   ⚠️ Rate limited on ${model}`);
          
          if (attempt < MAX_RETRIES) {
            const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
            console.log(`   ⏳ Waiting ${delay/1000}s before retry...`);
            await sleep(delay);
            continue;
          }
          
          lastError = new Error(`Rate limited: ${errorData}`);
          break;
        }
        
        // Handle other errors
        if (!response.ok) {
          const errorText = await response.text();
          console.error(`   ❌ API error: ${errorText}`);
          lastError = new Error(`API error: ${response.status} - ${errorText}`);
          
          if (attempt < MAX_RETRIES) {
            const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
            await sleep(delay);
            continue;
          }
          break;
        }
        
        // Success! Parse the response
        const data = await response.json();
        const content = data.choices?.[0]?.message?.content;
        
        if (!content) {
          throw new Error('No content in API response');
        }
        
        console.log(`   ✅ Got relevance explanation from ${model}`);
        
        // Clean up the response (remove markdown if present)
        let explanation = content.trim();
        explanation = explanation.replace(/^```[\s\S]*?```/gm, '').trim();
        explanation = explanation.replace(/^["']|["']$/g, '').trim();
        
        return explanation;
        
      } catch (parseError) {
        console.error(`   ❌ Parse error: ${parseError.message}`);
        lastError = parseError;
        
        if (attempt < MAX_RETRIES) {
          const delay = INITIAL_RETRY_DELAY * Math.pow(2, attempt - 1);
          await sleep(delay);
        }
      }
    }
    
    console.log(`   ⏭️ Moving to next model...`);
  }
  
  // All models failed - return fallback
  console.error('❌ All models failed for relevance explanation:', lastError?.message);
  return `This product matches your search for "${searchQuery}"${keywordsText ? ` based on keywords: ${keywordsText}` : ''}.`;
}

module.exports = {
  analyzeImageWithGemini,
  analyzeImageBufferWithGemini,
  analyzePinterestBoard,
  imageToBase64DataUrl,
  bufferToBase64DataUrl,
  explainProductRelevance
};

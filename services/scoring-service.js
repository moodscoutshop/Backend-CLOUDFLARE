/**
 * Scoring Service for MoodScout
 * Enhanced Keyword Matching Algorithm (Option A)
 * Calculates relevance scores for Zart products based on Gemini analysis
 */

/**
 * Normalize text for comparison
 * @param {string} text - Text to normalize
 * @returns {string[]} Array of normalized words
 */
function normalizeText(text) {
  if (!text) return [];
  
  return text
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')  // Remove special characters
    .split(/\s+/)                   // Split by whitespace
    .filter(word => word.length >= 2);  // Keep words with 2+ chars
}

/**
 * Check for partial word match (e.g., "wood" matches "wooden")
 * @param {string} word1 - First word
 * @param {string} word2 - Second word
 * @returns {boolean} True if words partially match
 */
function partialMatch(word1, word2) {
  if (!word1 || !word2) return false;
  const w1 = word1.toLowerCase();
  const w2 = word2.toLowerCase();
  
  // Exact match
  if (w1 === w2) return true;
  
  // One contains the other (at least 3 chars)
  if (w1.length >= 3 && w2.length >= 3) {
    if (w1.includes(w2) || w2.includes(w1)) return true;
  }
  
  // Common stem matching (e.g., "wooden" and "wood")
  const minLen = Math.min(w1.length, w2.length);
  if (minLen >= 3) {
    const stem1 = w1.slice(0, minLen);
    const stem2 = w2.slice(0, minLen);
    if (stem1 === stem2) return true;
  }
  
  return false;
}

/**
 * Calculate content match score (40% weight)
 * Checks how many content items match the product
 * @param {string} productText - Product name and description combined
 * @param {string[]} contents - Content items from Gemini analysis
 * @returns {number} Score 0-100
 */
function calculateContentScore(productText, contents) {
  if (!contents || contents.length === 0) return 0;
  
  const productWords = normalizeText(productText);
  let matches = 0;
  
  for (const content of contents) {
    const contentWords = normalizeText(content);
    
    // Check if any content word matches any product word
    for (const cWord of contentWords) {
      for (const pWord of productWords) {
        if (partialMatch(cWord, pWord)) {
          matches++;
          break;  // Count each content item only once
        }
      }
    }
  }
  
  return Math.min(100, (matches / contents.length) * 100);
}

/**
 * Calculate color match score (25% weight)
 * Checks if product mentions any colors from the palette
 * @param {string} productText - Product name and description combined
 * @param {string[]} colorPalette - Colors from Gemini analysis
 * @returns {number} Score 0-100
 */
function calculateColorScore(productText, colorPalette) {
  if (!colorPalette || colorPalette.length === 0) return 50;  // Neutral if no colors
  
  const productLower = productText.toLowerCase();
  let matches = 0;
  
  // Color synonyms/related words
  const colorSynonyms = {
    'white': ['white', 'ivory', 'cream', 'off-white', 'snow'],
    'black': ['black', 'ebony', 'charcoal', 'onyx'],
    'brown': ['brown', 'tan', 'beige', 'chocolate', 'coffee', 'caramel', 'walnut', 'oak', 'wood'],
    'green': ['green', 'olive', 'sage', 'forest', 'mint', 'emerald', 'moss'],
    'blue': ['blue', 'navy', 'turquoise', 'teal', 'azure', 'cobalt', 'sky'],
    'red': ['red', 'burgundy', 'crimson', 'maroon', 'ruby', 'wine'],
    'pink': ['pink', 'blush', 'rose', 'coral', 'salmon'],
    'yellow': ['yellow', 'gold', 'golden', 'mustard', 'amber', 'honey'],
    'orange': ['orange', 'rust', 'terracotta', 'copper', 'peach'],
    'purple': ['purple', 'violet', 'lavender', 'plum', 'mauve'],
    'gray': ['gray', 'grey', 'silver', 'slate', 'charcoal'],
    'neutral': ['neutral', 'natural', 'earth', 'earthy', 'nude', 'beige', 'taupe']
  };
  
  for (const color of colorPalette) {
    const colorLower = color.toLowerCase();
    
    // Direct match
    if (productLower.includes(colorLower)) {
      matches++;
      continue;
    }
    
    // Check synonyms
    for (const [baseColor, synonyms] of Object.entries(colorSynonyms)) {
      if (colorLower.includes(baseColor) || synonyms.some(s => colorLower.includes(s))) {
        // Check if any synonym is in product
        if (synonyms.some(s => productLower.includes(s))) {
          matches++;
          break;
        }
      }
    }
  }
  
  return Math.min(100, (matches / colorPalette.length) * 100);
}

/**
 * Calculate category match score (20% weight)
 * Checks if product category matches the board category
 * @param {string} productText - Product name and description combined
 * @param {string} category - Category from Gemini analysis
 * @returns {number} Score 0-100
 */
function calculateCategoryScore(productText, category) {
  if (!category) return 50;  // Neutral if no category
  
  const productLower = productText.toLowerCase();
  const categoryWords = normalizeText(category);
  
  // Category keywords mapping
  const categoryKeywords = {
    'home decor': ['home', 'decor', 'decoration', 'interior', 'living', 'room', 'house', 'wall', 'shelf'],
    'fashion': ['fashion', 'clothing', 'clothes', 'wear', 'dress', 'shirt', 'pants', 'outfit'],
    'jewelry': ['jewelry', 'necklace', 'bracelet', 'ring', 'earring', 'pendant', 'gold', 'silver'],
    'art': ['art', 'painting', 'print', 'canvas', 'poster', 'illustration', 'artwork'],
    'craft': ['craft', 'handmade', 'diy', 'supplies', 'material'],
    'kitchen': ['kitchen', 'cooking', 'baking', 'utensil', 'dish', 'bowl', 'plate'],
    'garden': ['garden', 'plant', 'outdoor', 'patio', 'planter', 'pot'],
    'furniture': ['furniture', 'chair', 'table', 'desk', 'bed', 'sofa', 'cabinet']
  };
  
  // Check for exact category word match
  for (const cWord of categoryWords) {
    if (productLower.includes(cWord)) {
      return 100;  // Exact match
    }
  }
  
  // Check category keywords
  for (const [cat, keywords] of Object.entries(categoryKeywords)) {
    const categoryLower = category.toLowerCase();
    if (categoryLower.includes(cat) || keywords.some(k => categoryLower.includes(k))) {
      // Check if any keyword is in product
      if (keywords.some(k => productLower.includes(k))) {
        return 75;  // Partial match via keywords
      }
    }
  }
  
  return 25;  // No match
}

/**
 * Calculate theme match score (15% weight)
 * Checks if product matches the theme/style
 * @param {string} productText - Product name and description combined
 * @param {string} theme - Theme from Gemini analysis
 * @returns {number} Score 0-100
 */
function calculateThemeScore(productText, theme) {
  if (!theme) return 50;  // Neutral if no theme
  
  const productLower = productText.toLowerCase();
  const themeWords = normalizeText(theme);
  
  // Theme/style keywords
  const themeKeywords = {
    'minimalist': ['minimalist', 'minimal', 'simple', 'clean', 'modern', 'sleek'],
    'bohemian': ['bohemian', 'boho', 'eclectic', 'free-spirited', 'hippie'],
    'vintage': ['vintage', 'retro', 'antique', 'classic', 'old-fashioned', 'nostalgic'],
    'rustic': ['rustic', 'farmhouse', 'country', 'barn', 'cabin', 'lodge'],
    'scandinavian': ['scandinavian', 'nordic', 'hygge', 'cozy', 'scandanavian'],
    'industrial': ['industrial', 'urban', 'loft', 'metal', 'pipe', 'warehouse'],
    'coastal': ['coastal', 'beach', 'nautical', 'ocean', 'sea', 'marine'],
    'contemporary': ['contemporary', 'modern', 'current', 'trendy', 'stylish'],
    'traditional': ['traditional', 'classic', 'timeless', 'elegant', 'formal']
  };
  
  let matches = 0;
  
  // Check direct theme word match
  for (const tWord of themeWords) {
    if (productLower.includes(tWord)) {
      matches++;
    }
  }
  
  // Check theme keywords
  for (const [style, keywords] of Object.entries(themeKeywords)) {
    const themeLower = theme.toLowerCase();
    if (themeLower.includes(style) || keywords.some(k => themeLower.includes(k))) {
      if (keywords.some(k => productLower.includes(k))) {
        matches++;
      }
    }
  }
  
  if (matches === 0) return 25;
  if (matches === 1) return 50;
  if (matches === 2) return 75;
  return 100;
}

/**
 * Calculate overall match score for a product
 * Uses Option A: Enhanced Keyword Matching
 * 
 * Weights:
 * - Content Match: 40%
 * - Color Match: 25%
 * - Category Match: 20%
 * - Theme Match: 15%
 * 
 * @param {Object} product - Product object with name and description
 * @param {Object} analysis - Gemini analysis result
 * @returns {Object} Scoring details
 */
function calculateProductScore(product, analysis) {
  // Combine product name and description for matching
  const productText = [
    product.name || product.title || '',
    product.description || ''
  ].join(' ');
  
  // Debug: log what we're scoring
  console.log(`   📝 Scoring: "${productText.substring(0, 50)}..."`);
  console.log(`      vs Contents: ${analysis.contents?.join(', ')}`);
  console.log(`      vs Colors: ${analysis.color_palette?.join(', ')}`);
  console.log(`      vs Category: ${analysis.category}`);
  console.log(`      vs Theme: ${analysis.theme}`);
  
  // Calculate individual scores
  const contentScore = calculateContentScore(productText, analysis.contents);
  const colorScore = calculateColorScore(productText, analysis.color_palette);
  const categoryScore = calculateCategoryScore(productText, analysis.category);
  const themeScore = calculateThemeScore(productText, analysis.theme);
  
  // Debug: log individual scores
  console.log(`      Content: ${contentScore}, Color: ${colorScore}, Category: ${categoryScore}, Theme: ${themeScore}`);
  
  // Calculate weighted final score
  const finalScore = (
    (contentScore * 0.40) +
    (colorScore * 0.25) +
    (categoryScore * 0.20) +
    (themeScore * 0.15)
  );
  
  console.log(`      Final: ${finalScore.toFixed(2)}`);
  
  return {
    finalScore: Math.round(finalScore * 100) / 100,
    breakdown: {
      content: Math.round(contentScore),
      color: Math.round(colorScore),
      category: Math.round(categoryScore),
      theme: Math.round(themeScore)
    }
  };
}

/**
 * Score and rank multiple products
 * @param {Object[]} products - Array of products
 * @param {Object} analysis - Gemini analysis result
 * @returns {Object[]} Scored and sorted products
 */
function scoreAndRankProducts(products, analysis) {
  const scoredProducts = products.map(product => {
    const scoring = calculateProductScore(product, analysis);
    return {
      ...product,
      matchScore: scoring.finalScore,
      scoreBreakdown: scoring.breakdown
    };
  });
  
  // Sort by score descending
  scoredProducts.sort((a, b) => b.matchScore - a.matchScore);
  
  return scoredProducts;
}

module.exports = {
  calculateProductScore,
  scoreAndRankProducts,
  calculateContentScore,
  calculateColorScore,
  calculateCategoryScore,
  calculateThemeScore,
  normalizeText,
  partialMatch
};

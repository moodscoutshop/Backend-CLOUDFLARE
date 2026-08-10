/**
 * Image Grid Service for MoodScout — Cloudflare Workers Edition
 *
 * Sharp is NOT available on Workers, so grid compositing is replaced with
 * a multi-image approach: images are sent individually to Gemini rather
 * than composited into a single grid image.
 *
 * This service now provides utility functions for multi-image handling.
 */

/**
 * Calculate optimal grid dimensions for a given number of images
 * Uses a 4-column layout with dynamic rows
 * @param {number} imageCount - Number of images
 * @returns {Object} { cols, rows }
 */
export function calculateGridDimensions(imageCount) {
  if (imageCount <= 0) return { cols: 0, rows: 0 };
  if (imageCount === 1) return { cols: 1, rows: 1 };

  // Use max 4 columns
  const maxCols = 4;
  const cols = Math.min(imageCount, maxCols);
  const rows = Math.ceil(imageCount / cols);

  return { cols, rows };
}

/**
 * Prepare multiple image buffers for analysis.
 * On Workers, instead of compositing into a grid, we return the individual
 * buffers packaged for the multi-image Gemini API call.
 *
 * @param {Array<Uint8Array|ArrayBuffer>} imageBuffers - Array of image data
 * @param {Object} options - Optional configuration (kept for API compat)
 * @returns {Promise<Object>} Result with image data for analysis
 */
export async function createImageGridFromBuffers(imageBuffers, options = {}) {
  // Filter out null/undefined buffers
  const validBuffers = imageBuffers.filter(b => b && (b instanceof Uint8Array || b instanceof ArrayBuffer || (typeof Buffer !== 'undefined' && Buffer.isBuffer(b))));

  if (validBuffers.length === 0) {
    throw new Error('No valid image buffers found');
  }

  console.log(`📐 Preparing ${validBuffers.length} images for analysis...`);

  const { cols, rows } = calculateGridDimensions(validBuffers.length);

  // Return the images packaged for multi-image analysis
  // The caller will pass these to analyzeMultipleImagesWithGemini
  return {
    success: true,
    // For backward compatibility, also provide gridBuffer as the first image
    gridBuffer: validBuffers[0] instanceof Uint8Array ? validBuffers[0] : new Uint8Array(validBuffers[0]),
    // NEW: All individual image buffers for multi-image analysis
    imageBuffers: validBuffers.map(b => b instanceof Uint8Array ? b : new Uint8Array(b)),
    dimensions: { cols, rows },
    imageCount: validBuffers.length,
  };
}

/**
 * Check if running on Cloudflare Workers (always true in this version).
 * Kept for backward compatibility with code that checks isVercel().
 * @returns {boolean}
 */
export function isVercel() {
  return true; // Always use in-memory mode on Workers
}

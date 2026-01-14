/**
 * Image Grid Service for MoodScout
 * Creates dynamic image grids from Pinterest board images using Sharp
 * Supports in-memory processing for Vercel deployment
 */

const sharp = require('sharp');
const fs = require('fs');
const path = require('path');

/**
 * Check if running on Vercel
 */
function isVercel() {
  return process.env.VERCEL === 'true' || process.env.AWS_LAMBDA_FUNCTION_NAME;
}

/**
 * Calculate optimal grid dimensions for a given number of images
 * Uses a 4-column layout with dynamic rows
 * @param {number} imageCount - Number of images
 * @returns {Object} { cols, rows }
 */
function calculateGridDimensions(imageCount) {
  if (imageCount <= 0) return { cols: 0, rows: 0 };
  if (imageCount === 1) return { cols: 1, rows: 1 };
  
  // Use max 4 columns
  const maxCols = 4;
  const cols = Math.min(imageCount, maxCols);
  const rows = Math.ceil(imageCount / cols);
  
  return { cols, rows };
}

/**
 * Create a grid image from multiple images (file paths)
 * @param {string[]} imagePaths - Array of paths to images
 * @param {string} outputPath - Path to save the combined grid image
 * @param {Object} options - Optional configuration
 * @returns {Promise<Object>} Result with grid info
 */
async function createImageGrid(imagePaths, outputPath, options = {}) {
  const {
    cellWidth = 300,    // Width of each cell in pixels
    cellHeight = 300,   // Height of each cell in pixels
    padding = 5,        // Padding between images
    backgroundColor = { r: 255, g: 255, b: 255, alpha: 1 } // White background
  } = options;

  // Filter out non-existent files
  const validPaths = imagePaths.filter(p => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  });

  if (validPaths.length === 0) {
    throw new Error('No valid image files found');
  }

  console.log(`📐 Creating grid from ${validPaths.length} images...`);

  // If only 1 image, just resize and return it
  if (validPaths.length === 1) {
    console.log('   Single image - resizing only');
    await sharp(validPaths[0])
      .resize(cellWidth * 2, cellHeight * 2, { fit: 'cover' })
      .toFile(outputPath);
    
    return {
      success: true,
      gridPath: outputPath,
      dimensions: { cols: 1, rows: 1 },
      imageCount: 1
    };
  }

  // Calculate grid dimensions
  const { cols, rows } = calculateGridDimensions(validPaths.length);
  
  // Calculate total dimensions
  const totalWidth = (cellWidth * cols) + (padding * (cols + 1));
  const totalHeight = (cellHeight * rows) + (padding * (rows + 1));

  console.log(`   Grid: ${cols}x${rows} (${totalWidth}x${totalHeight}px)`);

  // Prepare composite array
  const composites = [];

  for (let i = 0; i < validPaths.length; i++) {
    const imagePath = validPaths[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    
    const x = padding + (col * (cellWidth + padding));
    const y = padding + (row * (cellHeight + padding));

    try {
      // Resize each image to fit the cell
      const resizedBuffer = await sharp(imagePath)
        .resize(cellWidth, cellHeight, { 
          fit: 'cover',
          position: 'center'
        })
        .toBuffer();

      composites.push({
        input: resizedBuffer,
        left: x,
        top: y
      });
    } catch (err) {
      console.warn(`   ⚠️ Could not process image ${i + 1}: ${err.message}`);
    }
  }

  if (composites.length === 0) {
    throw new Error('Failed to process any images');
  }

  // Create the grid
  await sharp({
    create: {
      width: totalWidth,
      height: totalHeight,
      channels: 4,
      background: backgroundColor
    }
  })
    .composite(composites)
    .jpeg({ quality: 85 })
    .toFile(outputPath);

  console.log(`   ✅ Grid saved to: ${outputPath}`);

  return {
    success: true,
    gridPath: outputPath,
    dimensions: { cols, rows },
    imageCount: composites.length,
    totalSize: { width: totalWidth, height: totalHeight }
  };
}

/**
 * Create a grid image from image buffers (In-Memory for Vercel)
 * @param {Buffer[]} imageBuffers - Array of image buffers
 * @param {Object} options - Optional configuration
 * @returns {Promise<Buffer>} Combined grid image as buffer
 */
async function createImageGridFromBuffers(imageBuffers, options = {}) {
  const {
    cellWidth = 300,
    cellHeight = 300,
    padding = 5,
    backgroundColor = { r: 255, g: 255, b: 255, alpha: 1 }
  } = options;

  // Filter out null/undefined buffers
  const validBuffers = imageBuffers.filter(b => b && Buffer.isBuffer(b));

  if (validBuffers.length === 0) {
    throw new Error('No valid image buffers found');
  }

  console.log(`📐 Creating in-memory grid from ${validBuffers.length} buffers...`);

  // If only 1 image, just resize and return it
  if (validBuffers.length === 1) {
    console.log('   Single image - resizing only');
    const resizedBuffer = await sharp(validBuffers[0])
      .resize(cellWidth * 2, cellHeight * 2, { fit: 'cover' })
      .jpeg({ quality: 85 })
      .toBuffer();
    
    return {
      success: true,
      gridBuffer: resizedBuffer,
      dimensions: { cols: 1, rows: 1 },
      imageCount: 1
    };
  }

  // Calculate grid dimensions
  const { cols, rows } = calculateGridDimensions(validBuffers.length);
  
  // Calculate total dimensions
  const totalWidth = (cellWidth * cols) + (padding * (cols + 1));
  const totalHeight = (cellHeight * rows) + (padding * (rows + 1));

  console.log(`   Grid: ${cols}x${rows} (${totalWidth}x${totalHeight}px)`);

  // Prepare composite array
  const composites = [];

  for (let i = 0; i < validBuffers.length; i++) {
    const imageBuffer = validBuffers[i];
    const col = i % cols;
    const row = Math.floor(i / cols);
    
    const x = padding + (col * (cellWidth + padding));
    const y = padding + (row * (cellHeight + padding));

    try {
      // Resize each image to fit the cell
      const resizedBuffer = await sharp(imageBuffer)
        .resize(cellWidth, cellHeight, { 
          fit: 'cover',
          position: 'center'
        })
        .toBuffer();

      composites.push({
        input: resizedBuffer,
        left: x,
        top: y
      });
    } catch (err) {
      console.warn(`   ⚠️ Could not process buffer ${i + 1}: ${err.message}`);
    }
  }

  if (composites.length === 0) {
    throw new Error('Failed to process any image buffers');
  }

  // Create the grid in memory
  const gridBuffer = await sharp({
    create: {
      width: totalWidth,
      height: totalHeight,
      channels: 4,
      background: backgroundColor
    }
  })
    .composite(composites)
    .jpeg({ quality: 85 })
    .toBuffer();

  console.log(`   ✅ Grid created in memory (${gridBuffer.length} bytes)`);

  return {
    success: true,
    gridBuffer: gridBuffer,
    dimensions: { cols, rows },
    imageCount: composites.length,
    totalSize: { width: totalWidth, height: totalHeight }
  };
}

/**
 * Create a grid from images in a directory
 * @param {string} imageDir - Directory containing images
 * @param {string} outputPath - Path to save the combined grid image
 * @param {number} maxImages - Maximum number of images to include (default 16)
 * @returns {Promise<Object>} Result with grid info
 */
async function createGridFromDirectory(imageDir, outputPath, maxImages = 16) {
  // Get all image files in the directory
  const supportedExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  
  let files;
  try {
    files = fs.readdirSync(imageDir)
      .filter(file => {
        const ext = path.extname(file).toLowerCase();
        return supportedExtensions.includes(ext);
      })
      .slice(0, maxImages)
      .map(file => path.join(imageDir, file));
  } catch (err) {
    throw new Error(`Failed to read directory: ${err.message}`);
  }

  if (files.length === 0) {
    throw new Error('No image files found in directory');
  }

  console.log(`📁 Found ${files.length} images in ${imageDir}`);
  
  return await createImageGrid(files, outputPath);
}

/**
 * Get list of images from a directory
 * @param {string} imageDir - Directory containing images
 * @param {number} maxImages - Maximum number of images to return
 * @returns {string[]} Array of image paths
 */
function getImagesFromDirectory(imageDir, maxImages = 16) {
  const supportedExtensions = ['.jpg', '.jpeg', '.png', '.gif', '.webp'];
  
  try {
    return fs.readdirSync(imageDir)
      .filter(file => {
        const ext = path.extname(file).toLowerCase();
        return supportedExtensions.includes(ext);
      })
      .slice(0, maxImages)
      .map(file => path.join(imageDir, file));
  } catch (err) {
    console.error(`Failed to read directory: ${err.message}`);
    return [];
  }
}

module.exports = {
  createImageGrid,
  createImageGridFromBuffers,
  createGridFromDirectory,
  calculateGridDimensions,
  getImagesFromDirectory,
  isVercel,
};


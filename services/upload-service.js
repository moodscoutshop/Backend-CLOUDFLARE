/**
 * Cloudinary upload service.
 *
 * Used by the blog admin to upload cover images and inline article images.
 * The backend filesystem is ephemeral (Vercel serverless), so we never write
 * uploads to disk — buffers are streamed straight to Cloudinary, which returns
 * a permanent CDN URL stored in the DB.
 *
 * Required env vars:
 *   CLOUDINARY_CLOUD_NAME
 *   CLOUDINARY_API_KEY
 *   CLOUDINARY_API_SECRET
 */

const cloudinary = require('cloudinary').v2;
const logger = require('../utils/logger');

let configured = false;

function ensureConfigured() {
  if (configured) return true;
  const { CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, CLOUDINARY_API_SECRET } = process.env;
  if (!CLOUDINARY_CLOUD_NAME || !CLOUDINARY_API_KEY || !CLOUDINARY_API_SECRET) {
    return false;
  }
  cloudinary.config({
    cloud_name: CLOUDINARY_CLOUD_NAME,
    api_key: CLOUDINARY_API_KEY,
    api_secret: CLOUDINARY_API_SECRET,
    secure: true,
  });
  configured = true;
  return true;
}

/**
 * Upload an in-memory image buffer to Cloudinary.
 * @param {Buffer} buffer raw image bytes (from multer memoryStorage)
 * @param {object} [opts]
 * @param {string} [opts.folder] target folder, defaults to 'moodscout/blog'
 * @param {string} [opts.filename] desired public_id (without extension)
 * @returns {Promise<{ url: string, publicId: string, width: number, height: number }>}
 */
function uploadImageBuffer(buffer, opts = {}) {
  if (!ensureConfigured()) {
    return Promise.reject(new Error('Cloudinary is not configured. Set CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET.'));
  }
  const folder = opts.folder || 'moodscout/blog';
  return new Promise((resolve, reject) => {
    const stream = cloudinary.uploader.upload_stream(
      {
        folder,
        resource_type: 'image',
        public_id: opts.filename,
        overwrite: true,
      },
      (error, result) => {
        if (error) {
          logger.error('❌ Cloudinary upload error:', error.message);
          return reject(error);
        }
        resolve({
          url: result.secure_url,
          publicId: result.public_id,
          width: result.width,
          height: result.height,
        });
      }
    );
    stream.end(buffer);
  });
}

/**
 * Delete an image from Cloudinary by its public_id.
 */
async function deleteImage(publicId) {
  if (!ensureConfigured() || !publicId) return false;
  try {
    await cloudinary.uploader.destroy(publicId);
    return true;
  } catch (error) {
    logger.error('❌ Cloudinary delete error:', error.message);
    return false;
  }
}

module.exports = { uploadImageBuffer, deleteImage, ensureConfigured };

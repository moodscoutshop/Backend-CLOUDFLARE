/**
 * Cloudinary upload service — Cloudflare Workers Edition.
 *
 * The official `cloudinary` Node.js SDK relies heavily on Node streams and fs,
 * which are not fully compatible with Workers. Instead, this uses the Cloudinary
 * direct REST API to upload images and generate signatures via Web Crypto.
 */

import { sha1Hex } from '../utils/crypto.js';

let configured = false;
let cloudinaryConfig = null;

export function ensureConfigured(env = {}) {
  if (configured) return true;

  const cloudName = env.CLOUDINARY_CLOUD_NAME;
  const apiKey = env.CLOUDINARY_API_KEY;
  const apiSecret = env.CLOUDINARY_API_SECRET;

  if (!cloudName || !apiKey || !apiSecret) {
    return false;
  }

  cloudinaryConfig = { cloudName, apiKey, apiSecret };
  configured = true;
  return true;
}

/**
 * Upload an image (as File, Blob, ArrayBuffer, or base64) to Cloudinary via REST API.
 * 
 * @param {Blob|File|string} fileData - The file to upload.
 * @param {object} opts - Additional options
 * @param {object} env - Cloudflare environment bindings
 * @returns {Promise<{ url: string, publicId: string, width: number, height: number }>}
 */
export async function uploadImageBuffer(fileData, opts = {}, env = {}) {
  if (!ensureConfigured(env)) {
    throw new Error('Cloudinary is not configured. Missing CLOUDINARY_CLOUD_NAME, CLOUDINARY_API_KEY, or CLOUDINARY_API_SECRET.');
  }

  const { cloudName, apiKey, apiSecret } = cloudinaryConfig;
  const timestamp = Math.floor(Date.now() / 1000).toString();
  const folder = opts.folder || 'moodscout/blog';

  // Build params for signature
  const paramsToSign = {
    folder,
    overwrite: true,
    timestamp,
  };

  if (opts.filename) {
    paramsToSign.public_id = opts.filename;
  }

  // Sort keys and format as string for signature
  const keys = Object.keys(paramsToSign).sort();
  const stringToSign = keys.map(k => `${k}=${paramsToSign[k]}`).join('&') + apiSecret;

  // Generate SHA-1 signature
  const signature = await sha1Hex(stringToSign);

  // Prepare form data
  const formData = new FormData();
  formData.append('file', fileData);
  formData.append('api_key', apiKey);
  formData.append('timestamp', timestamp);
  formData.append('signature', signature);
  formData.append('folder', folder);
  formData.append('overwrite', 'true');

  if (opts.filename) {
    formData.append('public_id', opts.filename);
  }

  const uploadUrl = `https://api.cloudinary.com/v1_1/${cloudName}/image/upload`;

  try {
    const response = await fetch(uploadUrl, {
      method: 'POST',
      body: formData,
    });

    const result = await response.json();

    if (!response.ok) {
      throw new Error(`Cloudinary upload failed: ${result.error?.message || response.statusText}`);
    }

    return {
      url: result.secure_url,
      publicId: result.public_id,
      width: result.width,
      height: result.height,
    };
  } catch (error) {
    console.error('❌ Cloudinary upload error:', error.message);
    throw error;
  }
}

/**
 * Delete an image from Cloudinary by its public_id.
 * 
 * @param {string} publicId - Cloudinary public ID
 * @param {object} env - Cloudflare environment bindings
 * @returns {Promise<boolean>}
 */
export async function deleteImage(publicId, env = {}) {
  if (!ensureConfigured(env) || !publicId) return false;

  const { cloudName, apiKey, apiSecret } = cloudinaryConfig;
  const timestamp = Math.floor(Date.now() / 1000).toString();

  const stringToSign = `public_id=${publicId}&timestamp=${timestamp}${apiSecret}`;
  const signature = await sha1Hex(stringToSign);

  const formData = new FormData();
  formData.append('public_id', publicId);
  formData.append('api_key', apiKey);
  formData.append('timestamp', timestamp);
  formData.append('signature', signature);

  const destroyUrl = `https://api.cloudinary.com/v1_1/${cloudName}/image/destroy`;

  try {
    const response = await fetch(destroyUrl, {
      method: 'POST',
      body: formData,
    });

    const result = await response.json();
    return result.result === 'ok';
  } catch (error) {
    console.error('❌ Cloudinary delete error:', error.message);
    return false;
  }
}

import { supabase } from './supabase';

export const PRODUCT_IMAGES_BUCKET = 'product-images';
export const MAX_IMAGE_BYTES = 2 * 1024 * 1024; // 2 MB
export const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/webp']);

const MAX_IMAGE_DIM = 800;
const COMPRESS_QUALITY = 0.82;

const EXT_BY_MIME: Record<string, string> = {
  'image/jpeg': 'jpg',
  'image/png': 'png',
  'image/webp': 'webp',
};

/** In-memory cache of signed URLs (valid for 50 min, bucket TTL 60 min). */
const signedUrlCache = new Map<string, { url: string; expiresAt: number }>();

/**
 * Resize an image so its longest side is at most ~800px and compress it to WebP
 * (or JPEG fallback if the browser doesn't encode WebP) before uploading.
 */
async function resizeAndCompressImage(file: File): Promise<{ blob: Blob; mime: string; ext: string }> {
  const objectUrl = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const el = new Image();
      el.onload = () => resolve(el);
      el.onerror = () => reject(new Error('Could not read the selected image.'));
      el.src = objectUrl;
    });

    const scale = Math.min(1, MAX_IMAGE_DIM / Math.max(img.width || 1, img.height || 1));
    const width = Math.max(1, Math.round(img.width * scale));
    const height = Math.max(1, Math.round(img.height * scale));

    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    const ctx = canvas.getContext('2d');
    if (!ctx) {
      throw new Error('Image processing is unavailable in this browser.');
    }
    ctx.drawImage(img, 0, 0, width, height);

    const encode = (mime: string) =>
      new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, mime, COMPRESS_QUALITY));

    let blob = await encode('image/webp');
    let mime = 'image/webp';
    if (!blob || blob.type !== 'image/webp') {
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, width, height);
      blob = await encode('image/jpeg');
      mime = 'image/jpeg';
    }
    if (!blob) {
      throw new Error('Failed to compress image.');
    }
    return { blob, mime, ext: EXT_BY_MIME[mime] ?? 'jpg' };
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

export { planImageCleanup, type ImageCleanupPlan } from './imageCleanup';

/**
 * Validate, resize (~800px max), compress, and upload an image (JPG, PNG, or
 * WebP, max 2 MB) to the private `product-images` Supabase Storage bucket.
 * Returns the storage object path (e.g. `products/abc123.webp`).
 *
 * NOTE: Does NOT delete any previous image. Callers must delete replaced or
 * removed images ONLY after the database save succeeds, and delete newly
 * uploaded files on cancel or failed save (see `planImageCleanup`).
 */
export async function uploadCatalogImage(
  folder: 'products' | 'models' | 'batteries',
  file: File,
): Promise<string> {
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    throw new Error('Only JPG, PNG, or WebP images are allowed.');
  }
  const { blob, mime, ext } = await resizeAndCompressImage(file);
  if (blob.size > MAX_IMAGE_BYTES) {
    throw new Error('Compressed image is still larger than 2 MB. Please choose a smaller photo.');
  }
  const rand = Math.random().toString(36).slice(2, 10);
  const objectPath = `${folder}/${Date.now()}-${rand}.${ext}`;

  const { error } = await supabase.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .upload(objectPath, blob, {
      contentType: mime,
      upsert: false,
      cacheControl: '3600',
    });

  if (error) {
    throw new Error(error.message || 'Image upload failed.');
  }

  return objectPath;
}

/** Best-effort deletion of multiple storage paths (used after save/cancel/error). */
export async function deleteCatalogImages(paths: string[]): Promise<void> {
  const unique = Array.from(new Set(paths.map((p) => p.trim()).filter(isStoragePath)));
  if (unique.length === 0) return;
  for (const p of unique) {
    signedUrlCache.delete(p);
  }
  await supabase.storage.from(PRODUCT_IMAGES_BUCKET).remove(unique);
}

/** Delete an existing image object from the private `product-images` bucket. */
export async function deleteCatalogImage(objectPath: string | null | undefined): Promise<void> {
  if (!objectPath || !isStoragePath(objectPath)) return;
  signedUrlCache.delete(objectPath);
  const { error } = await supabase.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .remove([objectPath]);
  if (error) {
    throw new Error(error.message || 'Failed to delete image.');
  }
}

export function isStoragePath(value: string): boolean {
  const v = value.trim();
  if (!v) return false;
  return !/^https?:\/\//i.test(v) && !v.startsWith('data:');
}

/**
 * Resolve a stored `image_url` (private storage path or external/data URL)
 * into a displayable URL for a signed-in active user.
 */
export async function getCatalogImageUrl(pathOrUrl: string | null | undefined): Promise<string | null> {
  const v = (pathOrUrl ?? '').trim();
  if (!v) return null;
  if (!isStoragePath(v)) return v;

  const cached = signedUrlCache.get(v);
  if (cached && cached.expiresAt > Date.now()) {
    return cached.url;
  }

  const { data, error } = await supabase.storage
    .from(PRODUCT_IMAGES_BUCKET)
    .createSignedUrl(v, 3600);

  if (error || !data?.signedUrl) {
    return null;
  }

  signedUrlCache.set(v, {
    url: data.signedUrl,
    expiresAt: Date.now() + 50 * 60 * 1000,
  });
  return data.signedUrl;
}

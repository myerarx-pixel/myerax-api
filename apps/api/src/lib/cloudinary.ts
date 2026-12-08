import { v2 as cloudinary } from 'cloudinary';
import { env } from '../env';

export function configureCloudinary(): boolean {
  if (!env.cloudinaryCloudName || !env.cloudinaryApiKey || !env.cloudinaryApiSecret) {
    return false;
  }
  cloudinary.config({
    cloud_name: env.cloudinaryCloudName,
    api_key: env.cloudinaryApiKey,
    api_secret: env.cloudinaryApiSecret,
    secure: true,
  });
  return true;
}

/** Upload type that is not publicly fetchable without a signature. */
export const CLOUDINARY_UPLOAD_TYPE = 'authenticated' as const;

/** Signed delivery URL for authenticated assets (expires in ~7 days). */
export function signedDeliveryUrl(publicId: string | null | undefined, fallbackUrl?: string | null): string | null {
  if (!publicId) return fallbackUrl || null;
  if (!configureCloudinary()) return fallbackUrl || null;
  try {
    return cloudinary.url(publicId, {
      type: CLOUDINARY_UPLOAD_TYPE,
      sign_url: true,
      secure: true,
      // ~7 days — clients refresh via API reads
      expires_at: Math.floor(Date.now() / 1000) + 60 * 60 * 24 * 7,
    });
  } catch {
    return fallbackUrl || null;
  }
}

export async function destroyCloudinaryAsset(publicId: string | null | undefined): Promise<void> {
  if (!publicId || !configureCloudinary()) return;
  try {
    await cloudinary.uploader.destroy(publicId, {
      type: CLOUDINARY_UPLOAD_TYPE,
      resource_type: 'image',
      invalidate: true,
    });
  } catch (e) {
    // Retry as default upload type for legacy public assets
    try {
      await cloudinary.uploader.destroy(publicId, {
        resource_type: 'image',
        invalidate: true,
      });
    } catch (err) {
      console.warn('[cloudinary] destroy failed', publicId, (err as any)?.message || err);
    }
  }
}

/**
 * Best-effort public_id from a Cloudinary delivery URL.
 * Strips signature tokens (`s--…--`), transforms, and `v123` version segments so
 * already-signed URLs are not re-parsed into a bogus public_id (which double-signs
 * and 404s on feed).
 */
export function publicIdFromCloudinaryUrl(url: string | null | undefined): string | null {
  if (!url || typeof url !== 'string') return null;
  let pathname = url;
  try {
    pathname = new URL(url).pathname;
  } catch {
    /* keep raw string */
  }
  const m = pathname.match(/\/image\/(?:upload|authenticated)\/(.+)$/);
  if (!m?.[1]) return null;

  const parts = m[1].split('/').filter(Boolean);
  if (!parts.length) return null;

  // Drop trailing file extension from last segment only.
  parts[parts.length - 1] = parts[parts.length - 1].replace(/\.[a-zA-Z0-9]+$/i, '');

  const publicParts: string[] = [];
  let inPublicId = false;
  for (const part of parts) {
    if (!inPublicId) {
      if (/^s--.+--$/.test(part)) continue; // URL signature
      if (/^v\d+$/.test(part)) {
        inPublicId = true; // next segments are public_id
        continue;
      }
      // Transformation segment (w_200, c_fill, f_auto, …)
      if (part.includes(',') || /^(?:[a-z]{1,3}_|[a-z]+_)/i.test(part)) continue;
      inPublicId = true;
      publicParts.push(part);
      continue;
    }
    publicParts.push(part);
  }

  const id = publicParts.join('/');
  // Guard: never return a path that still embeds a signature token
  if (!id || id.includes('s--')) return null;
  return id;
}

/** Destroy every image attached to a community post (policy takedown / author delete). */
export async function destroyPostMedia(post: {
  photo_urls?: string[] | null;
  before_url?: string | null;
  after_url?: string | null;
}): Promise<void> {
  const ids = new Set<string>();
  for (const url of post.photo_urls || []) {
    const id = publicIdFromCloudinaryUrl(url);
    if (id) ids.add(id);
  }
  for (const url of [post.before_url, post.after_url]) {
    const id = publicIdFromCloudinaryUrl(url);
    if (id) ids.add(id);
  }
  await Promise.all([...ids].map((id) => destroyCloudinaryAsset(id)));
}

export { cloudinary };

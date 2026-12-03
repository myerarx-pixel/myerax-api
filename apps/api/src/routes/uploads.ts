import { Router } from 'express';
import { cloudinarySignSchema } from '@myera/shared';
import { requireAuth, requireActiveMember } from '../middleware/auth';
import { env } from '../env';
import {
  CLOUDINARY_UPLOAD_TYPE,
  cloudinary,
  configureCloudinary,
  signedDeliveryUrl,
} from '../lib/cloudinary';

const router = Router();
router.use(requireAuth, requireActiveMember);

router.post('/cloudinary-sign', async (req, res) => {
  const parsed = cloudinarySignSchema.safeParse(req.body || {});
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  if (!configureCloudinary()) return res.status(503).json({ error: 'Cloudinary is not configured' });

  const timestamp = Math.round(Date.now() / 1000);
  const folder = `${parsed.data.folder}/${req.user!.id}`;
  const signature = cloudinary.utils.api_sign_request(
    { timestamp, folder, type: CLOUDINARY_UPLOAD_TYPE },
    env.cloudinaryApiSecret
  );

  return res.json({
    cloud_name: env.cloudinaryCloudName,
    api_key: env.cloudinaryApiKey,
    timestamp,
    folder,
    type: CLOUDINARY_UPLOAD_TYPE,
    signature,
  });
});

/** Phone and web both send a data URL. The API uploads it as authenticated (not public). */
router.post('/image', async (req, res) => {
  const parsed = cloudinarySignSchema.safeParse({ folder: req.body?.folder });
  if (!parsed.success) return res.status(400).json({ error: 'Choose a valid upload folder' });
  if (!configureCloudinary()) return res.status(503).json({ error: 'Cloudinary is not configured' });

  const image = String(req.body?.image || '');
  if (!image.startsWith('data:image/')) {
    return res.status(400).json({ error: 'Image data missing' });
  }
  if (image.length > 14_000_000) {
    return res.status(413).json({ error: 'That photo is too large. Try a smaller one.' });
  }

  try {
    const folder = `${parsed.data.folder}/${req.user!.id}`;
    const base = {
      folder,
      resource_type: 'image' as const,
      type: CLOUDINARY_UPLOAD_TYPE,
    };
    let result;
    try {
      result = await cloudinary.uploader.upload(image, {
        ...base,
        transformation: [{ width: 1600, height: 1600, crop: 'limit', quality: 'auto:good' }],
      });
    } catch {
      result = await cloudinary.uploader.upload(image, base);
    }
    const url =
      signedDeliveryUrl(result.public_id, result.secure_url) || result.secure_url;
    return res.json({ url, publicId: result.public_id });
  } catch (e: any) {
    const message = e?.message || e?.error?.message || 'Upload failed';
    console.warn('[uploads] cloudinary', message);
    return res.status(502).json({ error: message });
  }
});

export default router;

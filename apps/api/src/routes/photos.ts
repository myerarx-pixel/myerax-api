import { Router } from 'express';
import { createProgressPhotoSchema, updateProgressPhotoSchema } from '@myera/shared';
import { requireAuth, requireActiveMember } from '../middleware/auth';
import { getAdminClient } from '../supabase';
import { destroyCloudinaryAsset, signedDeliveryUrl } from '../lib/cloudinary';

const router = Router();
router.use(requireAuth, requireActiveMember);

function withSignedUrl(photo: any) {
  if (!photo) return photo;
  const url = signedDeliveryUrl(photo.public_id, photo.url) || photo.url;
  return { ...photo, url };
}

router.get('/', async (req, res) => {
  const { data, error } = await getAdminClient()
    .from('progress_photos')
    .select('*')
    .eq('user_id', req.user!.id)
    .order('taken_on', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ photos: (data || []).map(withSignedUrl) });
});

router.post('/', async (req, res) => {
  const parsed = createProgressPhotoSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { data, error } = await getAdminClient()
    .from('progress_photos')
    .insert({
      user_id: req.user!.id,
      taken_on: parsed.data.taken_on,
      url: parsed.data.url,
      public_id: parsed.data.public_id ?? null,
    })
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.status(201).json({ photo: withSignedUrl(data) });
});

router.patch('/:id', async (req, res) => {
  const parsed = updateProgressPhotoSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const { data, error } = await getAdminClient()
    .from('progress_photos')
    .update({
      url: parsed.data.url,
      public_id: parsed.data.public_id ?? null,
    })
    .eq('id', req.params.id)
    .eq('user_id', req.user!.id)
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ photo: withSignedUrl(data) });
});

router.delete('/:id', async (req, res) => {
  const sb = getAdminClient();
  const { data: existing, error: findErr } = await sb
    .from('progress_photos')
    .select('id, public_id')
    .eq('id', req.params.id)
    .eq('user_id', req.user!.id)
    .maybeSingle();
  if (findErr) return res.status(500).json({ error: findErr.message });
  if (!existing) return res.status(404).json({ error: 'Photo not found' });

  await destroyCloudinaryAsset(existing.public_id);

  const { error } = await sb
    .from('progress_photos')
    .delete()
    .eq('id', existing.id)
    .eq('user_id', req.user!.id);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
});

export default router;

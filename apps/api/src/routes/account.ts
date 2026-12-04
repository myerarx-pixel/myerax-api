import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { getAdminClient } from '../supabase';
import { destroyCloudinaryAsset, publicIdFromCloudinaryUrl } from '../lib/cloudinary';
import { revokeAppleIdentityIfNeeded } from '../lib/appleRevoke';

const router = Router();

const deletionRequestSchema = z.object({
  email: z.string().email().max(320),
  note: z.string().max(1000).optional(),
});

/** Drop nullable admin foreign keys so auth.users can be removed. */
async function detachUser(userId: string) {
  const sb = getAdminClient();
  await Promise.all([
    sb.from('post_reports').update({ reviewed_by: null }).eq('reviewed_by', userId),
    sb.from('community_posts').update({ removed_by: null }).eq('removed_by', userId),
    sb.from('announcements').update({ created_by: null }).eq('created_by', userId),
    sb.from('community_change_requests').update({ decided_by: null }).eq('decided_by', userId),
  ]);
}

/** Collect Cloudinary public_ids owned by the user before auth delete cascades rows. */
async function collectAndDestroyMedia(userId: string) {
  const sb = getAdminClient();
  const ids = new Set<string>();

  const { data: profile } = await sb
    .from('profiles')
    .select('photo_public_id')
    .eq('id', userId)
    .maybeSingle();
  if (profile?.photo_public_id) ids.add(profile.photo_public_id);

  const { data: photos } = await sb
    .from('progress_photos')
    .select('public_id')
    .eq('user_id', userId);
  for (const p of photos || []) {
    if (p.public_id) ids.add(p.public_id);
  }

  // Community post images may only have URLs; destroy when public_id-like paths are stored later
  const { data: posts } = await sb
    .from('community_posts')
    .select('photo_urls, before_url, after_url')
    .eq('author_id', userId);
  for (const post of posts || []) {
    for (const url of post.photo_urls || []) {
      const pid = publicIdFromCloudinaryUrl(url);
      if (pid) ids.add(pid);
    }
    for (const url of [post.before_url, post.after_url]) {
      const pid = publicIdFromCloudinaryUrl(url);
      if (pid) ids.add(pid);
    }
  }

  await Promise.all([...ids].map((id) => destroyCloudinaryAsset(id)));
}

/**
 * Hard-delete account + personal data (Apple 5.1.1(v) / Google Account Deletion).
 * Not a soft-delete / deactivate flow.
 */
router.delete('/', requireAuth, async (req, res) => {
  const userId = req.user!.id;
  const sb = getAdminClient();

  try {
    await revokeAppleIdentityIfNeeded(userId);
    await collectAndDestroyMedia(userId);
    await detachUser(userId);
    const { error } = await sb.auth.admin.deleteUser(userId);
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ ok: true });
  } catch (e: any) {
    console.warn('[account] delete failed', e?.message || e);
    return res.status(500).json({ error: e?.message || 'Could not delete account' });
  }
});

/**
 * Public web deletion request (Google Data safety — works without the app).
 * Does not require auth; creates an inbox row for clinic/admin processing.
 * If the email matches an existing account, staff can complete deletion from admin.
 */
router.post('/deletion-request', async (req, res) => {
  const parsed = deletionRequestSchema.safeParse(req.body || {});
  if (!parsed.success) {
    return res.status(400).json({ error: 'Enter a valid email address.' });
  }
  const email = parsed.data.email.trim().toLowerCase();
  const sb = getAdminClient();
  const { error } = await sb.from('account_deletion_requests').insert({
    email,
    note: parsed.data.note?.trim() || null,
  });
  if (error) return res.status(500).json({ error: error.message });
  return res.status(201).json({
    ok: true,
    message:
      'We received your deletion request. Check your email for a confirmation link. We delete verified requests within 30 days. You can also delete instantly in the app under Me → Delete account.',
  });
});

export default router;

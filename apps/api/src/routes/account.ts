import { Router } from 'express';
import { z } from 'zod';
import { requireAuth } from '../middleware/auth';
import { getAdminClient } from '../supabase';
import { hardDeleteUserAccount } from '../lib/hardDeleteUser';

const router = Router();

const deletionRequestSchema = z.object({
  email: z.string().email().max(320),
  note: z.string().max(1000).optional(),
});

/**
 * Hard-delete account + personal data (Apple 5.1.1(v) / Google Account Deletion).
 * Not a soft-delete / deactivate flow.
 */
router.delete('/', requireAuth, async (req, res) => {
  const userId = req.user!.id;

  try {
    await hardDeleteUserAccount(userId);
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
      'We received your deletion request. We process verified requests within 30 days. You can also delete instantly in the app under Me → Delete account.',
  });
});

export default router;

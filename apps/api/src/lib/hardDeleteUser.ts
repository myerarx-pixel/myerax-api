import { ACTIVE_MODERATION_STATUSES } from '../shared';
import { getAdminClient } from '../supabase';
import { destroyCloudinaryAsset, publicIdFromCloudinaryUrl } from './cloudinary';
import { revokeAppleIdentityIfNeeded } from './appleRevoke';

/** Drop nullable admin foreign keys so auth.users can be removed. */
async function detachUser(userId: string) {
  const sb = getAdminClient();
  await Promise.all([
    sb.from('post_reports').update({ reviewed_by: null }).eq('reviewed_by', userId),
    sb.from('comment_reports').update({ reviewed_by: null }).eq('reviewed_by', userId),
    sb.from('member_reports').update({ reviewed_by: null }).eq('reviewed_by', userId),
    sb.from('community_posts').update({ removed_by: null }).eq('removed_by', userId),
    sb.from('announcements').update({ created_by: null }).eq('created_by', userId),
    sb.from('community_change_requests').update({ decided_by: null }).eq('decided_by', userId),
    sb.from('account_deletion_requests').update({ processed_by: null }).eq('processed_by', userId),
  ]);
}

/**
 * Moderation cases outlive the account, but the member's name and content do not.
 * An ejected member's email hash stays in banned_identities, so deleting is not a way back in.
 */
async function scrubModerationCases(userId: string) {
  const sb = getAdminClient();
  const now = new Date().toISOString();
  await sb
    .from('moderation_cases')
    .update({ status: 'resolved', resolution: 'account_deleted', closed_at: now })
    .eq('reported_user_id', userId)
    .in('status', ACTIVE_MODERATION_STATUSES);
  const { error } = await sb
    .from('moderation_cases')
    .update({ snapshot: { account_deleted: true }, updated_at: now })
    .eq('reported_user_id', userId);
  if (error) throw new Error(error.message);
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
export async function hardDeleteUserAccount(userId: string): Promise<void> {
  const sb = getAdminClient();
  await revokeAppleIdentityIfNeeded(userId);
  await collectAndDestroyMedia(userId);
  await scrubModerationCases(userId);
  await detachUser(userId);
  const { error } = await sb.auth.admin.deleteUser(userId);
  if (error) throw new Error(error.message);
}

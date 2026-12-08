import { Router } from 'express';
import {
  adminCommunityDecisionSchema,
  adminMoveMemberSchema,
  adminReportActionSchema,
  adminSuspendSchema,
  createAnnouncementSchema,
} from '../shared';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { getAdminClient } from '../supabase';
import { destroyPostMedia } from '../lib/cloudinary';
import { hardDeleteUserAccount } from '../lib/hardDeleteUser';
import { publishAnnouncement } from '../jobs/reminders';

const router = Router();
router.use(requireAuth, requireAdmin);

router.get('/reports', async (_req, res) => {
  const sb = getAdminClient();
  const [postsRes, commentsRes, membersRes] = await Promise.all([
    sb
      .from('post_reports')
      .select(
        'id, reason, status, created_at, reporter_id, post_id, community_posts(id, body, author_id, community_id, removed_at, communities(slug, name))'
      )
      .eq('status', 'open')
      .order('created_at', { ascending: false })
      .limit(100),
    sb
      .from('comment_reports')
      .select(
        'id, reason, status, created_at, reporter_id, comment_id, post_comments(id, body, author_id, post_id)'
      )
      .eq('status', 'open')
      .order('created_at', { ascending: false })
      .limit(100),
    sb
      .from('member_reports')
      .select(
        'id, reason, status, created_at, reporter_id, reported_user_id, profiles:reported_user_id(id, full_name, email, suspended_at)'
      )
      .eq('status', 'open')
      .order('created_at', { ascending: false })
      .limit(100),
  ]);

  if (postsRes.error) return res.status(500).json({ error: postsRes.error.message });
  if (commentsRes.error) return res.status(500).json({ error: commentsRes.error.message });
  if (membersRes.error) return res.status(500).json({ error: membersRes.error.message });

  const byPost = new Map<string, any>();
  for (const r of postsRes.data || []) {
    const postId = r.post_id as string;
    if (!byPost.has(postId)) {
      byPost.set(postId, { ...r, report_count: 1, reasons: [r.reason] });
    } else {
      const cur = byPost.get(postId);
      cur.report_count += 1;
      cur.reasons.push(r.reason);
    }
  }

  const byComment = new Map<string, any>();
  for (const r of commentsRes.data || []) {
    const commentId = r.comment_id as string;
    if (!byComment.has(commentId)) {
      byComment.set(commentId, { ...r, report_count: 1, reasons: [r.reason] });
    } else {
      const cur = byComment.get(commentId);
      cur.report_count += 1;
      cur.reasons.push(r.reason);
    }
  }

  const byMember = new Map<string, any>();
  for (const r of membersRes.data || []) {
    const memberId = r.reported_user_id as string;
    if (!byMember.has(memberId)) {
      byMember.set(memberId, { ...r, report_count: 1, reasons: [r.reason] });
    } else {
      const cur = byMember.get(memberId);
      cur.report_count += 1;
      cur.reasons.push(r.reason);
    }
  }

  return res.json({
    reports: Array.from(byPost.values()),
    comment_reports: Array.from(byComment.values()),
    member_reports: Array.from(byMember.values()),
  });
});

router.post('/reports/:id/action', async (req, res) => {
  const parsed = adminReportActionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const sb = getAdminClient();
  const { data: report, error: fetchErr } = await sb
    .from('post_reports')
    .select('id, post_id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (fetchErr || !report) return res.status(404).json({ error: 'Report not found' });

  const status = parsed.data.action === 'remove' ? 'removed' : 'kept';
  const now = new Date().toISOString();

  await sb
    .from('post_reports')
    .update({ status, reviewed_at: now, reviewed_by: req.user!.id })
    .eq('post_id', report.post_id)
    .eq('status', 'open');

  if (parsed.data.action === 'remove') {
    const { data: post } = await sb
      .from('community_posts')
      .select('id, photo_urls, before_url, after_url')
      .eq('id', report.post_id)
      .maybeSingle();
    if (post) await destroyPostMedia(post);
    await sb
      .from('community_posts')
      .update({
        removed_at: now,
        removed_by: req.user!.id,
        moderation_status: 'rejected',
        photo_urls: [],
        before_url: null,
        after_url: null,
      })
      .eq('id', report.post_id);
  }

  return res.json({ ok: true, status });
});

router.post('/comment-reports/:id/action', async (req, res) => {
  const parsed = adminReportActionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const sb = getAdminClient();
  const { data: report, error: fetchErr } = await sb
    .from('comment_reports')
    .select('id, comment_id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (fetchErr || !report) return res.status(404).json({ error: 'Report not found' });

  const status = parsed.data.action === 'remove' ? 'removed' : 'kept';
  const now = new Date().toISOString();

  await sb
    .from('comment_reports')
    .update({ status, reviewed_at: now, reviewed_by: req.user!.id })
    .eq('comment_id', report.comment_id)
    .eq('status', 'open');

  if (parsed.data.action === 'remove') {
    await sb.from('post_comments').delete().eq('id', report.comment_id);
  }

  return res.json({ ok: true, status });
});

router.post('/member-reports/:id/action', async (req, res) => {
  const parsed = adminReportActionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

  const sb = getAdminClient();
  const { data: report, error: fetchErr } = await sb
    .from('member_reports')
    .select('id, reported_user_id')
    .eq('id', req.params.id)
    .maybeSingle();
  if (fetchErr || !report) return res.status(404).json({ error: 'Report not found' });

  const status = parsed.data.action === 'remove' ? 'removed' : 'kept';
  const now = new Date().toISOString();

  await sb
    .from('member_reports')
    .update({ status, reviewed_at: now, reviewed_by: req.user!.id })
    .eq('reported_user_id', report.reported_user_id)
    .eq('status', 'open');

  if (parsed.data.action === 'remove') {
    await sb
      .from('profiles')
      .update({ suspended_at: now, updated_at: now })
      .eq('id', report.reported_user_id);
  }

  return res.json({ ok: true, status });
});

router.get('/posts', async (req, res) => {
  const sb = getAdminClient();
  const community = String(req.query.community || '');
  const moderation = String(req.query.moderation || '');
  let q = sb
    .from('community_posts')
    .select(
      'id, body, author_id, community_id, created_at, removed_at, moderation_status, photo_urls, before_url, after_url, communities(slug, name)'
    )
    .order('created_at', { ascending: false })
    .limit(100);
  if (community === 'women' || community === 'men') {
    const { data: c } = await sb.from('communities').select('id').eq('slug', community).maybeSingle();
    if (c) q = q.eq('community_id', c.id);
  }
  if (moderation === 'pending' || moderation === 'approved' || moderation === 'rejected') {
    q = q.eq('moderation_status', moderation);
  }
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ posts: data || [] });
});

/**
 * Reactive moderation: remove a live post (and delete its images) on policy violation.
 * `decision: rejected` = takedown; `decision: approved` restores a wrongly removed post.
 */
router.post('/posts/:id/moderate', async (req, res) => {
  const decision = String(req.body?.decision || '');
  if (decision !== 'approved' && decision !== 'rejected') {
    return res.status(400).json({ error: 'decision must be approved or rejected' });
  }
  const sb = getAdminClient();
  const { data: existing, error: findErr } = await sb
    .from('community_posts')
    .select('id, photo_urls, before_url, after_url, removed_at')
    .eq('id', req.params.id)
    .maybeSingle();
  if (findErr) return res.status(500).json({ error: findErr.message });
  if (!existing) return res.status(404).json({ error: 'Post not found' });

  const patch: Record<string, unknown> = {
    moderation_status: decision,
    updated_at: new Date().toISOString(),
  };
  if (decision === 'rejected') {
    await destroyPostMedia(existing);
    patch.removed_at = new Date().toISOString();
    patch.removed_by = req.user!.id;
    patch.photo_urls = [];
    patch.before_url = null;
    patch.after_url = null;
  } else {
    patch.removed_at = null;
    patch.removed_by = null;
  }

  const { data, error } = await sb
    .from('community_posts')
    .update(patch)
    .eq('id', req.params.id)
    .select('id, moderation_status, removed_at')
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Post not found' });
  return res.json({ post: data });
});

router.get('/deletion-requests', async (_req, res) => {
  const { data, error } = await getAdminClient()
    .from('account_deletion_requests')
    .select('*')
    .eq('status', 'open')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ requests: data || [] });
});

router.post('/deletion-requests/:id/complete', async (req, res) => {
  const sb = getAdminClient();
  const { data: request, error: fetchErr } = await sb
    .from('account_deletion_requests')
    .select('id, email, status')
    .eq('id', req.params.id)
    .maybeSingle();
  if (fetchErr || !request) return res.status(404).json({ error: 'Request not found' });
  if (request.status !== 'open') {
    return res.status(400).json({ error: 'Request is already processed' });
  }

  const email = String(request.email || '').trim().toLowerCase();
  if (email) {
    const { data: profile } = await sb
      .from('profiles')
      .select('id')
      .ilike('email', email)
      .is('deleted_at', null)
      .maybeSingle();
    if (profile?.id) {
      try {
        await hardDeleteUserAccount(profile.id);
      } catch (e: any) {
        return res.status(500).json({ error: e?.message || 'Could not delete account' });
      }
    }
  }

  const { error } = await sb
    .from('account_deletion_requests')
    .update({
      status: 'completed',
      processed_at: new Date().toISOString(),
      processed_by: req.user!.id,
    })
    .eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
});

router.get('/members', async (_req, res) => {
  const { data, error } = await getAdminClient()
    .from('profiles')
    .select(
      'id, full_name, email, gender, community_id, role, suspended_at, deleted_at, created_at, communities(slug, name)'
    )
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ members: data || [] });
});

router.post('/members/:id/suspend', async (req, res) => {
  const parsed = adminSuspendSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const { error } = await getAdminClient()
    .from('profiles')
    .update({
      suspended_at: parsed.data.suspend ? new Date().toISOString() : null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
});

router.post('/members/:id/move', async (req, res) => {
  const parsed = adminMoveMemberSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const sb = getAdminClient();
  const { data: c } = await sb
    .from('communities')
    .select('id')
    .eq('slug', parsed.data.community_slug)
    .maybeSingle();
  if (!c) return res.status(400).json({ error: 'Unknown community' });
  const { error } = await sb
    .from('profiles')
    .update({ community_id: c.id, updated_at: new Date().toISOString() })
    .eq('id', req.params.id);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
});

router.get('/community-changes', async (_req, res) => {
  const sb = getAdminClient();
  const { data, error } = await sb
    .from('community_change_requests')
    .select('*')
    .eq('status', 'pending')
    .order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });

  const rows = data || [];
  const userIds = [...new Set(rows.map((r: any) => r.user_id))];
  const communityIds = [
    ...new Set(
      rows.flatMap((r: any) => [r.from_community_id, r.to_community_id].filter(Boolean))
    ),
  ];
  const [{ data: profiles }, { data: communities }] = await Promise.all([
    userIds.length
      ? sb.from('profiles').select('id, full_name, email').in('id', userIds)
      : Promise.resolve({ data: [] as any[] }),
    communityIds.length
      ? sb.from('communities').select('id, slug, name').in('id', communityIds)
      : Promise.resolve({ data: [] as any[] }),
  ]);
  const pMap = new Map((profiles || []).map((p: any) => [p.id, p]));
  const cMap = new Map((communities || []).map((c: any) => [c.id, c]));
  return res.json({
    requests: rows.map((r: any) => ({
      ...r,
      profile: pMap.get(r.user_id) || null,
      from_community: cMap.get(r.from_community_id) || null,
      to_community: cMap.get(r.to_community_id) || null,
    })),
  });
});

router.post('/community-changes/:id', async (req, res) => {
  const parsed = adminCommunityDecisionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const sb = getAdminClient();
  const { data: reqRow, error: fetchErr } = await sb
    .from('community_change_requests')
    .select('*')
    .eq('id', req.params.id)
    .maybeSingle();
  if (fetchErr || !reqRow) return res.status(404).json({ error: 'Not found' });

  const now = new Date().toISOString();
  await sb
    .from('community_change_requests')
    .update({
      status: parsed.data.decision,
      decided_at: now,
      decided_by: req.user!.id,
    })
    .eq('id', req.params.id);

  if (parsed.data.decision === 'approved') {
    await sb
      .from('profiles')
      .update({ community_id: reqRow.to_community_id, updated_at: now })
      .eq('id', reqRow.user_id);
  }
  return res.json({ ok: true });
});

router.get('/announcements', async (_req, res) => {
  const { data, error } = await getAdminClient()
    .from('announcements')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(100);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ announcements: data || [] });
});

router.post('/announcements', async (req, res) => {
  const parsed = createAnnouncementSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
  const b = parsed.data;
  const sb = getAdminClient();

  const row = {
    title: b.title,
    body: b.body,
    audience: b.audience,
    send_push: b.send_push,
    pin_to_feed: b.pin_to_feed,
    publish_at: b.publish_now === false ? b.publish_at || null : null,
    published_at: null as string | null,
    created_by: req.user!.id,
  };

  const { data, error } = await sb.from('announcements').insert(row).select('*').single();
  if (error) return res.status(500).json({ error: error.message });

  let push_sent = 0;
  if (b.publish_now !== false && !b.publish_at) {
    const result = await publishAnnouncement(data.id);
    push_sent = result.push_sent;
    const { data: refreshed } = await sb.from('announcements').select('*').eq('id', data.id).single();
    return res.status(201).json({ announcement: refreshed, push_sent });
  }

  return res.status(201).json({ announcement: data, push_sent });
});

router.post('/announcements/:id/publish', async (req, res) => {
  try {
    const result = await publishAnnouncement(req.params.id);
    const { data } = await getAdminClient()
      .from('announcements')
      .select('*')
      .eq('id', req.params.id)
      .single();
    return res.json({ announcement: data, ...result });
  } catch (e: any) {
    return res.status(500).json({ error: e.message || String(e) });
  }
});

export default router;

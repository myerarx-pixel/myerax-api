import { Router, type Response } from 'express';
import {
  adminCommunityDecisionSchema,
  ACTIVE_MODERATION_STATUSES,
  adminCaseActionSchema,
  adminMemberActionSchema,
  adminMoveMemberSchema,
  createAnnouncementSchema,
  deadlineState,
} from '../shared';
import { requireAuth, requireAdmin } from '../middleware/auth';
import { getAdminClient } from '../supabase';
import { env } from '../env';
import { destroyPostMedia, publicIdFromCloudinaryUrl, signedDeliveryUrl } from '../lib/cloudinary';
import { callRpc } from '../lib/rpc';
import { hardDeleteUserAccount } from '../lib/hardDeleteUser';
import { publishAnnouncement } from '../jobs/reminders';

const router = Router();
router.use(requireAuth, requireAdmin);

function fail(res: Response, e: any) {
  return res.status(e.status || 500).json({ error: e.message || String(e), code: e.code });
}

function signed(url: string | null | undefined): string | null {
  if (!url) return null;
  const id = publicIdFromCloudinaryUrl(url);
  return (id && signedDeliveryUrl(id, url)) || url;
}

/** People involved, keyed by id. Moderation fields only: no health or tracking data. */
async function peopleById(ids: (string | null | undefined)[]) {
  const unique = [...new Set(ids.filter(Boolean))] as string[];
  if (!unique.length) return new Map<string, any>();
  const { data } = await getAdminClient()
    .from('profiles')
    .select('id, full_name, email, suspended_at, banned_at, created_at')
    .in('id', unique);
  return new Map((data || []).map((p: any) => [p.id as string, p]));
}

type ActionResult = {
  target_type: 'post' | 'comment' | 'member';
  target_id: string;
  user_id: string | null;
  removed: boolean;
  ejected: boolean;
};

/**
 * The database part is one transaction (status, content, account, audit trail). Then the two things
 * outside the database: deleting images and closing the sign-in. Access is already cut at that point,
 * so a failure here is reported as a warning rather than undoing the decision.
 */
async function moderate(adminId: string, args: Record<string, unknown>): Promise<ActionResult & { warnings: string[] }> {
  const result = await callRpc<ActionResult>('apply_moderation_action', { p_admin: adminId, ...args });
  const sb = getAdminClient();
  const warnings: string[] = [];

  if (result.removed || result.ejected) {
    let q = sb.from('community_posts').select('id, photo_urls, before_url, after_url').not('removed_at', 'is', null);
    if (result.ejected) q = q.eq('author_id', result.user_id!);
    else if (result.target_type === 'post') q = q.eq('id', result.target_id);
    else q = q.limit(0);
    const { data: posts } = await q;
    for (const post of posts || []) {
      await destroyPostMedia(post);
      await sb
        .from('community_posts')
        .update({ photo_urls: [], before_url: null, after_url: null })
        .eq('id', post.id);
    }
  }

  const ban = result.ejected ? '876000h' : args.p_action === 'reinstate_user' ? 'none' : null;
  if (ban && result.user_id) {
    const { error } = await sb.auth.admin.updateUserById(result.user_id, { ban_duration: ban });
    if (error) {
      warnings.push(`The account is blocked in the app, but its sign-in could not be updated: ${error.message}`);
    }
  }
  return { ...result, warnings };
}

router.get('/moderation/summary', async (_req, res) => {
  const { data, error } = await getAdminClient()
    .from('moderation_cases')
    .select('due_at')
    .in('status', ACTIVE_MODERATION_STATUSES);
  if (error) return res.status(500).json({ error: error.message });
  const counts = { open: 0, due_soon: 0, escalated: 0, overdue: 0 };
  for (const c of data || []) {
    counts.open += 1;
    const state = deadlineState(c.due_at);
    if (state !== 'ok') counts[state] += 1;
  }
  return res.json({
    ...counts,
    alert_channels: {
      email: !!(env.resendApiKey && env.moderationEmailFrom && env.moderationEmails.length),
      webhook: !!env.moderationWebhookUrl,
    },
  });
});

router.get('/moderation/cases', async (req, res) => {
  const filter = String(req.query.status || 'active');
  let q = getAdminClient().from('moderation_cases').select('*').limit(200);
  if (filter === 'active') q = q.in('status', ACTIVE_MODERATION_STATUSES).order('due_at', { ascending: true });
  else if (filter === 'closed') q = q.in('status', ['resolved', 'dismissed']).order('closed_at', { ascending: false });
  else q = q.order('created_at', { ascending: false });
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  const people = await peopleById((data || []).map((c: any) => c.reported_user_id));
  return res.json({
    cases: (data || []).map((c: any) => ({ ...c, reported_user: people.get(c.reported_user_id) || null })),
  });
});

router.get('/moderation/cases/:id', async (req, res) => {
  const sb = getAdminClient();
  const { data: c, error } = await sb.from('moderation_cases').select('*').eq('id', req.params.id).maybeSingle();
  if (error || !c) return res.status(404).json({ error: 'Case not found' });

  const cols = 'id, reason, details, status, created_at, reporter_id';
  const [posts, comments, members, blocks, actions, alerts, history] = await Promise.all([
    sb.from('post_reports').select(cols).eq('case_id', c.id),
    sb.from('comment_reports').select(cols).eq('case_id', c.id),
    sb.from('member_reports').select(cols).eq('case_id', c.id),
    sb.from('hidden_members').select('user_id, created_at').eq('case_id', c.id),
    sb.from('moderation_actions').select('*').eq('case_id', c.id).order('created_at', { ascending: true }),
    sb.from('moderation_notifications').select('*').eq('case_id', c.id).order('created_at', { ascending: true }),
    c.reported_user_id
      ? sb
          .from('moderation_cases')
          .select('id, target_type, status, resolution, report_count, block_count, created_at, snapshot')
          .eq('reported_user_id', c.reported_user_id)
          .neq('id', c.id)
          .order('created_at', { ascending: false })
          .limit(50)
      : Promise.resolve({ data: [] as any[] }),
  ]);
  const reports = [...(posts.data || []), ...(comments.data || []), ...(members.data || [])].sort((a, b) =>
    a.created_at.localeCompare(b.created_at)
  );
  const people = await peopleById([
    c.reported_user_id,
    ...reports.map((r) => r.reporter_id),
    ...(blocks.data || []).map((b: any) => b.user_id),
  ]);

  const live =
    c.target_type === 'post'
      ? await sb.from('community_posts').select('removed_at').eq('id', c.target_id).maybeSingle()
      : c.target_type === 'comment'
        ? await sb.from('post_comments').select('removed_at').eq('id', c.target_id).maybeSingle()
        : null;

  return res.json({
    case: {
      ...c,
      snapshot: {
        ...c.snapshot,
        photo_urls: (c.snapshot?.photo_urls || []).map(signed),
        before_url: signed(c.snapshot?.before_url),
        after_url: signed(c.snapshot?.after_url),
      },
      reported_user: people.get(c.reported_user_id) || null,
    },
    content_state: !live ? null : !live.data ? 'deleted_by_author' : live.data.removed_at ? 'removed' : 'live',
    reports: reports.map((r) => ({ ...r, reporter: people.get(r.reporter_id) || null })),
    blocks: (blocks.data || []).map((b: any) => ({ ...b, blocker: people.get(b.user_id) || null })),
    actions: actions.data || [],
    alerts: alerts.data || [],
    user_history: history.data || [],
  });
});

router.post('/moderation/cases/:id/action', async (req, res) => {
  const parsed = adminCaseActionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Unknown action' });
  try {
    const result = await moderate(req.user!.id, {
      p_action: parsed.data.action,
      p_note: parsed.data.note ?? null,
      p_case_id: req.params.id,
    });
    return res.json({ ok: true, warnings: result.warnings });
  } catch (e: any) {
    return fail(res, e);
  }
});

/** Audit trail, newest first. */
router.get('/moderation/actions', async (_req, res) => {
  const { data, error } = await getAdminClient()
    .from('moderation_actions')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) return res.status(500).json({ error: error.message });
  const people = await peopleById((data || []).map((a: any) => a.target_user_id));
  return res.json({
    actions: (data || []).map((a: any) => ({ ...a, target_user: people.get(a.target_user_id) || null })),
  });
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
  try {
    const result = await moderate(req.user!.id, {
      p_action: decision === 'rejected' ? 'remove_content' : 'restore_content',
      p_target_type: 'post',
      p_target_id: req.params.id,
    });
    return res.json({ ok: true, warnings: result.warnings });
  } catch (e: any) {
    return fail(res, e);
  }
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
      'id, full_name, email, gender, community_id, role, suspended_at, banned_at, deleted_at, created_at, communities(slug, name)'
    )
    .is('deleted_at', null)
    .order('created_at', { ascending: false })
    .limit(200);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ members: data || [] });
});

router.post('/members/:id/action', async (req, res) => {
  const parsed = adminMemberActionSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Unknown action' });
  try {
    const result = await moderate(req.user!.id, {
      p_action: parsed.data.action,
      p_note: parsed.data.note ?? null,
      p_target_type: 'member',
      p_target_id: req.params.id,
    });
    return res.json({ ok: true, warnings: result.warnings });
  } catch (e: any) {
    return fail(res, e);
  }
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

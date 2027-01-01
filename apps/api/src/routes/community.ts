import { Router, type Response } from 'express';
import {
  createCommentSchema,
  createPostSchema,
  hideMemberSchema,
  reportCommentSchema,
  reportMemberSchema,
  reportPostSchema,
} from '../shared';
import { requireAuth, requireActiveMember, requireTerms } from '../middleware/auth';
import { notifyModerators } from '../lib/moderationAlerts';
import { callRpc } from '../lib/rpc';
import { env } from '../env';
import { getAdminClient } from '../supabase';
import {
  COMMUNITY_GUIDELINES_VERSION,
  filterUserText,
} from '../lib/contentFilter';
import {
  destroyPostMedia,
  publicIdFromCloudinaryUrl,
  signedDeliveryUrl,
} from '../lib/cloudinary';

const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const FEED_PAGE = 30;

const router = Router();
router.use(requireAuth, requireActiveMember, requireTerms);

async function getMemberContext(userId: string) {
  const sb = getAdminClient();
  const { data: profile, error } = await sb
    .from('profiles')
    .select(
      'id, full_name, photo_url, photo_public_id, community_id, start_weight_lb, current_weight_lb, community_guidelines_accepted_at, community_guidelines_version, community:communities(*)'
    )
    .eq('id', userId)
    .single();
  if (error || !profile?.community_id) {
    throw new Error('Community not assigned. Finish profile setup.');
  }
  return profile;
}

function assertGuidelinesAccepted(profile: {
  community_guidelines_accepted_at: string | null;
  community_guidelines_version: string | null;
}) {
  if (
    !profile.community_guidelines_accepted_at ||
    profile.community_guidelines_version !== COMMUNITY_GUIDELINES_VERSION
  ) {
    throw Object.assign(
      new Error('Accept the Community Guidelines before posting or commenting.'),
      { status: 403, code: 'GUIDELINES_REQUIRED' }
    );
  }
}

/**
 * The post, if this viewer may see it. Same database rule as the feed: same community, not removed,
 * no block in either direction, author in good standing, not already reported by the viewer.
 */
async function getVisiblePost(postId: string, viewerId: string, communityId: string) {
  const rows = UUID.test(postId)
    ? await callRpc<any[]>('community_visible_posts', {
        p_viewer: viewerId,
        p_community: communityId,
        p_limit: 1,
        p_post_id: postId,
      })
    : [];
  if (!rows[0]) throw Object.assign(new Error('Post not found'), { status: 404 });
  return rows[0];
}

async function getOwnPost(postId: string, userId: string) {
  const { data } = await getAdminClient()
    .from('community_posts')
    .select('*')
    .eq('id', postId)
    .eq('author_id', userId)
    .is('removed_at', null)
    .maybeSingle();
  if (!data) throw Object.assign(new Error('Post not found'), { status: 404 });
  return data;
}

/** Post images must be files we host, so a takedown can actually delete them. */
function isOwnMedia(url: string): boolean {
  return url.startsWith(`https://res.cloudinary.com/${env.cloudinaryCloudName}/`);
}

function mapMediaUrl(url: string | null | undefined): string | null {
  if (!url) return null;
  const publicId = publicIdFromCloudinaryUrl(url);
  if (!publicId) return url;
  return signedDeliveryUrl(publicId, url) || url;
}

router.get('/guidelines-status', async (req, res) => {
  try {
    const profile = await getMemberContext(req.user!.id);
    const accepted =
      !!profile.community_guidelines_accepted_at &&
      profile.community_guidelines_version === COMMUNITY_GUIDELINES_VERSION;
    return res.json({
      accepted,
      version: COMMUNITY_GUIDELINES_VERSION,
      accepted_at: profile.community_guidelines_accepted_at,
    });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message });
  }
});

router.post('/accept-guidelines', async (req, res) => {
  try {
    await getMemberContext(req.user!.id);
    const { data, error } = await getAdminClient()
      .from('profiles')
      .update({
        community_guidelines_accepted_at: new Date().toISOString(),
        community_guidelines_version: COMMUNITY_GUIDELINES_VERSION,
        updated_at: new Date().toISOString(),
      })
      .eq('id', req.user!.id)
      .select('community_guidelines_accepted_at, community_guidelines_version')
      .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.json({
      accepted: true,
      version: data.community_guidelines_version,
      accepted_at: data.community_guidelines_accepted_at,
    });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message });
  }
});

/** Newest first. Pass back `next_cursor` as `?cursor=` for the next page. */
router.get('/feed', async (req, res) => {
  try {
    const profile = await getMemberContext(req.user!.id);
    const sb = getAdminClient();

    const [before, beforeId] = String(req.query.cursor || '').split('|');
    if (before && (Number.isNaN(Date.parse(before)) || !UUID.test(beforeId || ''))) {
      return res.status(400).json({ error: 'Invalid cursor' });
    }
    // Blocks, removals and suspensions are applied in the query, so pages are never short-changed.
    const rows = await callRpc<any[]>('community_visible_posts', {
      p_viewer: req.user!.id,
      p_community: profile.community_id,
      p_limit: FEED_PAGE + 1,
      p_before: before || null,
      p_before_id: beforeId || null,
    });
    const list = rows.slice(0, FEED_PAGE);
    const last = list[list.length - 1];
    const next_cursor = rows.length > FEED_PAGE ? `${last.created_at}|${last.id}` : null;
    const authorIds = [...new Set(list.map((p) => p.author_id))];
    const postIds = list.map((p) => p.id);

    const [
      { data: authors },
      { data: likes },
      { data: myLikes },
      comments,
    ] = await Promise.all([
      authorIds.length
        ? sb.from('profiles').select('id, full_name, photo_url').in('id', authorIds)
        : Promise.resolve({ data: [] as any[] }),
      postIds.length
        ? sb.from('post_likes').select('post_id').in('post_id', postIds)
        : Promise.resolve({ data: [] as any[] }),
      postIds.length
        ? sb
            .from('post_likes')
            .select('post_id')
            .eq('user_id', req.user!.id)
            .in('post_id', postIds)
        : Promise.resolve({ data: [] as any[] }),
      postIds.length
        ? callRpc<any[]>('community_visible_comments', { p_viewer: req.user!.id, p_post_ids: postIds })
        : Promise.resolve([] as any[]),
    ]);

    const authorMap = new Map((authors || []).map((a) => [a.id, a]));
    const likeCount = new Map<string, number>();
    for (const l of likes || []) {
      likeCount.set(l.post_id, (likeCount.get(l.post_id) || 0) + 1);
    }
    // Oldest first, so the last one seen per post is the latest.
    const commentCount = new Map<string, number>();
    const latestCommentByPost = new Map<string, any>();
    for (const c of comments) {
      commentCount.set(c.post_id, (commentCount.get(c.post_id) || 0) + 1);
      latestCommentByPost.set(c.post_id, c);
    }
    const likedSet = new Set((myLikes || []).map((l) => l.post_id));
    const commentAuthorIds = new Set([...latestCommentByPost.values()].map((c) => c.author_id as string));
    const missingAuthorIds = [...commentAuthorIds].filter((id) => !authorMap.has(id));
    if (missingAuthorIds.length) {
      const { data: moreAuthors } = await sb
        .from('profiles')
        .select('id, full_name, photo_url')
        .in('id', missingAuthorIds);
      for (const a of moreAuthors || []) authorMap.set(a.id, a);
    }

    const enriched = list.map((p) => {
      const a = authorMap.get(p.author_id);
      const latest = latestCommentByPost.get(p.id);
      const ca = latest ? authorMap.get(latest.author_id) : null;
      return {
        ...p,
        photo_urls: (p.photo_urls || []).map((u: string) => mapMediaUrl(u) || u),
        before_url: mapMediaUrl(p.before_url),
        after_url: mapMediaUrl(p.after_url),
        author_name: a?.full_name ?? null,
        author_photo_url: a?.photo_url ?? null,
        like_count: likeCount.get(p.id) || 0,
        comment_count: commentCount.get(p.id) || 0,
        liked_by_me: likedSet.has(p.id),
        latest_comment: latest
          ? {
              ...latest,
              author_name: ca?.full_name ?? null,
              author_photo_url: ca?.photo_url ?? null,
            }
          : null,
      };
    });

    return res.json({
      community: profile.community,
      posts: enriched,
      next_cursor,
    });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

router.post('/posts', async (req, res) => {
  try {
    const parsed = createPostSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const profile = await getMemberContext(req.user!.id);
    assertGuidelinesAccepted(profile);

    const filtered = filterUserText(parsed.data.body);
    if (!filtered.ok) return res.status(400).json({ error: filtered.reason });

    const sb = getAdminClient();
    const input = parsed.data;

    let weight_change_lb: number | null = null;
    if (input.include_weight_change) {
      const start = profile.start_weight_lb;
      const current = profile.current_weight_lb;
      if (start != null && current != null) {
        weight_change_lb = Math.round((start - current) * 10) / 10;
      }
    }

    let dose_label: string | null = null;
    if (input.include_dose) {
      const { data: doses } = await sb
        .from('dose_regimens')
        .select('medication_name, amount_mg')
        .eq('user_id', req.user!.id)
        .or('end_date.is.null,end_date.gte.9000-01-01')
        .order('start_date', { ascending: false });
      if (doses?.length) {
        dose_label = doses
          .map((d) => `${d.medication_name} ${Number(d.amount_mg)} mg`)
          .join(' + ');
      }
    }

    const before_url = input.before_url ?? null;
    const after_url = input.after_url ?? null;
    const include_before_after = Boolean(
      input.include_before_after && before_url && after_url
    );
    const photo_urls = (input.photo_urls || []).slice(0, 3);
    if (![...photo_urls, before_url, after_url].every((u) => !u || isOwnMedia(u))) {
      return res.status(400).json({ error: 'Add photos from your device.' });
    }

    // Reactive moderation: posts (including images) go live now; staff remove on violation.
    const { data, error } = await sb
      .from('community_posts')
      .insert({
        community_id: profile.community_id,
        author_id: req.user!.id,
        body: input.body,
        photo_urls,
        include_weight_change: input.include_weight_change,
        include_before_after,
        include_dose: input.include_dose,
        weight_change_lb: input.include_weight_change ? weight_change_lb : null,
        before_url: include_before_after ? before_url : null,
        after_url: include_before_after ? after_url : null,
        dose_label: input.include_dose ? dose_label : null,
        moderation_status: 'approved',
      })
      .select('*')
      .single();

    if (error) return res.status(500).json({ error: error.message });
    return res.status(201).json({
      post: {
        ...data,
        author_name: profile.full_name,
        author_photo_url: profile.photo_url,
        like_count: 0,
        comment_count: 0,
        liked_by_me: false,
      },
    });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

router.delete('/posts/:id', async (req, res) => {
  try {
    const post = await getOwnPost(req.params.id, req.user!.id);
    await destroyPostMedia(post);
    const { error } = await getAdminClient()
      .from('community_posts')
      .delete()
      .eq('id', post.id)
      .eq('author_id', req.user!.id);
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ ok: true });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message });
  }
});

router.post('/posts/:id/like', async (req, res) => {
  try {
    const profile = await getMemberContext(req.user!.id);
    await getVisiblePost(req.params.id, req.user!.id, profile.community_id);
    const { error } = await getAdminClient().from('post_likes').upsert(
      { post_id: req.params.id, user_id: req.user!.id },
      { onConflict: 'post_id,user_id', ignoreDuplicates: true }
    );
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ liked: true });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message });
  }
});

router.delete('/posts/:id/like', async (req, res) => {
  try {
    const { error } = await getAdminClient()
      .from('post_likes')
      .delete()
      .eq('post_id', req.params.id)
      .eq('user_id', req.user!.id);
    if (error) return res.status(500).json({ error: error.message });
    return res.json({ liked: false });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message });
  }
});

router.get('/posts/:id/comments', async (req, res) => {
  try {
    const profile = await getMemberContext(req.user!.id);
    await getVisiblePost(req.params.id, req.user!.id, profile.community_id);
    const sb = getAdminClient();
    const visible = await callRpc<any[]>('community_visible_comments', {
      p_viewer: req.user!.id,
      p_post_ids: [req.params.id],
    });
    const authorIds = [...new Set(visible.map((c) => c.author_id))];
    const { data: authors } = authorIds.length
      ? await sb.from('profiles').select('id, full_name, photo_url').in('id', authorIds)
      : { data: [] as any[] };
    const authorMap = new Map((authors || []).map((a) => [a.id, a]));

    return res.json({
      comments: visible.map((c) => {
        const a = authorMap.get(c.author_id);
        return {
          ...c,
          author_name: a?.full_name ?? null,
          author_photo_url: a?.photo_url ?? null,
        };
      }),
    });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message });
  }
});

router.post('/posts/:id/comments', async (req, res) => {
  try {
    const parsed = createCommentSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });

    const profile = await getMemberContext(req.user!.id);
    assertGuidelinesAccepted(profile);

    const filtered = filterUserText(parsed.data.body);
    if (!filtered.ok) return res.status(400).json({ error: filtered.reason });

    await getVisiblePost(req.params.id, req.user!.id, profile.community_id);

    const { data, error } = await getAdminClient()
      .from('post_comments')
      .insert({
        post_id: req.params.id,
        author_id: req.user!.id,
        body: parsed.data.body,
      })
      .select('*')
      .single();
    if (error) return res.status(500).json({ error: error.message });
    return res.status(201).json({
      comment: {
        ...data,
        author_name: profile.full_name,
        author_photo_url: profile.photo_url,
      },
    });
  } catch (e: any) {
    return res.status(e.status || 400).json({ error: e.message, code: e.code });
  }
});

router.delete('/comments/:id', async (req, res) => {
  const { data, error } = await getAdminClient()
    .from('post_comments')
    .delete()
    .eq('id', req.params.id)
    .eq('author_id', req.user!.id)
    .is('removed_at', null)
    .select('id');
  if (error) return res.status(500).json({ error: error.message });
  if (!data?.length) return res.status(404).json({ error: 'Comment not found' });
  return res.json({ ok: true });
});

type ReportResult = { duplicate: boolean; case_id?: string; new_case?: boolean };

async function submitReport(
  reporterId: string,
  targetType: 'post' | 'comment' | 'member',
  targetId: string,
  input: { reason: string; details?: string | null }
) {
  const result = await callRpc<ReportResult>('submit_content_report', {
    p_reporter: reporterId,
    p_target_type: targetType,
    p_target_id: targetId,
    p_reason: input.reason,
    p_details: input.details ?? null,
  });
  if (result.case_id) await notifyModerators(result.case_id, 'new_report');
  return { ok: true, already_reported: result.duplicate };
}

async function blockMember(userId: string, blockedId: string, postId?: string | null, commentId?: string | null) {
  const result = await callRpc<{ already_blocked: boolean; case_id?: string }>('block_member', {
    p_user: userId,
    p_blocked: blockedId,
    p_post_id: postId ?? null,
    p_comment_id: commentId ?? null,
  });
  if (result.case_id) await notifyModerators(result.case_id, 'new_block');
}

function fail(res: Response, e: any) {
  return res.status(e.status || 400).json({ error: e.message, code: e.code });
}

/** The post must be in the reporter's community. A repeat report of a post they no longer see is fine. */
async function postForReport(postId: string, communityId: string) {
  const { data } = UUID.test(postId)
    ? await getAdminClient()
        .from('community_posts')
        .select('id, author_id')
        .eq('id', postId)
        .eq('community_id', communityId)
        .is('removed_at', null)
        .maybeSingle()
    : { data: null };
  if (!data) throw Object.assign(new Error('Post not found'), { status: 404 });
  return data;
}

router.post('/posts/:id/report', async (req, res) => {
  try {
    const parsed = reportPostSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const profile = await getMemberContext(req.user!.id);
    const post = await postForReport(req.params.id, profile.community_id);
    const result = await submitReport(req.user!.id, 'post', post.id, parsed.data);
    if (parsed.data.hide_author) await blockMember(req.user!.id, post.author_id, post.id);
    return res.json(result);
  } catch (e: any) {
    return fail(res, e);
  }
});

router.post('/comments/:id/report', async (req, res) => {
  try {
    const parsed = reportCommentSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const profile = await getMemberContext(req.user!.id);
    const { data: comment } = UUID.test(req.params.id)
      ? await getAdminClient()
          .from('post_comments')
          .select('id, post_id')
          .eq('id', req.params.id)
          .is('removed_at', null)
          .maybeSingle()
      : { data: null };
    if (!comment) return res.status(404).json({ error: 'Comment not found' });
    await postForReport(comment.post_id, profile.community_id);
    return res.json(await submitReport(req.user!.id, 'comment', comment.id, parsed.data));
  } catch (e: any) {
    return fail(res, e);
  }
});

/** Only members of the same community can see, and so report or block, each other. */
async function assertSameCommunity(memberId: string, communityId: string) {
  const { data } = UUID.test(memberId)
    ? await getAdminClient()
        .from('profiles')
        .select('id')
        .eq('id', memberId)
        .eq('community_id', communityId)
        .is('deleted_at', null)
        .maybeSingle()
    : { data: null };
  if (!data) throw Object.assign(new Error('Member not found'), { status: 404 });
}

router.post('/members/:id/report', async (req, res) => {
  try {
    const parsed = reportMemberSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const profile = await getMemberContext(req.user!.id);
    await assertSameCommunity(req.params.id, profile.community_id);
    return res.json(await submitReport(req.user!.id, 'member', req.params.id, parsed.data));
  } catch (e: any) {
    return fail(res, e);
  }
});

/** Block: neither member sees or can interact with the other, and moderators are notified. */
router.post(['/blocks', '/hide-member'], async (req, res) => {
  try {
    const parsed = hideMemberSchema.safeParse(req.body);
    if (!parsed.success) return res.status(400).json({ error: parsed.error.flatten() });
    const profile = await getMemberContext(req.user!.id);
    await assertSameCommunity(parsed.data.hidden_user_id, profile.community_id);
    await blockMember(
      req.user!.id,
      parsed.data.hidden_user_id,
      parsed.data.post_id,
      parsed.data.comment_id
    );
    return res.json({ ok: true });
  } catch (e: any) {
    return fail(res, e);
  }
});

router.get('/blocks', async (req, res) => {
  const sb = getAdminClient();
  const { data, error } = await sb
    .from('hidden_members')
    .select('hidden_user_id, created_at')
    .eq('user_id', req.user!.id)
    .order('created_at', { ascending: false });
  if (error) return res.status(500).json({ error: error.message });
  const ids = (data || []).map((r) => r.hidden_user_id);
  const { data: people } = ids.length
    ? await sb.from('profiles').select('id, full_name, photo_url').in('id', ids)
    : { data: [] as any[] };
  const byId = new Map((people || []).map((p) => [p.id, p]));
  return res.json({
    blocks: (data || []).map((r) => ({
      user_id: r.hidden_user_id,
      blocked_at: r.created_at,
      name: byId.get(r.hidden_user_id)?.full_name ?? null,
      photo_url: byId.get(r.hidden_user_id)?.photo_url ?? null,
    })),
  });
});

/** Only the caller's own block is lifted. Removed content and the other member's block still apply. */
router.delete('/blocks/:userId', async (req, res) => {
  if (!UUID.test(req.params.userId)) return res.status(404).json({ error: 'Member not found' });
  const { error } = await getAdminClient()
    .from('hidden_members')
    .delete()
    .eq('user_id', req.user!.id)
    .eq('hidden_user_id', req.params.userId);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ ok: true });
});

export default router;

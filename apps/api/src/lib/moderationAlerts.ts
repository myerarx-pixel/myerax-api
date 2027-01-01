import { REPORT_REASON_LABELS, type ReportReason } from '../shared';
import { env } from '../env';
import { getAdminClient } from '../supabase';
import { sendExpoPush } from './pushSend';
import { callRpc } from './rpc';

type AlertKind = 'new_report' | 'new_block' | 'due_soon' | 'escalated' | 'overdue';
type ChannelResult = 'sent' | 'failed' | 'not_configured' | 'no_devices';

const MAX_ATTEMPTS = 8;

const SUBJECT: Record<AlertKind, string> = {
  new_report: 'New report to review',
  new_block: 'A member was blocked: content to review',
  due_soon: 'Report due in under 12 hours',
  escalated: 'URGENT: report due in under 4 hours',
  overdue: 'OVERDUE: report is past the 24-hour limit',
};

async function post(url: string, headers: Record<string, string>, body: unknown): Promise<ChannelResult> {
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(5000),
    });
    if (res.ok) return 'sent';
    console.warn('[moderation] alert rejected', new URL(url).host, res.status);
  } catch (e: any) {
    console.warn('[moderation] alert failed', new URL(url).host, e?.message || e);
  }
  return 'failed';
}

/** Discord requires `content` and rejects Slack's `text`. Every other receiver gets `text` plus the case fields. */
export function webhookBody(url: string, message: string, extra: Record<string, unknown>) {
  const host = new URL(url).hostname;
  return /(^|\.)discord(app)?\.com$/.test(host) ? { content: message } : { text: message, ...extra };
}

async function sendPush(title: string, body: string, caseId: string): Promise<ChannelResult> {
  const { data } = await getAdminClient()
    .from('profiles')
    .select('id')
    .eq('role', 'admin')
    .is('suspended_at', null)
    .is('deleted_at', null);
  const ids = (data || []).map((r: any) => r.id as string);
  const sent = await sendExpoPush(ids, { title, body, data: { type: 'moderation', case_id: caseId } });
  return sent > 0 ? 'sent' : 'no_devices';
}

/** Deliver one queued notification and record what happened on every channel. */
async function deliver(row: { id: string; case_id: string; kind: AlertKind; attempts: number }) {
  const sb = getAdminClient();
  const { data: c } = await sb
    .from('moderation_cases')
    .select('id, target_type, status, due_at, report_count, block_count')
    .eq('id', row.case_id)
    .maybeSingle();
  if (!c) return;

  const reasons = new Set<string>();
  for (const table of ['post_reports', 'comment_reports', 'member_reports']) {
    const { data } = await sb.from(table).select('reason').eq('case_id', c.id).limit(20);
    for (const r of data || []) reasons.add(REPORT_REASON_LABELS[r.reason as ReportReason] || r.reason);
  }

  // No names, content or health data in the alert: it leaves our systems.
  const title = SUBJECT[row.kind];
  const link = env.adminUrl ? `${env.adminUrl.replace(/\/$/, '')}/?case=${c.id}` : '';
  const text = [
    `Type: ${c.target_type}`,
    `Reports: ${c.report_count} · Blocks: ${c.block_count}`,
    reasons.size ? `Reasons: ${[...reasons].join(', ')}` : '',
    `Respond before: ${new Date(c.due_at).toUTCString()}`,
    link ? `Open: ${link}` : 'Open the My Era admin panel → Reports.',
  ]
    .filter(Boolean)
    .join('\n');

  const recipients =
    row.kind === 'escalated' || row.kind === 'overdue'
      ? [...env.moderationEmails, ...env.moderationEscalationEmails]
      : env.moderationEmails;

  const [push, email, webhook] = await Promise.all([
    sendPush(title, `Review it before ${new Date(c.due_at).toUTCString()}.`, c.id).catch(
      (): ChannelResult => 'failed'
    ),
    env.resendApiKey && env.moderationEmailFrom && recipients.length
      ? post(
          'https://api.resend.com/emails',
          { Authorization: `Bearer ${env.resendApiKey}` },
          { from: env.moderationEmailFrom, to: [...new Set(recipients)], subject: `[My Era Rx] ${title}`, text }
        )
      : ('not_configured' as ChannelResult),
    env.moderationWebhookUrl
      ? post(
          env.moderationWebhookUrl,
          {},
          webhookBody(env.moderationWebhookUrl, `${title}\n${text}`, { kind: row.kind, case_id: c.id, due_at: c.due_at })
        )
      : ('not_configured' as ChannelResult),
  ]);

  await sb
    .from('moderation_notifications')
    .update({
      channels: { push, email, webhook },
      delivered: [push, email, webhook].includes('sent'),
      attempts: row.attempts + 1,
      last_attempt_at: new Date().toISOString(),
    })
    .eq('id', row.id);
}

/**
 * Tell the moderation team about a report or block. The record is written first, so a failed
 * send is retried by the scheduled check. Never throws: the member's report is already saved.
 */
export async function notifyModerators(caseId: string, kind: 'new_report' | 'new_block'): Promise<void> {
  try {
    const { data, error } = await getAdminClient()
      .from('moderation_notifications')
      .insert({ case_id: caseId, kind })
      .select('id, case_id, kind, attempts')
      .single();
    if (error) throw error;
    await deliver(data as any);
  } catch (e: any) {
    console.error('[moderation] notify failed', e?.message || e);
  }
}

/** Queue 12h / 20h / 24h deadline alerts and retry anything undelivered. Run every 15–60 minutes. */
export async function runModerationDeadlineCheck(): Promise<{ queued: number; attempted: number }> {
  const queued = await callRpc<number>('queue_moderation_deadline_alerts', {});
  const { data, error } = await getAdminClient()
    .from('moderation_notifications')
    .select('id, case_id, kind, attempts')
    .eq('delivered', false)
    .lt('attempts', MAX_ATTEMPTS)
    .order('created_at', { ascending: true })
    .limit(25);
  if (error) throw new Error(error.message);
  await Promise.all((data || []).map((row) => deliver(row as any)));
  return { queued, attempted: (data || []).length };
}

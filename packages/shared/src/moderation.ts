/** Promise made to members and to Apple (Guideline 1.2): act on reports within 24 hours. */
export const MODERATION_SLA_HOURS = 24;

export const REPORT_REASONS = [
  'harassment',
  'inappropriate',
  'inappropriate_photo',
  'spam',
  'impersonation',
  'abusive',
  'unsafe_medical',
  'other',
] as const;

export type ReportReason = (typeof REPORT_REASONS)[number];

export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  harassment: 'Harassment or bullying',
  inappropriate: 'Inappropriate or offensive content',
  inappropriate_photo: 'Nudity or inappropriate photo',
  spam: 'Spam or selling',
  impersonation: 'Impersonation',
  abusive: 'Abusive behavior',
  unsafe_medical: 'Unsafe medical advice',
  other: 'Something else',
};

export const REPORT_DETAILS_MAX = 1000;

export type ModerationStatus =
  | 'pending'
  | 'under_review'
  | 'action_required'
  | 'resolved'
  | 'dismissed';

export const ACTIVE_MODERATION_STATUSES: ModerationStatus[] = [
  'pending',
  'under_review',
  'action_required',
];

export const MODERATION_ACTIONS = [
  'start_review',
  'action_required',
  'dismiss',
  'reopen',
  'remove_content',
  'suspend_user',
  'eject_user',
  'remove_and_suspend',
  'remove_and_eject',
] as const;

export type ModerationAction = (typeof MODERATION_ACTIONS)[number];

export type DeadlineState = 'ok' | 'due_soon' | 'escalated' | 'overdue';

/** Same thresholds as queue_moderation_deadline_alerts() in the database. */
export function deadlineState(dueAt: string, now = Date.now()): DeadlineState {
  const hoursLeft = (new Date(dueAt).getTime() - now) / 3_600_000;
  if (hoursLeft <= 0) return 'overdue';
  if (hoursLeft <= 4) return 'escalated';
  if (hoursLeft <= 12) return 'due_soon';
  return 'ok';
}

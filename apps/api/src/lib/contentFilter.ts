/**
 * Lightweight server-side UGC filter for posts/comments.
 * Blocks obvious profanity, slurs, and common harassment patterns before publish.
 */

const BLOCKED = [
  // Profanity / sexual
  /\bf+u+c+k+(?:ing|er|ed|s)?\b/i,
  /\bs+h+[i1]+t+(?:s|ty|ting)?\b/i,
  /\ba+s+s+h+o+l+e+s?\b/i,
  /\bb+i+t+c+h+(?:es|ing)?\b/i,
  /\bc+u+n+t+s?\b/i,
  /\bd+i+c+k+s?\b/i,
  /\bp+o+r+n+(?:o|ography)?\b/i,
  /\bn+u+d+e+s?\b/i,
  /\bs+e+x+y?\b/i,
  // Slurs / hate (common English forms — not exhaustive)
  /\bn+[i1]+gg+(?:a|er)s?\b/i,
  /\bf+a+g+(?:got|gots|s)?\b/i,
  /\br+e+t+a+r+d+(?:ed|s)?\b/i,
  /\bk+i+k+e+s?\b/i,
  /\bs+p+[i1]+c+s?\b/i,
  // Harassment / threats
  /\bk+i+l+l\s+y+(?:ou|ourself)\b/i,
  /\bk+y+s+\b/i,
  /\bi\s+hope\s+you\s+die\b/i,
  /\bg+o\s+die\b/i,
  // Medication sourcing / selling (community rules)
  /\b(?:sell|selling|buy|buying|source|sourcing)\s+(?:ozempic|wegovy|mounjaro|zepbound|semaglutide|tirzepatide)\b/i,
  /\b(?:dm\s+me|message\s+me)\s+(?:for|to)\s+(?:meds?|pens?|vials?)\b/i,
];

export type ContentFilterResult =
  | { ok: true }
  | { ok: false; reason: string };

export function filterUserText(raw: string): ContentFilterResult {
  const text = String(raw || '').trim();
  if (!text) return { ok: false, reason: 'Write something before posting.' };

  for (const pattern of BLOCKED) {
    if (pattern.test(text)) {
      return {
        ok: false,
        reason:
          'That text can’t be posted. Please follow community guidelines — no harassment, slurs, sexual content, or buying/selling medication.',
      };
    }
  }
  return { ok: true };
}

export const COMMUNITY_GUIDELINES_VERSION = '2026-12-04';

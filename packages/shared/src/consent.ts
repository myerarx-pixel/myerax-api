/** Describe which required consent timestamps are missing on a profile row. */
export function missingConsentItems(profile: {
  age_confirmed_at?: string | null;
  health_consent_accepted_at?: string | null;
} | null | undefined): Array<'age_us' | 'health'> {
  const missing: Array<'age_us' | 'health'> = [];
  if (!profile?.age_confirmed_at) missing.push('age_us');
  if (!profile?.health_consent_accepted_at) missing.push('health');
  return missing;
}

/** User-facing message naming the missing consent item(s). */
export function missingConsentMessage(
  missing: Array<'age_us' | 'health'>
): string | null {
  if (missing.length === 0) return null;
  const hasAge = missing.includes('age_us');
  const hasHealth = missing.includes('health');
  if (hasAge && hasHealth) {
    return 'Confirm you are 18+, live in the United States, and consent to health data collection before finishing setup.';
  }
  if (hasAge) {
    return 'Confirm you are 18 or older and live in the United States before finishing setup.';
  }
  return 'Consent to health data collection before finishing setup.';
}

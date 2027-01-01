/**
 * Bump when Terms or Privacy content changes materially.
 * The app then asks every member to accept again before they can continue.
 */
export const TERMS_VERSION = '2026-12-05';
export const PRIVACY_VERSION = '2026-12-05';

/**
 * Oldest Terms version the API accepts for community features (versions are ISO dates).
 * Raise it to force older app builds to re-accept too.
 */
export const MIN_TERMS_VERSION = '2026-12-05';

export function termsAreCurrent(
  profile: { terms_version?: string | null; legal_accepted_at?: string | null } | null | undefined
): boolean {
  return !!profile?.legal_accepted_at && profile.terms_version === TERMS_VERSION;
}

export function termsMeetMinimum(
  profile: { terms_version?: string | null; legal_accepted_at?: string | null } | null | undefined
): boolean {
  return (
    !!profile?.legal_accepted_at && !!profile.terms_version && profile.terms_version >= MIN_TERMS_VERSION
  );
}

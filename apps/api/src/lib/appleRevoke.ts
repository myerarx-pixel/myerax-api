import crypto from 'crypto';
import { getAdminClient } from '../supabase';

/**
 * Revoke Sign in with Apple authorization when an Apple-linked account is deleted.
 * Requires APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_CLIENT_ID, APPLE_PRIVATE_KEY (PEM or base64).
 * No-ops with a warning when credentials are not configured.
 */
export async function revokeAppleIdentityIfNeeded(userId: string): Promise<void> {
  const teamId = process.env.APPLE_TEAM_ID || '';
  const keyId = process.env.APPLE_KEY_ID || '';
  const clientId = process.env.APPLE_CLIENT_ID || '';
  let privateKey = process.env.APPLE_PRIVATE_KEY || '';
  if (!privateKey) return;

  // Allow base64-encoded PEM in env
  if (!privateKey.includes('BEGIN')) {
    try {
      privateKey = Buffer.from(privateKey, 'base64').toString('utf8');
    } catch {
      console.warn('[apple] APPLE_PRIVATE_KEY is not valid PEM/base64');
      return;
    }
  }
  if (!teamId || !keyId || !clientId) {
    console.warn('[apple] Apple revoke skipped — set APPLE_TEAM_ID, APPLE_KEY_ID, APPLE_CLIENT_ID, APPLE_PRIVATE_KEY');
    return;
  }

  try {
    const sb = getAdminClient();
    const { data, error } = await sb.auth.admin.getUserById(userId);
    if (error || !data.user) return;

    const appleIdentity = (data.user.identities || []).find((i) => i.provider === 'apple');
    if (!appleIdentity) return;

    // Prefer refresh token from identity data when Supabase exposes it
    const refreshToken =
      (appleIdentity as any)?.identity_data?.refresh_token ||
      (appleIdentity as any)?.identity_data?.provider_refresh_token ||
      null;

    // Fallback: authorization code is not retained; without a token we cannot revoke remotely
    const token = refreshToken || process.env.APPLE_REVOKE_FALLBACK_TOKEN || '';
    if (!token) {
      console.warn(
        '[apple] Apple identity found but no refresh token available to revoke for user',
        userId
      );
      return;
    }

    const clientSecret = makeAppleClientSecret({ teamId, keyId, clientId, privateKey });
    const body = new URLSearchParams({
      client_id: clientId,
      client_secret: clientSecret,
      token,
      token_type_hint: 'refresh_token',
    });

    const resp = await fetch('https://appleid.apple.com/auth/revoke', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    if (!resp.ok) {
      const text = await resp.text().catch(() => '');
      console.warn('[apple] revoke failed', resp.status, text.slice(0, 200));
    }
  } catch (e: any) {
    console.warn('[apple] revoke error', e?.message || e);
  }
}

function makeAppleClientSecret(opts: {
  teamId: string;
  keyId: string;
  clientId: string;
  privateKey: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const header = { alg: 'ES256', kid: opts.keyId };
  const payload = {
    iss: opts.teamId,
    iat: now,
    exp: now + 60 * 30,
    aud: 'https://appleid.apple.com',
    sub: opts.clientId,
  };

  const encodedHeader = base64url(JSON.stringify(header));
  const encodedPayload = base64url(JSON.stringify(payload));
  const data = `${encodedHeader}.${encodedPayload}`;

  const key = crypto.createPrivateKey(opts.privateKey);
  const sig = crypto.sign('sha256', Buffer.from(data), {
    key,
    dsaEncoding: 'ieee-p1363',
  });
  return `${data}.${base64url(sig)}`;
}

function base64url(input: string | Buffer): string {
  const buf = Buffer.isBuffer(input) ? input : Buffer.from(input);
  return buf
    .toString('base64')
    .replace(/=/g, '')
    .replace(/\+/g, '-')
    .replace(/\//g, '_');
}

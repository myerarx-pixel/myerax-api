import { Request, Response, NextFunction } from 'express';
import { termsMeetMinimum } from '../shared';
import { getAdminClient } from '../supabase';

export interface AuthUser {
  id: string;
  email: string;
  role?: 'member' | 'admin';
}

declare global {
  namespace Express {
    interface Request {
      user?: AuthUser;
      accessToken?: string;
    }
  }
}

export async function requireAuth(req: Request, res: Response, next: NextFunction) {
  const header = req.headers.authorization;
  if (!header?.startsWith('Bearer ')) {
    return res.status(401).json({ error: 'Missing authorization token' });
  }
  const token = header.slice(7);
  try {
    const { data, error } = await getAdminClient().auth.getUser(token);
    if (error || !data.user) {
      return res.status(401).json({ error: 'Invalid or expired token' });
    }
    req.user = { id: data.user.id, email: data.user.email || '' };
    req.accessToken = token;
    return next();
  } catch (err) {
    console.error(err);
    return res.status(401).json({ error: 'Auth failed' });
  }
}

type AccountState = {
  suspended_at?: string | null;
  banned_at?: string | null;
  deleted_at?: string | null;
};

/** Error for an account that may not use the app, or null when it is in good standing. */
export function accountBlock(p: AccountState | null | undefined) {
  if (!p || p.deleted_at) return { status: 401, error: 'Account deleted', code: 'ACCOUNT_DELETED' };
  if (p.banned_at) {
    return {
      status: 403,
      error: 'This account was permanently removed for breaking the community rules.',
      code: 'ACCOUNT_BANNED',
    };
  }
  if (p.suspended_at) {
    return { status: 403, error: 'This account is suspended.', code: 'ACCOUNT_SUSPENDED' };
  }
  return null;
}

/** Block deleted / suspended / ejected members. Checked on every request, so live sessions stop too. */
export async function requireActiveMember(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { data, error } = await getAdminClient()
    .from('profiles')
    .select('role, suspended_at, banned_at, deleted_at')
    .eq('id', req.user.id)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  const blocked = accountBlock(data);
  if (blocked) return res.status(blocked.status).json({ error: blocked.error, code: blocked.code });
  req.user.role = (data!.role as 'member' | 'admin') || 'member';
  return next();
}

/** Community features need an accepted Terms of Use on record. */
export async function requireTerms(req: Request, res: Response, next: NextFunction) {
  const { data, error } = await getAdminClient()
    .from('profiles')
    .select('terms_version, legal_accepted_at')
    .eq('id', req.user!.id)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!termsMeetMinimum(data)) {
    return res.status(403).json({
      error: 'Accept the Terms of Use to use the community. Update the app if you don’t see them.',
      code: 'TERMS_REQUIRED',
    });
  }
  return next();
}

export async function requireAdmin(req: Request, res: Response, next: NextFunction) {
  if (!req.user) return res.status(401).json({ error: 'Unauthorized' });
  const { data, error } = await getAdminClient()
    .from('profiles')
    .select('role, suspended_at, deleted_at')
    .eq('id', req.user.id)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data || data.deleted_at || data.suspended_at || data.role !== 'admin') {
    return res.status(403).json({ error: 'Admin only' });
  }
  req.user.role = 'admin';
  return next();
}

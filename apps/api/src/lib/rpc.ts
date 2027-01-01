import { getAdminClient } from '../supabase';

const STATUS_BY_HINT: Record<string, number> = {
  NOT_FOUND: 404,
  FORBIDDEN: 403,
  RATE_LIMITED: 429,
  CONFLICT: 409,
  SELF_REPORT: 400,
  SELF_BLOCK: 400,
  BAD_ACTION: 400,
};

/** Call a database function; its `hint` becomes the error code and HTTP status. */
export async function callRpc<T>(fn: string, args: Record<string, unknown>): Promise<T> {
  const { data, error } = await getAdminClient().rpc(fn, args);
  if (error) {
    const hint = error.hint || '';
    throw Object.assign(new Error(error.message), {
      status: STATUS_BY_HINT[hint] || 500,
      code: STATUS_BY_HINT[hint] ? hint : undefined,
    });
  }
  return data as T;
}

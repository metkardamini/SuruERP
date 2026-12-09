// One error shape for the whole API: { error: { code, message } } with a matching HTTP status.
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) { super(message); }
}

type PgError = { code?: string; message?: string } | null | undefined;

/** Turns a database error into a plain-language API error. `what` names the record, e.g. "customer". */
export function fromDb(err: PgError, what = 'record'): ApiError {
  const code = err?.code ?? '';
  const msg = (err?.message ?? 'Unknown database error').replace(/^.*?ERROR:\s*/, '');
  if (code === '40001') return new ApiError(409, 'stale', `Someone else changed this ${what} at the same time. Reload and make your change again.`);
  if (code === '42501' || /row-level security/i.test(msg)) return new ApiError(403, 'forbidden', `You do not have permission to change ${what}s.`);
  if (code === '23505') return new ApiError(409, 'duplicate', `A ${what} with these details already exists.`);
  if (code === '23503') return new ApiError(409, 'in_use', `This ${what} is linked to other records, so it cannot be changed this way.`);
  if (code === 'PGRST301' || /JWT/i.test(msg)) return new ApiError(401, 'signed_out', 'Your session has ended. Please sign in again.');
  return new ApiError(500, 'db_error', msg);
}

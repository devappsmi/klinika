/** PostgreSQL SQLSTATE of an error, whether thrown by pg directly or wrapped by drizzle (`cause`). */
export function pgCode(e: unknown): string | undefined {
  if (typeof e !== 'object' || e === null) return undefined;
  const err = e as { code?: unknown; cause?: { code?: unknown } };
  if (typeof err.code === 'string' && /^[0-9A-Z]{5}$/.test(err.code)) return err.code;
  return typeof err.cause?.code === 'string' ? err.cause.code : undefined;
}

export const isUniqueViolation = (e: unknown): boolean => pgCode(e) === '23505';
export const isExclusionViolation = (e: unknown): boolean => pgCode(e) === '23P01';

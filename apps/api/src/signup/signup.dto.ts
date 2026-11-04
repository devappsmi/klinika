import { z } from 'zod';
import { isIanaTimezone } from '../common/timezone.js';

const Email = z.string().trim().toLowerCase().email().max(254);
const Locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/).max(35);

export const SignupSchema = z.object({
  email: Email,
  password: z.string().min(1).max(256),
  displayName: z.string().trim().min(1).max(200),
  clinicName: z.string().trim().min(1).max(200),
  countryCode: z.string().length(2).regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2, uppercase'),
  timezone: z.string().refine(isIanaTimezone, 'must be an IANA timezone, e.g. Asia/Jakarta'),
  locale: Locale.default('en'),
  /** The versions shown on the form — must still be the ones in force (hpj). */
  tosDocumentId: z.string().uuid(),
  dpaDocumentId: z.string().uuid(),
  acceptTerms: z.literal(true, { errorMap: () => ({ message: 'The Terms of Service and the Data Processing Agreement must be accepted' }) }),
  /** Optional client-side device hash; advisory signal only (hpm AC-2). */
  fingerprint: z.string().regex(/^[0-9a-f]{16,64}$/).optional(),
});
export type SignupDto = z.infer<typeof SignupSchema>;

export const ResendSchema = z.object({ email: Email });
export type ResendDto = z.infer<typeof ResendSchema>;

export const VerifySchema = z.object({
  token: z.string().min(20).max(200),
  /** The password chosen at sign-up — proves the person verifying is the person who signed up. */
  password: z.string().min(1).max(256),
});
export type VerifyDto = z.infer<typeof VerifySchema>;

/** The reviewer is the signed-in staff member; the note is kept in the audit trail. */
export const ReviewSchema = z.object({
  note: z.string().trim().max(1000).optional(),
});
export type ReviewDto = z.infer<typeof ReviewSchema>;

export const ListSignupsSchema = z.object({
  status: z.enum(['pending_verification', 'held', 'provisioned', 'rejected']).optional(),
  limit: z.coerce.number().int().min(1).max(500).default(100),
});

export const DisposableDomainsSchema = z.object({
  domains: z.array(z.string().trim().toLowerCase().regex(/^[a-z0-9.-]+\.[a-z]{2,}$/)).min(1).max(5000),
  source: z.string().trim().min(1).max(120).default('platform-ui'),
});
export type DisposableDomainsDto = z.infer<typeof DisposableDomainsSchema>;

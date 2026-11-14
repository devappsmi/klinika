import { z } from 'zod';
import { singleTenant } from '../config/env.js';
import { SlugSchema } from '../modules/organization/organization.dto.js';

export const EmailSchema = z.string().trim().toLowerCase().email().max(254);
const PasswordInput = z.string().min(1).max(256);
const TotpCode = z.string().regex(/^\d{6}$/, '6 digits');
const RecoveryCode = z.string().min(10).max(12);

/** The Clinic ID is required on a multi-clinic server; a single-clinic server (TENANCY=single) has only one clinic and does not ask for it. */
const needsClinicId = (v: { organizationSlug?: string }) => singleTenant() || v.organizationSlug !== undefined;
const CLINIC_ID_REQUIRED = { message: 'Required', path: ['organizationSlug'] };

export const LoginSchema = z.object({ organizationSlug: SlugSchema.optional(), email: EmailSchema, password: PasswordInput }).refine(needsClinicId, CLINIC_ID_REQUIRED);
export const MfaLoginSchema = z
  .object({ mfaToken: z.string().min(20).max(200), code: TotpCode.optional(), recoveryCode: RecoveryCode.optional() })
  .refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode), 'Provide either code or recoveryCode');
export const ForgotPasswordSchema = z.object({ organizationSlug: SlugSchema.optional(), email: EmailSchema }).refine(needsClinicId, CLINIC_ID_REQUIRED);
export const ResetPasswordSchema = z.object({ token: z.string().min(20).max(200), newPassword: PasswordInput });
export const ChangePasswordSchema = z.object({ currentPassword: PasswordInput, newPassword: PasswordInput });
export const MfaConfirmSchema = z.object({ code: TotpCode });
export const MfaDisableSchema = z.object({ password: PasswordInput, code: TotpCode });

export type LoginDto = z.infer<typeof LoginSchema>;
export type MfaLoginDto = z.infer<typeof MfaLoginSchema>;
export type ForgotPasswordDto = z.infer<typeof ForgotPasswordSchema>;
export type ResetPasswordDto = z.infer<typeof ResetPasswordSchema>;
export type ChangePasswordDto = z.infer<typeof ChangePasswordSchema>;
export type MfaConfirmDto = z.infer<typeof MfaConfirmSchema>;
export type MfaDisableDto = z.infer<typeof MfaDisableSchema>;

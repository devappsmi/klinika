import { z } from 'zod';
import { SlugSchema } from '../modules/organization/organization.dto.js';

export const EmailSchema = z.string().trim().toLowerCase().email().max(254);
const PasswordInput = z.string().min(1).max(256);
const TotpCode = z.string().regex(/^\d{6}$/, '6 digits');
const RecoveryCode = z.string().min(10).max(12);

export const LoginSchema = z.object({ organizationSlug: SlugSchema, email: EmailSchema, password: PasswordInput });
export const MfaLoginSchema = z
  .object({ mfaToken: z.string().min(20).max(200), code: TotpCode.optional(), recoveryCode: RecoveryCode.optional() })
  .refine((v) => Boolean(v.code) !== Boolean(v.recoveryCode), 'Provide either code or recoveryCode');
export const ForgotPasswordSchema = z.object({ organizationSlug: SlugSchema, email: EmailSchema });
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

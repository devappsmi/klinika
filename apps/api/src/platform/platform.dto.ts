import { z } from 'zod';

const Email = z.string().trim().toLowerCase().email().max(254);

export const PlatformLoginSchema = z.object({ email: Email, password: z.string().min(1).max(256) });
export const PlatformMfaSchema = z.object({ mfaToken: z.string().min(20).max(200), code: z.string().regex(/^\d{6}$/) });
export const PlatformChangePasswordSchema = z.object({ currentPassword: z.string().min(1).max(256), newPassword: z.string().min(1).max(256) });
export const PlatformMfaConfirmSchema = z.object({ code: z.string().regex(/^\d{6}$/) });
export const CreateStaffSchema = z.object({ email: Email, displayName: z.string().trim().min(1).max(200), role: z.enum(['admin', 'reviewer']) });
export const UpdateStaffSchema = z
  .object({ role: z.enum(['admin', 'reviewer']).optional(), status: z.enum(['active', 'disabled']).optional(), displayName: z.string().trim().min(1).max(200).optional() })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');

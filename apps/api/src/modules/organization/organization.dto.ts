import { z } from 'zod';
import { isIanaTimezone } from '../../common/timezone.js';

export const SlugSchema = z
  .string()
  .min(2)
  .max(63)
  .regex(/^[a-z0-9][a-z0-9-]*$/, 'lowercase letters, digits and hyphens only');

export const ProvisionOrganizationSchema = z.object({
  slug: SlugSchema,
  name: z.string().trim().min(1).max(200),
  countryCode: z.string().length(2).regex(/^[A-Z]{2}$/, 'ISO 3166-1 alpha-2, uppercase'),
  timezone: z.string().refine(isIanaTimezone, 'must be an IANA timezone, e.g. Asia/Jakarta'),
  /** Optional overrides for the default site created with the organization. */
  defaultSite: z
    .object({
      code: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,15}$/).default('MAIN'),
      name: z.string().trim().min(1).max(200).optional(),
    })
    .default({ code: 'MAIN' }),
  /** First Clinic Administrator (UC-06 §4). Receives a one-time temporary password. */
  admin: z.object({
    email: z.string().trim().toLowerCase().email().max(254),
    displayName: z.string().trim().min(1).max(200),
  }),
});
export type ProvisionOrganizationDto = z.infer<typeof ProvisionOrganizationSchema>;

export const CreateSiteSchema = z.object({
  code: z.string().regex(/^[A-Z0-9][A-Z0-9_-]{0,15}$/, 'uppercase code, max 16 chars'),
  name: z.string().trim().min(1).max(200),
  timezone: z.string().refine(isIanaTimezone, 'must be an IANA timezone').optional(),
  address: z.lazy(() => AddressSchema).optional(),
  phone: z.string().trim().max(40).optional(),
  email: z.string().trim().toLowerCase().email().max(254).optional(),
});
export type CreateSiteDto = z.infer<typeof CreateSiteSchema>;

export const AddressSchema = z.object({
  line1: z.string().trim().max(200).optional(),
  line2: z.string().trim().max(200).optional(),
  city: z.string().trim().max(100).optional(),
  region: z.string().trim().max(100).optional(),
  postalCode: z.string().trim().max(20).optional(),
  countryCode: z.string().regex(/^[A-Z]{2}$/).optional(),
});

export const UpdateOrganizationSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    legalName: z.string().trim().max(200).nullable().optional(),
    timezone: z.string().refine(isIanaTimezone, 'must be an IANA timezone').optional(),
    address: AddressSchema.optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
    website: z.string().trim().url().max(200).nullable().optional(),
    facilityIdentifier: z.string().trim().max(100).nullable().optional(),
    facilityIdentifierLabel: z.string().trim().max(60).nullable().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');
export type UpdateOrganizationDto = z.infer<typeof UpdateOrganizationSchema>;

export const UpdateSiteSchema = z
  .object({
    name: z.string().trim().min(1).max(200).optional(),
    timezone: z.string().refine(isIanaTimezone, 'must be an IANA timezone').nullable().optional(),
    address: AddressSchema.optional(),
    phone: z.string().trim().max(40).nullable().optional(),
    email: z.string().trim().toLowerCase().email().max(254).nullable().optional(),
    status: z.enum(['active', 'inactive']).optional(),
  })
  .refine((v) => Object.keys(v).length > 0, 'nothing to update');
export type UpdateSiteDto = z.infer<typeof UpdateSiteSchema>;

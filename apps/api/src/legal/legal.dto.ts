import { z } from 'zod';

const Locale = z.string().regex(/^[a-z]{2,3}(-[A-Za-z0-9]{2,8})*$/).max(35);

export const AcceptLegalSchema = z.object({
  documentIds: z.array(z.string().uuid()).min(1).max(10),
  /** Locale of the text the user was shown; its hash is recorded with the acceptance. */
  locale: Locale.default('en'),
});
export type AcceptLegalDto = z.infer<typeof AcceptLegalSchema>;

export const PublishLegalSchema = z.object({
  kind: z.enum(['tos', 'dpa']),
  version: z.string().regex(/^[0-9A-Za-z][0-9A-Za-z._-]{0,31}$/),
  effectiveFrom: z.coerce.date(),
  isDraft: z.boolean().default(false),
  texts: z
    .array(z.object({ locale: Locale, title: z.string().trim().min(1).max(200), body: z.string().min(1).max(200_000) }))
    .min(1)
    .max(40)
    .refine((t) => new Set(t.map((x) => x.locale)).size === t.length, 'one text per locale')
    .refine((t) => t.some((x) => x.locale === 'en'), 'an English text is required as the fallback'),
});
export type PublishLegalDto = z.infer<typeof PublishLegalSchema>;

export const LocaleQuerySchema = z.object({ locale: Locale.default('en') });

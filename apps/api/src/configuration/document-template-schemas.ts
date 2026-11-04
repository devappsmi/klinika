import { z } from 'zod';

/**
 * Document templates (FR-ADM-011): what the clinic chose for its printed documents — the
 * letterhead every document shares, and per document its title, the optional fields, a footer
 * and the paper. Stored as effective-dated configuration (versioned, audited: FR-ADM-017),
 * per site where sites differ. An empty title means the standard, translated one.
 */
const Footer = z.string().max(500);
const Title = z.string().trim().max(60);
/** An embedded logo: PNG, JPEG or WebP as a data URL, at most ~150 KB. SVG is refused (scripts). */
export const LogoSchema = z
  .string()
  .max(200_000, 'the logo is too large (at most about 150 KB)')
  .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+={0,2}$/, 'a PNG, JPEG or WebP image')
  .nullable();

export const DocumentHeaderSchema = z.object({
  logo: LogoSchema,
  /** The legal name (when the clinic has one) instead of the trading name. */
  useLegalName: z.boolean(),
  address: z.boolean(),
  phone: z.boolean(),
  email: z.boolean(),
  facilityIdentifier: z.boolean(),
  /** Extra letterhead lines (licence, tax number…), one per line. */
  extraText: z.string().max(300).refine((s) => s.split('\n').length <= 4, 'at most 4 lines'),
});
export const PrescriptionTemplateSchema = z.object({
  title: Title,
  showPatientAge: z.boolean(),
  showPatientAddress: z.boolean(),
  showAllergies: z.boolean(),
  showDiagnoses: z.boolean(),
  showLicense: z.boolean(),
  footer: Footer,
  paper: z.enum(['A4', 'A5']),
});
export const ReceiptTemplateSchema = z.object({
  title: Title,
  showCashier: z.boolean(),
  showReference: z.boolean(),
  footer: Footer,
  paper: z.enum(['A4', 'A5', '80mm']),
});
export const InvoiceTemplateSchema = z.object({
  title: Title,
  showPatientAddress: z.boolean(),
  showTaxBreakdown: z.boolean(),
  paymentInstructions: z.string().max(500),
  footer: Footer,
  paper: z.enum(['A4', 'A5']),
});
export const VisitSummaryTemplateSchema = z.object({
  title: Title,
  showVitals: z.boolean(),
  showDiagnoses: z.boolean(),
  showProcedures: z.boolean(),
  showPlan: z.boolean(),
  showPrescriptions: z.boolean(),
  showFollowUp: z.boolean(),
  footer: Footer,
  paper: z.enum(['A4', 'A5']),
});

export type DocumentHeader = z.infer<typeof DocumentHeaderSchema>;
export type PrescriptionTemplate = z.infer<typeof PrescriptionTemplateSchema>;
export type ReceiptTemplate = z.infer<typeof ReceiptTemplateSchema>;
export type InvoiceTemplate = z.infer<typeof InvoiceTemplateSchema>;
export type VisitSummaryTemplate = z.infer<typeof VisitSummaryTemplateSchema>;

export const DEFAULT_HEADER: DocumentHeader = { logo: null, useLegalName: true, address: true, phone: true, email: true, facilityIdentifier: true, extraText: '' };
export const DEFAULT_PRESCRIPTION: PrescriptionTemplate = { title: '', showPatientAge: true, showPatientAddress: false, showAllergies: true, showDiagnoses: false, showLicense: true, footer: '', paper: 'A5' };
export const DEFAULT_RECEIPT: ReceiptTemplate = { title: '', showCashier: true, showReference: true, footer: '', paper: 'A4' };
export const DEFAULT_INVOICE: InvoiceTemplate = { title: '', showPatientAddress: false, showTaxBreakdown: true, paymentInstructions: '', footer: '', paper: 'A4' };
export const DEFAULT_VISIT_SUMMARY: VisitSummaryTemplate = { title: '', showVitals: true, showDiagnoses: true, showProcedures: true, showPlan: true, showPrescriptions: true, showFollowUp: true, footer: '', paper: 'A4' };

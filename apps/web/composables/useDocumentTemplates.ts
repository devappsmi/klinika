/**
 * Document templates (FR-ADM-011): the letterhead every printed document shares and the
 * fields, title, footer and paper size of each of the four configurable documents. Read for
 * the document's site from GET /v1/document-templates; written in Settings → Documents.
 */
export interface DocumentHeader {
  logo: string | null;
  useLegalName: boolean;
  address: boolean;
  phone: boolean;
  email: boolean;
  facilityIdentifier: boolean;
  extraText: string;
}
export type Paper = 'A4' | 'A5' | '80mm';
export interface PrescriptionTemplate { title: string; showPatientAge: boolean; showPatientAddress: boolean; showAllergies: boolean; showDiagnoses: boolean; showLicense: boolean; footer: string; paper: Paper }
export interface ReceiptTemplate { title: string; showCashier: boolean; showReference: boolean; footer: string; paper: Paper }
export interface InvoiceTemplate { title: string; showPatientAddress: boolean; showTaxBreakdown: boolean; paymentInstructions: string; footer: string; paper: Paper }
export interface VisitSummaryTemplate { title: string; showVitals: boolean; showDiagnoses: boolean; showProcedures: boolean; showPlan: boolean; showPrescriptions: boolean; showFollowUp: boolean; footer: string; paper: Paper }
export interface DocumentTemplates {
  header: DocumentHeader;
  prescription: PrescriptionTemplate;
  receipt: ReceiptTemplate;
  invoice: InvoiceTemplate;
  visitSummary: VisitSummaryTemplate;
}

/** The templates in force for a site (the document's own; the clinic's until it is known). */
export function useDocumentTemplates(siteId: Ref<string | null | undefined>) {
  const query = computed(() => (siteId.value ? { siteId: siteId.value } : {}));
  const { data } = useApi<DocumentTemplates>('/v1/document-templates', { query, watch: [query] });
  return data;
}

/** The page size a document prints on (CSS @page), set while its print view is open. */
export function usePaper(paper: Ref<Paper | undefined>) {
  useHead({
    style: computed(() => [{ key: 'paper', innerHTML: `@media print { @page { size: ${paper.value === '80mm' ? '80mm auto' : (paper.value ?? 'A4')}; margin: ${paper.value === '80mm' ? '4mm' : '14mm'}; } }` }]),
    bodyAttrs: { class: computed(() => (paper.value ? `paper-${paper.value.toLowerCase()}` : '')) },
  });
}

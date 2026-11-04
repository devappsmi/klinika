import { Controller, Get, Inject, Injectable, Query } from '@nestjs/common';
import { z } from 'zod';
import { AuthenticatedOnly } from '../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ConfigService } from './config.service.js';
import type { DocumentHeader, InvoiceTemplate, PrescriptionTemplate, ReceiptTemplate, VisitSummaryTemplate } from './document-template-schemas.js';

export interface DocumentTemplates {
  header: DocumentHeader;
  prescription: PrescriptionTemplate;
  receipt: ReceiptTemplate;
  invoice: InvoiceTemplate;
  visitSummary: VisitSummaryTemplate;
}

/** FR-ADM-011: the document templates in force for a site (its own, else the clinic's). */
@Injectable()
export class DocumentTemplatesService {
  constructor(@Inject(ConfigService) private readonly config: ConfigService) {}

  async forSite(siteId: string | null): Promise<DocumentTemplates> {
    const all = await this.config.effective({ siteId });
    const v = <T>(k: string) => all.find((e) => e.key === k)!.value as T;
    return {
      header: v<DocumentHeader>('documents.header'),
      prescription: v<PrescriptionTemplate>('documents.prescription'),
      receipt: v<ReceiptTemplate>('documents.receipt'),
      invoice: v<InvoiceTemplate>('documents.invoice'),
      visitSummary: v<VisitSummaryTemplate>('documents.visit_summary'),
    };
  }
}

@Controller('v1/document-templates')
export class DocumentTemplatesController {
  constructor(@Inject(DocumentTemplatesService) private readonly svc: DocumentTemplatesService) {}

  // Every printed document carries the letterhead: anyone who may print may read it.
  @Get()
  @AuthenticatedOnly()
  get(@Query(new ZodValidationPipe(z.object({ siteId: z.string().uuid().optional() }))) q: { siteId?: string }) {
    return this.svc.forSite(q.siteId ?? null);
  }
}

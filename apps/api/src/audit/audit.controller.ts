import { Controller, Get, Inject, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { AuditSearchSchema, type AuditSearch } from './audit-search.js';
import { AuditService } from './audit.service.js';

/**
 * Audit log viewer API (FR-ADM-014, ticket hpf). GET only — there is deliberately no route
 * that changes or deletes an entry (the registry test asserts it, the DB refuses it anyway).
 */
@Controller('v1/audit-events')
export class AuditController {
  constructor(@Inject(AuditService) private readonly audit: AuditService) {}

  /** JSON array; the next page's cursor travels in the `x-next-cursor` header. */
  @Get()
  @RequirePermission('audit.read')
  async list(@Query(new ZodValidationPipe(AuditSearchSchema)) q: AuditSearch, @Res({ passthrough: true }) reply: FastifyReply) {
    const r = await this.audit.search(q);
    if (r.nextCursor) void reply.header('x-next-cursor', r.nextCursor);
    void reply.header('x-range-from', q.from.toISOString()).header('x-range-to', q.to.toISOString());
    return r.rows.map(({ cursorAt: _c, ...row }) => row);
  }

  @Get('export')
  @RequirePermission('audit.read')
  async export(@Query(new ZodValidationPipe(AuditSearchSchema)) q: AuditSearch, @Res({ passthrough: true }) reply: FastifyReply) {
    const r = await this.audit.exportCsv(q);
    void reply
      .header('content-type', 'text/csv; charset=utf-8')
      .header('content-disposition', `attachment; filename="audit-${q.from.toISOString().slice(0, 10)}_${q.to.toISOString().slice(0, 10)}.csv"`)
      .header('x-export-rows', String(r.rows))
      .header('x-export-truncated', String(r.truncated));
    return r.csv;
  }
}

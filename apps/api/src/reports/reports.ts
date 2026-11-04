import { BadRequestException, Controller, ForbiddenException, Get, Inject, Injectable, NotFoundException, Param, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { BillingContextService } from '../billing/billing-context.js';
import { hasAny, logRead, siteTimeZone, todayIn } from '../clinical/clinical-common.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { eq } from 'drizzle-orm';
import { site } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import type { Principal } from '../tenant/tenant-context.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { BUILDERS } from './builders.js';
import { EXPORT_FORMATS, exportFileName, reportCsv, reportXlsx, type ExportFormat } from './export.js';
import { PeriodQuery, REPORT_ACCESS, REPORT_KEYS, REPORT_PERMISSIONS, resolvePeriod, type PeriodQueryDto, type Report, type ReportKey } from './report-common.js';

/**
 * A site to report on: any site of the clinic the user works at — a closed branch included, so
 * its past can still be reported (resolveSite() is for new records and takes active sites only).
 */
async function reportSite(tx: Tx, p: Principal, requested: string): Promise<string> {
  const [s] = await tx.select({ id: site.id }).from(site).where(eq(site.id, requested)).limit(1);
  if (!s) throw new NotFoundException({ code: 'SITE_NOT_FOUND', message: 'Site not found' });
  if (p.siteIds !== null && !p.siteIds.includes(s.id)) throw new ForbiddenException({ code: 'SITE_FORBIDDEN', message: 'You do not work at this site' });
  return s.id;
}

/** The caller's view of a report: everything, their own activity, or nothing. */
export function scopeOf(p: Principal, key: ReportKey): 'all' | 'own' | null {
  const a = REPORT_ACCESS[key];
  if (hasAny(p, ...a.all)) return 'all';
  if (a.own && hasAny(p, ...a.own)) return 'own';
  return null;
}

const ExportQuery = PeriodQuery.extend({
  format: z.enum(EXPORT_FORMATS).default('csv'),
  table: z.string().regex(/^[A-Za-z]{1,40}$/).optional(),
});
type ExportQueryDto = z.infer<typeof ExportQuery>;
/** `print=true`: the print view (paper or PDF) — audited as an export, like a file. */
const ViewQuery = PeriodQuery.extend({ print: z.literal('true').optional() });

/**
 * Core reports (FR-ADM-015) and their export (FR-ADM-009). Read straight from the operational
 * tables in one tenant transaction — so a report is consistent with itself — and audited: who
 * looked at or took away which figures, for which period.
 */
@Injectable()
export class ReportsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
  ) {}

  /** The reports this caller may open, with the scope each is shown in. */
  catalog() {
    const p = this.ctx.requirePrincipal();
    return { reports: REPORT_KEYS.map((key) => ({ key, scope: scopeOf(p, key) })).filter((r) => r.scope !== null) };
  }

  async run(keyParam: string, q: PeriodQueryDto, purpose: { export?: ExportFormat | 'print'; table?: string } = {}): Promise<Report> {
    if (!(REPORT_KEYS as readonly string[]).includes(keyParam)) throw new NotFoundException({ code: 'REPORT_NOT_FOUND', message: 'No such report' });
    const key = keyParam as ReportKey;
    const p = this.ctx.requirePrincipal();
    const scope = scopeOf(p, key);
    if (!scope) throw new ForbiddenException({ code: 'FORBIDDEN', message: 'You may not open this report' });
    // The site first — before anything is read for it — then its configuration, outside the
    // data transaction (one connection at a time).
    const siteId = q.siteId ? await this.db.withTenant((tx) => reportSite(tx, p, q.siteId!)) : null;
    // The calendar is the chosen site's; a user who works at one site only reads in its zone.
    const zoneSite = siteId ?? (p.siteIds?.length === 1 ? p.siteIds[0]! : null);
    const money = await this.billing.load(zoneSite);
    return this.db.withTenant(async (tx) => {
      const timezone = zoneSite ? await siteTimeZone(tx, zoneSite, money.timezone) : money.timezone;
      const today = todayIn(timezone);
      const period = key === 'receivables' ? { from: today, to: today } : resolvePeriod(q, today);
      const siteIds = siteId ? [siteId] : p.siteIds;
      const built = await BUILDERS[key](tx, { key, scope, userId: p.userId, today, timezone, siteIds, ...period, currency: money.currency, methods: money.methods, taxes: money.taxes });
      if (purpose.table && !built.tables.some((t) => t.key === purpose.table)) throw new BadRequestException({ code: 'REPORT_TABLE_UNKNOWN', message: 'This report has no such table' });
      const meta = { key, from: period.from, to: period.to, scope, siteId, ...(purpose.export ? { format: purpose.export, table: purpose.table ?? null } : {}) };
      // An export (a file, or the print view for paper/PDF) takes the figures away from the
      // screen: recorded as such (FR-ADM-005).
      if (purpose.export) await this.audit.record(tx, { action: 'report.exported', category: 'read', resourceType: 'report', metadata: meta });
      else await logRead(this.audit, tx, 'report.viewed', 'report', undefined, meta);
      return {
        key,
        ...period,
        timezone,
        currency: money.currency,
        currencyDecimals: money.currencyDecimals,
        scope,
        siteIds,
        generatedAt: new Date().toISOString(),
        asOfNow: built.asOfNow ?? false,
        summary: built.summary,
        tables: built.tables,
      };
    });
  }
}

@Controller('v1/reports')
export class ReportsController {
  constructor(@Inject(ReportsService) private readonly svc: ReportsService) {}

  @Get()
  @RequirePermission(...REPORT_PERMISSIONS)
  catalog() {
    return this.svc.catalog();
  }

  @Get(':key')
  @RequirePermission(...REPORT_PERMISSIONS)
  report(@Param('key') key: string, @Query(new ZodValidationPipe(ViewQuery)) q: z.infer<typeof ViewQuery>) {
    const { print, ...period } = q;
    return this.svc.run(key, period, print ? { export: 'print' } : {});
  }

  // Whoever may see a report may take it away as a file (the screen can be printed anyway);
  // the full data export (data.export, PLT-015) is a different thing.
  @Get(':key/export')
  @RequirePermission(...REPORT_PERMISSIONS)
  async export(@Param('key') key: string, @Query(new ZodValidationPipe(ExportQuery)) q: ExportQueryDto, @Res({ passthrough: true }) reply: FastifyReply) {
    const { format, table, ...period } = q;
    const r = await this.svc.run(key, period, { export: format, table });
    const name = exportFileName(r, format, table);
    void reply
      .header('content-type', format === 'csv' ? 'text/csv; charset=utf-8' : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      .header('content-disposition', `attachment; filename="${name}"`)
      .header('cache-control', 'no-store');
    return format === 'csv' ? reportCsv(r, table) : reportXlsx(r, table);
  }
}

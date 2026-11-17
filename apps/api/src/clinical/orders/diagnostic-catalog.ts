import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, or } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { DIAGNOSTIC_CATEGORIES, diagnosticTest, diagnosticTestAnalyte, partnerLab, type DiagnosticAnalyteRow, type DiagnosticTestRow, type PartnerLabRow } from '../../db/schema.js';
import { TenantDb } from '../../db/tenant-db.js';
import { OptText } from '../../pharmacy/pharmacy-common.js';
import { TenantContext } from '../../tenant/tenant-context.js';
import { notFound, rethrowDbGuard } from '../clinical-common.js';

/** A LOINC code as it is written: up to seven digits, a hyphen, a check digit (2345-7). */
export const Loinc = z
  .string()
  .trim()
  .regex(/^[0-9]{1,7}-[0-9]$/, 'A LOINC code looks like 2345-7')
  .optional()
  .nullable()
  .transform((v) => v ?? null);

/** A decimal that fits numeric(18,6): up to 11 digits before the point. */
export const Decimal = z.number().finite().refine((v) => Math.abs(v) < 1e11, 'The number is too large');
const OptDecimal = Decimal.optional().nullable().transform((v) => v ?? null);

const AnalyteSchema = z
  .object({
    id: z.string().uuid().optional(),
    name: z.string().trim().min(1).max(200),
    loincCode: Loinc,
    unit: OptText(30),
    refLow: OptDecimal,
    refHigh: OptDecimal,
    refText: OptText(200),
  })
  .refine((a) => a.refLow === null || a.refHigh === null || a.refLow <= a.refHigh, { message: 'The lower limit is above the upper limit', path: ['refLow'] });

const CreateTestSchema = z.object({
  code: z.string().trim().min(1).max(40),
  name: z.string().trim().min(1).max(200),
  category: z.enum(DIAGNOSTIC_CATEGORIES),
  loincCode: Loinc,
  analytes: z.array(AnalyteSchema).max(60).default([]),
});
const UpdateTestSchema = z.object({
  name: z.string().trim().min(1).max(200).optional(),
  category: z.enum(DIAGNOSTIC_CATEGORIES).optional(),
  loincCode: z.string().trim().regex(/^[0-9]{1,7}-[0-9]$/, 'A LOINC code looks like 2345-7').nullable().optional(),
  active: z.boolean().optional(),
  /** The whole list: lines with an id are updated, lines without are added, lines left out are switched off. */
  analytes: z.array(AnalyteSchema).max(60).optional(),
});
const TestQuery = z.object({
  q: z.string().trim().max(100).refine((v) => !v.includes('\u0000'), 'not text').optional().transform((v) => v || undefined),
  category: z.enum(DIAGNOSTIC_CATEGORIES).optional(),
  all: z.enum(['true', 'false']).default('false'),
});
const CreateLabSchema = z.object({ name: z.string().trim().min(1).max(200), contact: OptText(500) });
const UpdateLabSchema = z.object({ name: z.string().trim().min(1).max(200).optional(), contact: OptText(500).optional(), active: z.boolean().optional() });
const LabQuery = z.object({ all: z.enum(['true', 'false']).default('false') });

const TEST_CODE_TAKEN = { diagnostic_test_code_uq: { code: 'TEST_CODE_TAKEN', message: 'Another test of this clinic has this code' } };
const LAB_NAME_TAKEN = { partner_lab_name_uq: { code: 'LAB_NAME_TAKEN', message: 'A partner lab with this name exists already' } };

const num = (v: string | null) => (v === null ? null : Number(v));
export const analyteView = (a: DiagnosticAnalyteRow) => ({ id: a.id, name: a.name, loincCode: a.loincCode, unit: a.unit, refLow: num(a.refLow), refHigh: num(a.refHigh), refText: a.refText, sort: a.sort, active: a.active });
const testView = (t: DiagnosticTestRow, analytes: DiagnosticAnalyteRow[]) => ({
  id: t.id,
  code: t.code,
  name: t.name,
  category: t.category,
  loincCode: t.loincCode,
  active: t.active,
  analytes: analytes.filter((a) => a.testId === t.id).sort((x, y) => x.sort - y.sort).map(analyteView),
});
const labView = (l: PartnerLabRow) => ({ id: l.id, name: l.name, contact: l.contact, active: l.active });

/**
 * The clinic's catalog of laboratory and radiology tests (FR-ORD-002) with what each measures — unit and reference range
 * (FR-ORD-005) — and the outside laboratories an order can go to (FR-ORD-003). Entries are switched off, never deleted: an
 * order keeps what it was ordered as. LOINC codes are typed by the clinic or searched in the LOINC Universal Lab Orders list bundled with UCMS (loinc.ts); the whole LOINC table is not bundled. Reading the
 * catalog is not a read of a clinical record, so it is not logged (as for the medication catalog).
 */
@Injectable()
export class DiagnosticCatalogService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  /** Switched-off entries are shown only to those who manage the catalog. */
  private showAll(wanted: boolean) {
    return wanted && this.ctx.requirePrincipal().permissions.has('config.manage');
  }

  async listTests(q: z.infer<typeof TestQuery>) {
    const all = this.showAll(q.all === 'true');
    return this.db.withTenant(async (tx) => {
      const where = [
        ...(all ? [] : [eq(diagnosticTest.active, true)]),
        ...(q.category ? [eq(diagnosticTest.category, q.category)] : []),
        ...(q.q ? [or(ilike(diagnosticTest.name, `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`), ilike(diagnosticTest.code, `%${q.q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`))] : []),
      ];
      const rows = await tx.select().from(diagnosticTest).where(and(...where)).orderBy(asc(diagnosticTest.category), asc(diagnosticTest.name)).limit(500);
      const analytes = rows.length ? await tx.select().from(diagnosticTestAnalyte).where(and(inArray(diagnosticTestAnalyte.testId, rows.map((r) => r.id)), ...(all ? [] : [eq(diagnosticTestAnalyte.active, true)]))) : [];
      return rows.map((r) => testView(r, analytes));
    });
  }

  async getTest(id: string) {
    const all = this.showAll(true);
    return this.db.withTenant(async (tx) => {
      const [t] = await tx.select().from(diagnosticTest).where(eq(diagnosticTest.id, id)).limit(1);
      if (!t) throw notFound('Test');
      const analytes = await tx.select().from(diagnosticTestAnalyte).where(and(eq(diagnosticTestAnalyte.testId, id), ...(all ? [] : [eq(diagnosticTestAnalyte.active, true)])));
      return testView(t, analytes);
    });
  }

  async createTest(dto: z.infer<typeof CreateTestSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [t] = await tx.insert(diagnosticTest).values({ organizationId: tenantId, code: dto.code, name: dto.name, category: dto.category, loincCode: dto.loincCode, createdBy: p.userId, updatedBy: p.userId }).returning();
        const analytes = dto.analytes.length
          ? await tx.insert(diagnosticTestAnalyte).values(dto.analytes.map((a, sort) => ({ organizationId: tenantId, testId: t!.id, name: a.name, loincCode: a.loincCode, unit: a.unit, refLow: a.refLow === null ? null : String(a.refLow), refHigh: a.refHigh === null ? null : String(a.refHigh), refText: a.refText, sort }))).returning()
          : [];
        const v = testView(t!, analytes);
        await this.audit.record(tx, { action: 'diagnostic_test.created', category: 'change', resourceType: 'diagnostic_test', resourceId: t!.id, newValue: v });
        return v;
      });
    } catch (e) {
      rethrowDbGuard(e, TEST_CODE_TAKEN);
    }
  }

  async updateTest(id: string, dto: z.infer<typeof UpdateTestSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [before] = await tx.select().from(diagnosticTest).where(eq(diagnosticTest.id, id)).for('update').limit(1);
        if (!before) throw notFound('Test');
        const oldAnalytes = await tx.select().from(diagnosticTestAnalyte).where(eq(diagnosticTestAnalyte.testId, id));
        const oldView = testView(before, oldAnalytes);
        const set = {
          ...(dto.name !== undefined ? { name: dto.name } : {}),
          ...(dto.category !== undefined ? { category: dto.category } : {}),
          ...(dto.loincCode !== undefined ? { loincCode: dto.loincCode } : {}),
          ...(dto.active !== undefined ? { active: dto.active } : {}),
        };
        const [t] = await tx.update(diagnosticTest).set({ ...set, updatedBy: p.userId }).where(eq(diagnosticTest.id, id)).returning();
        if (dto.analytes) {
          const keep = new Set<string>();
          for (const [sort, a] of dto.analytes.entries()) {
            const values = { name: a.name, loincCode: a.loincCode, unit: a.unit, refLow: a.refLow === null ? null : String(a.refLow), refHigh: a.refHigh === null ? null : String(a.refHigh), refText: a.refText, sort, active: true };
            if (a.id) {
              if (!oldAnalytes.some((o) => o.id === a.id)) throw new BadRequestException({ code: 'ANALYTE_INVALID', message: 'A measure does not belong to this test' });
              await tx.update(diagnosticTestAnalyte).set(values).where(eq(diagnosticTestAnalyte.id, a.id));
              keep.add(a.id);
            } else {
              const [row] = await tx.insert(diagnosticTestAnalyte).values({ organizationId: tenantId, testId: id, ...values }).returning();
              keep.add(row!.id);
            }
          }
          const drop = oldAnalytes.filter((o) => o.active && !keep.has(o.id)).map((o) => o.id);
          if (drop.length) await tx.update(diagnosticTestAnalyte).set({ active: false }).where(inArray(diagnosticTestAnalyte.id, drop));
        }
        const analytes = await tx.select().from(diagnosticTestAnalyte).where(eq(diagnosticTestAnalyte.testId, id));
        const v = testView(t!, analytes);
        await this.audit.record(tx, { action: 'diagnostic_test.updated', category: 'change', resourceType: 'diagnostic_test', resourceId: id, oldValue: oldView, newValue: v });
        return v;
      });
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      rethrowDbGuard(e, TEST_CODE_TAKEN);
    }
  }

  async listLabs(q: z.infer<typeof LabQuery>) {
    const all = this.showAll(q.all === 'true');
    return this.db.withTenant(async (tx) => (await tx.select().from(partnerLab).where(all ? undefined : eq(partnerLab.active, true)).orderBy(asc(partnerLab.name)).limit(500)).map(labView));
  }

  async createLab(dto: z.infer<typeof CreateLabSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [l] = await tx.insert(partnerLab).values({ organizationId: tenantId, name: dto.name, contact: dto.contact, createdBy: p.userId, updatedBy: p.userId }).returning();
        await this.audit.record(tx, { action: 'partner_lab.created', category: 'change', resourceType: 'partner_lab', resourceId: l!.id, newValue: labView(l!) });
        return labView(l!);
      });
    } catch (e) {
      rethrowDbGuard(e, LAB_NAME_TAKEN);
    }
  }

  async updateLab(id: string, dto: z.infer<typeof UpdateLabSchema>) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const [before] = await tx.select().from(partnerLab).where(eq(partnerLab.id, id)).for('update').limit(1);
        if (!before) throw notFound('Lab');
        const [l] = await tx
          .update(partnerLab)
          .set({ ...(dto.name !== undefined ? { name: dto.name } : {}), ...(dto.contact !== undefined ? { contact: dto.contact } : {}), ...(dto.active !== undefined ? { active: dto.active } : {}), updatedBy: p.userId })
          .where(eq(partnerLab.id, id))
          .returning();
        await this.audit.record(tx, { action: 'partner_lab.updated', category: 'change', resourceType: 'partner_lab', resourceId: id, oldValue: labView(before), newValue: labView(l!) });
        return labView(l!);
      });
    } catch (e) {
      rethrowDbGuard(e, LAB_NAME_TAKEN);
    }
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1')
export class DiagnosticCatalogController {
  constructor(@Inject(DiagnosticCatalogService) private readonly svc: DiagnosticCatalogService) {}

  @Get('diagnostic-tests')
  @RequirePermission('clinical.read', 'config.manage')
  tests(@Query(new ZodValidationPipe(TestQuery)) q: z.infer<typeof TestQuery>) {
    return this.svc.listTests(q);
  }

  @Get('diagnostic-tests/:id')
  @RequirePermission('clinical.read', 'config.manage')
  test(@Param('id', Id) id: string) {
    return this.svc.getTest(id);
  }

  @Post('diagnostic-tests')
  @HttpCode(201)
  @RequirePermission('config.manage')
  createTest(@Body(new ZodValidationPipe(CreateTestSchema)) dto: z.infer<typeof CreateTestSchema>) {
    return this.svc.createTest(dto);
  }

  @Patch('diagnostic-tests/:id')
  @RequirePermission('config.manage')
  updateTest(@Param('id', Id) id: string, @Body(new ZodValidationPipe(UpdateTestSchema)) dto: z.infer<typeof UpdateTestSchema>) {
    return this.svc.updateTest(id, dto);
  }

  @Get('partner-labs')
  @RequirePermission('clinical.read', 'config.manage')
  labs(@Query(new ZodValidationPipe(LabQuery)) q: z.infer<typeof LabQuery>) {
    return this.svc.listLabs(q);
  }

  @Post('partner-labs')
  @HttpCode(201)
  @RequirePermission('config.manage')
  createLab(@Body(new ZodValidationPipe(CreateLabSchema)) dto: z.infer<typeof CreateLabSchema>) {
    return this.svc.createLab(dto);
  }

  @Patch('partner-labs/:id')
  @RequirePermission('config.manage')
  updateLab(@Param('id', Id) id: string, @Body(new ZodValidationPipe(UpdateLabSchema)) dto: z.infer<typeof UpdateLabSchema>) {
    return this.svc.updateLab(id, dto);
  }
}

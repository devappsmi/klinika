import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { logRead, notFound, rethrowDbGuard, todayIn } from '../clinical/clinical-common.js';
import { CalendarDay } from '../common/calendar.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { COVERAGE_CATEGORIES, PAYER_KINDS, patient, patientPayer, payer, payerContract, tariff } from '../db/schema.js';
import { TenantDb } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { BillingContextService } from './billing-context.js';
import { coverages } from './coverage.js';

const OptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
/** A price list key (tariff.payer_type): 'self_pay', or a list of the clinic's own naming. */
export const PriceListKey = z.string().trim().regex(/^[a-z][a-z0-9_]{1,30}$/, 'lowercase letters, digits and _ (2–31)');
const Email = z.string().trim().max(200).email().optional().nullable().or(z.literal('')).transform((v) => (v ? v : null));

const PayerFields = {
  name: z.string().trim().min(1).max(200),
  kind: z.enum(PAYER_KINDS),
  priceList: PriceListKey,
  contactName: OptText(200),
  phone: OptText(40),
  email: Email,
  address: OptText(500),
  note: OptText(1000),
};
const PayerSchema = z.object({ code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/), ...PayerFields, priceList: PriceListKey.default('self_pay') });
const PayerUpdateSchema = z.object({ ...PayerFields, active: z.boolean() }).partial();
const Covered = z.array(z.enum(COVERAGE_CATEGORIES)).min(1).max(COVERAGE_CATEGORIES.length).transform((a) => COVERAGE_CATEGORIES.filter((c) => a.includes(c)));
const ContractSchema = z
  .object({ contractNumber: OptText(60), validFrom: CalendarDay, validTo: CalendarDay.optional().nullable().transform((v) => v ?? null), covered: Covered, note: OptText(1000) })
  .refine((c) => !c.validTo || c.validTo >= c.validFrom, { message: 'the end is on or after the start', path: ['validTo'] });
const EndContractSchema = z.object({ validTo: CalendarDay.nullable() });
const EnrolSchema = z
  .object({ payerId: z.string().uuid(), memberId: z.string().trim().min(1).max(60), plan: OptText(100), validFrom: CalendarDay, validTo: CalendarDay.optional().nullable().transform((v) => v ?? null), note: OptText(500) })
  .refine((e) => !e.validTo || e.validTo >= e.validFrom, { message: 'the end is on or after the start', path: ['validTo'] });
const EnrolUpdateSchema = z.object({ memberId: z.string().trim().min(1).max(60), plan: OptText(100), validFrom: CalendarDay, validTo: CalendarDay.nullable(), active: z.boolean(), note: OptText(500) }).partial();

const PAYER_UNIQUE = { payer_code_uq: { code: 'PAYER_CODE_TAKEN', message: 'Another payer already uses this code' } };
const CONTRACT_OVERLAP = { code: 'CONTRACT_OVERLAP', message: 'This contract overlaps another contract of the payer' };
const MEMBER_UNIQUE = { patient_payer_member_uq: { code: 'MEMBER_ID_TAKEN', message: 'Another patient is enrolled with this payer under this member id' } };

const dayBefore = (d: string) => new Date(Date.parse(`${d}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);

/**
 * Payers and guarantors (FR-BIL-013, FR-PAT-013): insurers, TPAs, corporate clients and other
 * payers; their contracts (from when to when, which kinds of charges they cover); patients'
 * enrolments with a member id and validity. Nothing here is deleted: a payer or an enrolment is
 * made inactive, a contract is ended (migration 0011).
 */
@Injectable()
export class PayersService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
  ) {}

  async list(includeInactive: boolean) {
    const { timezone } = await this.billing.load();
    const today = todayIn(timezone);
    return this.db.withTenant(async (tx) => {
      const rows = await tx
        .select({
          p: payer,
          contract: sql<{ id: string; contractNumber: string | null; validFrom: string; validTo: string | null; covered: string[] } | null>`(
            select json_build_object('id', c.id, 'contractNumber', c.contract_number, 'validFrom', c.valid_from, 'validTo', c.valid_to, 'covered', c.covered)
              from payer_contract c where c.payer_id = "payer"."id" and c.valid_from <= ${today}::date and (c.valid_to is null or ${today}::date <= c.valid_to))`,
          enrolled: sql<number>`(select count(*) from patient_payer pp where pp.payer_id = "payer"."id" and pp.active)`.mapWith(Number),
        })
        .from(payer)
        .where(includeInactive ? undefined : eq(payer.active, true))
        .orderBy(asc(payer.name));
      return { today, payers: rows.map((r) => ({ ...r.p, currentContract: r.contract, enrolled: r.enrolled })) };
    });
  }

  /** The price lists in use: self-pay, every payer's list, and lists that already have prices. */
  async priceLists() {
    return this.db.withTenant(async (tx) => {
      const payers = await tx.select({ id: payer.id, name: payer.name, priceList: payer.priceList, active: payer.active }).from(payer).orderBy(asc(payer.name));
      const priced = await tx.selectDistinct({ key: tariff.payerType }).from(tariff);
      const keys = [...new Set(['self_pay', ...payers.map((p) => p.priceList), ...priced.map((p) => p.key)])];
      return keys.map((key) => ({ key, payers: payers.filter((p) => p.priceList === key).map((p) => ({ id: p.id, name: p.name, active: p.active })) }));
    });
  }

  async get(id: string) {
    const { timezone } = await this.billing.load();
    return this.db.withTenant(async (tx) => {
      const [p] = await tx.select().from(payer).where(eq(payer.id, id)).limit(1);
      if (!p) throw notFound('Payer');
      const contracts = await tx.select().from(payerContract).where(eq(payerContract.payerId, id)).orderBy(desc(payerContract.validFrom));
      const [{ enrolled }] = (await tx.select({ enrolled: sql<number>`count(*)`.mapWith(Number) }).from(patientPayer).where(and(eq(patientPayer.payerId, id), eq(patientPayer.active, true)))) as [{ enrolled: number }];
      return { ...p, contracts, enrolled, today: todayIn(timezone) };
    });
  }

  async create(dto: z.infer<typeof PayerSchema>) {
    const pr = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [row] = await tx.insert(payer).values({ ...dto, organizationId: tenantId, active: true, createdBy: pr.userId, updatedBy: pr.userId }).returning();
        await this.audit.record(tx, { action: 'billing.payer_created', category: 'change', resourceType: 'payer', resourceId: row!.id, newValue: row });
        return row!;
      });
    } catch (e) {
      rethrowDbGuard(e, PAYER_UNIQUE);
    }
  }

  async update(id: string, dto: z.infer<typeof PayerUpdateSchema>) {
    const pr = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const [before] = await tx.select().from(payer).where(eq(payer.id, id)).for('update').limit(1);
        if (!before) throw notFound('Payer');
        const [after] = await tx.update(payer).set({ ...dto, updatedBy: pr.userId }).where(eq(payer.id, id)).returning();
        await this.audit.record(tx, { action: 'billing.payer_updated', category: 'change', resourceType: 'payer', resourceId: id, oldValue: before, newValue: after });
        return after!;
      });
    } catch (e) {
      rethrowDbGuard(e, PAYER_UNIQUE);
    }
  }

  /**
   * A new contract. When it has no end, the open-ended contract begun before it ends the day
   * before it starts (the way a new price closes the previous one). A contract with an end does
   * not end the open one — that would leave the time after it uncovered; end it explicitly. Any
   * overlap is refused.
   */
  async addContract(payerId: string, dto: z.infer<typeof ContractSchema>) {
    const pr = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [p] = await tx.select({ id: payer.id }).from(payer).where(eq(payer.id, payerId)).for('update').limit(1);
        if (!p) throw notFound('Payer');
        const [open] = dto.validTo ? [] : await tx.select().from(payerContract).where(and(eq(payerContract.payerId, payerId), sql`${payerContract.validTo} is null`, sql`${payerContract.validFrom} < ${dto.validFrom}::date`)).for('update').limit(1);
        if (open) await tx.update(payerContract).set({ validTo: dayBefore(dto.validFrom) }).where(eq(payerContract.id, open.id));
        const [row] = await tx.insert(payerContract).values({ ...dto, organizationId: tenantId, payerId, createdBy: pr.userId }).returning();
        await this.audit.record(tx, { action: 'billing.payer_contract_added', category: 'change', resourceType: 'payer', resourceId: payerId, newValue: row, metadata: open ? { endedContractId: open.id, endedOn: dayBefore(dto.validFrom) } : undefined });
        return { ...row!, endedContractId: open?.id ?? null };
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e, { payer_contract_no_overlap: CONTRACT_OVERLAP });
    }
  }

  /** End a contract on a date (or take the end away again); nothing else of it changes. */
  async endContract(contractId: string, validTo: string | null) {
    try {
      return await this.db.withTenant(async (tx) => {
        const [c] = await tx.select().from(payerContract).where(eq(payerContract.id, contractId)).for('update').limit(1);
        if (!c) throw notFound('Contract');
        if (validTo && validTo < c.validFrom) throw new BadRequestException({ code: 'INPUT_INVALID', message: 'A contract ends on or after its start' });
        const [after] = await tx.update(payerContract).set({ validTo }).where(eq(payerContract.id, contractId)).returning();
        await this.audit.record(tx, { action: 'billing.payer_contract_ended', category: 'change', resourceType: 'payer', resourceId: c.payerId, oldValue: { contractId, validTo: c.validTo }, newValue: { contractId, validTo } });
        return after!;
      });
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      rethrowDbGuard(e, { payer_contract_no_overlap: CONTRACT_OVERLAP });
    }
  }

  // ---- enrolments (FR-PAT-013) -------------------------------------------------------------------

  /** A patient's guarantors, each judged today (or on a date). */
  async enrolments(patientId: string, on?: string) {
    const { timezone } = await this.billing.load();
    const day = on ?? todayIn(timezone);
    return this.db.withTenant(async (tx) => {
      const [pt] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!pt) throw notFound('Patient');
      const all = await coverages(tx, { patientId }, day);
      const rows = await tx.select({ id: patientPayer.id, note: patientPayer.note, active: patientPayer.active, createdAt: patientPayer.createdAt }).from(patientPayer).where(eq(patientPayer.patientId, patientId));
      const extra = new Map(rows.map((r) => [r.id, r]));
      await logRead(this.audit, tx, 'patient.payers_viewed', 'patient', patientId, { patientId, results: all.length });
      return { on: day, enrolments: all.map((c) => ({ ...c, active: extra.get(c.patientPayerId)?.active ?? false, note: extra.get(c.patientPayerId)?.note ?? null })) };
    });
  }

  async enrol(patientId: string, dto: z.infer<typeof EnrolSchema>) {
    const pr = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [pt] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
        if (!pt) throw notFound('Patient');
        const [py] = await tx.select({ id: payer.id, active: payer.active }).from(payer).where(eq(payer.id, dto.payerId)).limit(1);
        if (!py) throw notFound('Payer');
        if (!py.active) throw new ConflictException({ code: 'PAYER_INACTIVE', message: 'This payer is no longer active' });
        const [row] = await tx.insert(patientPayer).values({ ...dto, organizationId: tenantId, patientId, active: true, createdBy: pr.userId, updatedBy: pr.userId }).returning();
        await this.audit.record(tx, { action: 'patient.payer_enrolled', category: 'change', resourceType: 'patient', resourceId: patientId, newValue: { enrolmentId: row!.id, payerId: dto.payerId, memberId: dto.memberId, validFrom: dto.validFrom, validTo: dto.validTo }, metadata: { patientId } });
        return row!;
      });
    } catch (e) {
      if (e instanceof ConflictException) throw e;
      rethrowDbGuard(e, MEMBER_UNIQUE);
    }
  }

  async updateEnrolment(id: string, dto: z.infer<typeof EnrolUpdateSchema>) {
    const pr = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const [before] = await tx.select().from(patientPayer).where(eq(patientPayer.id, id)).for('update').limit(1);
        if (!before) throw notFound('Enrolment');
        const next = { ...before, ...dto };
        if (next.validTo && next.validTo < next.validFrom) throw new BadRequestException({ code: 'INPUT_INVALID', message: 'The end is on or after the start' });
        const [after] = await tx.update(patientPayer).set({ ...dto, updatedBy: pr.userId }).where(eq(patientPayer.id, id)).returning();
        await this.audit.record(tx, { action: 'patient.payer_enrolment_updated', category: 'change', resourceType: 'patient', resourceId: before.patientId, oldValue: before, newValue: after, metadata: { patientId: before.patientId, enrolmentId: id } });
        return after!;
      });
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      rethrowDbGuard(e, MEMBER_UNIQUE);
    }
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1')
export class PayersController {
  constructor(@Inject(PayersService) private readonly svc: PayersService) {}

  @Get('billing/payers')
  @RequirePermission('config.manage', 'billing.invoice.read', 'patients.read', 'patients.write')
  list(@Query(new ZodValidationPipe(z.object({ all: z.enum(['true', 'false']).default('false') }))) q: { all: 'true' | 'false' }) {
    return this.svc.list(q.all === 'true');
  }

  @Get('billing/price-lists')
  @RequirePermission('config.manage', 'billing.invoice.read')
  priceLists() {
    return this.svc.priceLists();
  }

  @Get('billing/payers/:id')
  @RequirePermission('config.manage', 'billing.invoice.read', 'patients.read', 'patients.write')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }

  @Post('billing/payers')
  @HttpCode(201)
  @RequirePermission('config.manage')
  create(@Body(new ZodValidationPipe(PayerSchema)) dto: z.infer<typeof PayerSchema>) {
    return this.svc.create(dto);
  }

  @Patch('billing/payers/:id')
  @RequirePermission('config.manage')
  update(@Param('id', Id) id: string, @Body(new ZodValidationPipe(PayerUpdateSchema)) dto: z.infer<typeof PayerUpdateSchema>) {
    return this.svc.update(id, dto);
  }

  @Post('billing/payers/:id/contracts')
  @HttpCode(201)
  @RequirePermission('config.manage')
  addContract(@Param('id', Id) id: string, @Body(new ZodValidationPipe(ContractSchema)) dto: z.infer<typeof ContractSchema>) {
    return this.svc.addContract(id, dto);
  }

  @Patch('billing/payer-contracts/:id')
  @RequirePermission('config.manage')
  endContract(@Param('id', Id) id: string, @Body(new ZodValidationPipe(EndContractSchema)) dto: { validTo: string | null }) {
    return this.svc.endContract(id, dto.validTo);
  }

  @Get('patients/:id/payers')
  @RequirePermission('patients.read', 'billing.invoice.read')
  enrolments(@Param('id', Id) id: string, @Query(new ZodValidationPipe(z.object({ on: CalendarDay.optional() }))) q: { on?: string }) {
    return this.svc.enrolments(id, q.on);
  }

  @Post('patients/:id/payers')
  @HttpCode(201)
  @RequirePermission('patients.write', 'billing.invoice.create')
  enrol(@Param('id', Id) id: string, @Body(new ZodValidationPipe(EnrolSchema)) dto: z.infer<typeof EnrolSchema>) {
    return this.svc.enrol(id, dto);
  }

  @Patch('patient-payers/:id')
  @RequirePermission('patients.write', 'billing.invoice.create')
  updateEnrolment(@Param('id', Id) id: string, @Body(new ZodValidationPipe(EnrolUpdateSchema)) dto: z.infer<typeof EnrolUpdateSchema>) {
    return this.svc.updateEnrolment(id, dto);
  }
}

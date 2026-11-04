import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Param, Patch, Post, Query } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../audit/audit.service.js';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { notFound, rethrowDbGuard } from '../clinical/clinical-common.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { billingService, medication, SERVICE_CATEGORIES, tariff, type TariffRow } from '../db/schema.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { BillingContextService } from './billing-context.js';

const OptText = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const TaxKey = z.string().regex(/^[a-z][a-z0-9_]{1,30}$/).optional().nullable().transform((v) => v ?? null);

export const ServiceSchema = z
  .object({
    code: z.string().trim().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,39}$/),
    name: z.string().trim().min(1).max(200),
    category: z.enum(SERVICE_CATEGORIES).default('other'),
    unit: OptText(30),
    taxKey: TaxKey,
    procedureSystem: OptText(60),
    procedureCode: OptText(40),
    addToEveryEncounter: z.boolean().default(false),
  })
  .refine((s) => !s.procedureSystem === !s.procedureCode, { message: 'procedure code set and code go together', path: ['procedureCode'] });
const ServiceUpdateSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    category: z.enum(SERVICE_CATEGORIES),
    unit: OptText(30),
    taxKey: TaxKey,
    procedureSystem: OptText(60),
    procedureCode: OptText(40),
    addToEveryEncounter: z.boolean(),
    active: z.boolean(),
  })
  .partial();
/** A price list key: 'self_pay', or a payer's list (FR-BIL-002). */
const PriceList = z.string().trim().regex(/^[a-z][a-z0-9_]{1,30}$/);
const SetPriceSchema = z.object({
  itemKind: z.enum(['service', 'medication']),
  itemId: z.string().uuid(),
  priceList: PriceList.default('self_pay'),
  /** Minor units of the clinic currency. */
  priceMinor: z.number().int().min(0).max(1_000_000_000_000),
  effectiveFrom: z.coerce.date().optional(),
  note: OptText(500),
});
const MedTaxSchema = z.object({ taxKey: TaxKey });

const SERVICE_UNIQUE = {
  billing_service_code_uq: { code: 'SERVICE_CODE_TAKEN', message: 'Another service already uses this code' },
  billing_service_procedure_uq: { code: 'PROCEDURE_ALREADY_PRICED', message: 'Another active service already charges this procedure code' },
};

/** Current tariff of an item at an instant on a price list (self-pay by default) — BR-009. */
export async function tariffAt(tx: Tx, itemKind: 'service' | 'medication', itemId: string, asOf: Date, payerType = 'self_pay'): Promise<TariffRow | undefined> {
  const [t] = await tx
    .select()
    .from(tariff)
    .where(and(
      eq(tariff.itemKind, itemKind),
      itemKind === 'service' ? eq(tariff.serviceId, itemId) : eq(tariff.medicationId, itemId),
      eq(tariff.payerType, payerType),
      lte(tariff.effectiveFrom, asOf),
      or(isNull(tariff.effectiveTo), gt(tariff.effectiveTo, asOf)),
    ))
    .limit(1);
  return t;
}

/**
 * A new price of an item on a list from `from`, inside the caller's transaction: the interval in
 * force then is closed there; a price already scheduled later stays and bounds the new one.
 * Shared by the price list screen and the master data import (FR-ADM-016).
 */
export async function insertPrice(
  tx: Tx,
  audit: AuditService,
  a: { organizationId: string; userId: string; itemKind: 'service' | 'medication'; itemId: string; priceList: string; priceMinor: number; currency: string; currencyDecimals: number; from: Date; note: string | null; metadata?: Record<string, unknown> },
): Promise<TariffRow> {
  const itemCond = a.itemKind === 'service' ? eq(tariff.serviceId, a.itemId) : eq(tariff.medicationId, a.itemId);
  const base = and(eq(tariff.itemKind, a.itemKind), itemCond, eq(tariff.payerType, a.priceList));
  // Serialize price changes per item and list.
  await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`tariff:${a.itemId}:${a.priceList}`}))`);
  const [current] = await tx.select().from(tariff).where(and(base, lte(tariff.effectiveFrom, a.from), or(isNull(tariff.effectiveTo), gt(tariff.effectiveTo, a.from)))).for('update').limit(1);
  if (current && current.effectiveFrom.getTime() === a.from.getTime()) throw new ConflictException({ code: 'TARIFF_SAME_START', message: 'A price already starts at this moment' });
  const [later] = await tx.select({ from: tariff.effectiveFrom }).from(tariff).where(and(base, gt(tariff.effectiveFrom, a.from))).orderBy(asc(tariff.effectiveFrom)).limit(1);
  if (current) await tx.update(tariff).set({ effectiveTo: a.from }).where(eq(tariff.id, current.id));
  const [row] = await tx
    .insert(tariff)
    .values({ organizationId: a.organizationId, itemKind: a.itemKind, serviceId: a.itemKind === 'service' ? a.itemId : null, medicationId: a.itemKind === 'medication' ? a.itemId : null, payerType: a.priceList, priceMinor: a.priceMinor, currency: a.currency, currencyDecimals: a.currencyDecimals, effectiveFrom: a.from, effectiveTo: later?.from ?? null, note: a.note, createdBy: a.userId })
    .returning();
  await audit.record(tx, { action: 'billing.price_set', category: 'change', resourceType: 'tariff', resourceId: row!.id, oldValue: current ? { priceMinor: current.priceMinor, effectiveFrom: current.effectiveFrom } : null, newValue: { itemKind: a.itemKind, itemId: a.itemId, priceList: a.priceList, priceMinor: a.priceMinor, currency: a.currency, currencyDecimals: a.currencyDecimals, effectiveFrom: a.from, effectiveTo: row!.effectiveTo }, metadata: a.metadata });
  return row!;
}

/**
 * Service catalog and price list (FR-BIL-001/002, FR-ADM-007). A price is never edited: a new
 * price starts at a date and closes the previous one, so any invoice can say which price
 * applied and why (BR-009, BR-015).
 */
@Injectable()
export class BillingCatalogService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
  ) {}

  /** Services with their price now (or as of a date). Subqueries name the outer table explicitly: drizzle leaves single-table columns unqualified, and `tariff` has its own `id`. */
  async listServices(includeInactive: boolean, asOf = new Date(), priceList = 'self_pay') {
    return this.db.withTenant(async (tx) => {
      const rows = await tx
        .select({
          s: billingService,
          priceMinor: sql<number | null>`(select t.price_minor from tariff t where t.service_id = "billing_service"."id" and t.payer_type = ${priceList} and t.effective_from <= ${asOf} and (t.effective_to is null or t.effective_to > ${asOf}) limit 1)`.mapWith(Number),
          currency: sql<string | null>`(select t.currency from tariff t where t.service_id = "billing_service"."id" and t.payer_type = ${priceList} and t.effective_from <= ${asOf} and (t.effective_to is null or t.effective_to > ${asOf}) limit 1)`,
          nextPrice: sql<{ priceMinor: number; effectiveFrom: string } | null>`(select json_build_object('priceMinor', t.price_minor, 'effectiveFrom', t.effective_from) from tariff t where t.service_id = "billing_service"."id" and t.payer_type = ${priceList} and t.effective_from > ${asOf} order by t.effective_from limit 1)`,
          // On a payer's list, an item without its own price is charged at the self-pay price.
          selfPayMinor: sql<number | null>`(select t.price_minor from tariff t where t.service_id = "billing_service"."id" and t.payer_type = 'self_pay' and t.effective_from <= ${asOf} and (t.effective_to is null or t.effective_to > ${asOf}) limit 1)`.mapWith(Number),
        })
        .from(billingService)
        .where(includeInactive ? undefined : eq(billingService.active, true))
        .orderBy(asc(billingService.category), asc(billingService.name));
      return rows.map((r) => ({ ...r.s, priceList, priceMinor: r.priceMinor ?? null, priceCurrency: r.currency, nextPrice: r.nextPrice, selfPayMinor: r.selfPayMinor ?? null }));
    });
  }

  /** Medications with their price (for the price list screen). */
  async listMedicationPrices(asOf = new Date(), priceList = 'self_pay') {
    return this.db.withTenant(async (tx) => {
      const rows = await tx
        .select({
          id: medication.id, name: medication.name, strength: medication.strength, form: medication.form, dispenseUnit: medication.dispenseUnit, taxKey: medication.taxKey, active: medication.active,
          priceMinor: sql<number | null>`(select t.price_minor from tariff t where t.medication_id = "medication"."id" and t.payer_type = ${priceList} and t.effective_from <= ${asOf} and (t.effective_to is null or t.effective_to > ${asOf}) limit 1)`.mapWith(Number),
          nextPrice: sql<{ priceMinor: number; effectiveFrom: string } | null>`(select json_build_object('priceMinor', t.price_minor, 'effectiveFrom', t.effective_from) from tariff t where t.medication_id = "medication"."id" and t.payer_type = ${priceList} and t.effective_from > ${asOf} order by t.effective_from limit 1)`,
          selfPayMinor: sql<number | null>`(select t.price_minor from tariff t where t.medication_id = "medication"."id" and t.payer_type = 'self_pay' and t.effective_from <= ${asOf} and (t.effective_to is null or t.effective_to > ${asOf}) limit 1)`.mapWith(Number),
        })
        .from(medication)
        .where(eq(medication.active, true))
        .orderBy(asc(medication.name));
      return rows.map((r) => ({ ...r, priceList, priceMinor: r.priceMinor ?? null, selfPayMinor: r.selfPayMinor ?? null }));
    });
  }

  async createService(dto: z.infer<typeof ServiceSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    try {
      return await this.db.withTenant(async (tx) => {
        const [row] = await tx.insert(billingService).values({ ...dto, organizationId: tenantId, active: true, createdBy: p.userId, updatedBy: p.userId }).returning();
        await this.audit.record(tx, { action: 'billing.service_created', category: 'change', resourceType: 'billing_service', resourceId: row!.id, newValue: row });
        return row!;
      });
    } catch (e) {
      rethrowDbGuard(e, SERVICE_UNIQUE);
    }
  }

  async updateService(id: string, dto: z.infer<typeof ServiceUpdateSchema>) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const [before] = await tx.select().from(billingService).where(eq(billingService.id, id)).for('update').limit(1);
        if (!before) throw notFound('Service');
        const next = { ...before, ...dto };
        if (!next.procedureSystem !== !next.procedureCode) throw new BadRequestException({ code: 'SERVICE_INVALID', message: 'Procedure code set and code go together' });
        const [after] = await tx.update(billingService).set({ ...dto, updatedBy: p.userId }).where(eq(billingService.id, id)).returning();
        await this.audit.record(tx, { action: 'billing.service_updated', category: 'change', resourceType: 'billing_service', resourceId: id, oldValue: before, newValue: after });
        return after!;
      });
    } catch (e) {
      if (e instanceof BadRequestException) throw e;
      rethrowDbGuard(e, SERVICE_UNIQUE);
    }
  }

  async setMedicationTax(id: string, taxKey: string | null) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const [before] = await tx.select({ id: medication.id, taxKey: medication.taxKey }).from(medication).where(eq(medication.id, id)).for('update').limit(1);
      if (!before) throw notFound('Medication');
      await tx.update(medication).set({ taxKey, updatedBy: p.userId }).where(eq(medication.id, id));
      await this.audit.record(tx, { action: 'billing.medication_tax_set', category: 'change', resourceType: 'medication', resourceId: id, oldValue: { taxKey: before.taxKey }, newValue: { taxKey } });
      return { id, taxKey };
    });
  }

  /** Price history of one item, newest first. */
  async history(itemKind: 'service' | 'medication', itemId: string, priceList?: string) {
    return this.db.withTenant((tx) =>
      tx.select().from(tariff).where(and(eq(tariff.itemKind, itemKind), itemKind === 'service' ? eq(tariff.serviceId, itemId) : eq(tariff.medicationId, itemId), priceList ? eq(tariff.payerType, priceList) : undefined)).orderBy(desc(tariff.effectiveFrom)),
    );
  }

  /**
   * New price from a date (now by default). The interval in force at that date is closed there;
   * a price already scheduled later stays and bounds the new one. Never back-dated: invoices
   * already priced keep the price they were priced with.
   */
  async setPrice(dto: z.infer<typeof SetPriceSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    const { currency, currencyDecimals } = await this.billing.load();
    try {
      return await this.db.withTenant(async (tx) => {
        // "Now" is the database's clock — the one its guard checks against. A start a few seconds
        // in the past (a slow form) means now; further back is refused (never back-dated).
        const now = new Date((await tx.execute<{ now: string | Date }>(sql`select now() as now`)).rows[0]!.now);
        if (dto.effectiveFrom && dto.effectiveFrom.getTime() < now.getTime() - 60_000) throw new BadRequestException({ code: 'TARIFF_PAST', message: 'A price cannot start in the past; invoices already priced keep their price' });
        const from = dto.effectiveFrom && dto.effectiveFrom > now ? dto.effectiveFrom : now;
        const item = dto.itemKind === 'service'
          ? (await tx.select({ id: billingService.id }).from(billingService).where(eq(billingService.id, dto.itemId)).limit(1))[0]
          : (await tx.select({ id: medication.id }).from(medication).where(eq(medication.id, dto.itemId)).limit(1))[0];
        if (!item) throw notFound(dto.itemKind === 'service' ? 'Service' : 'Medication');
        const row = await insertPrice(tx, this.audit, { organizationId: tenantId, userId: p.userId, itemKind: dto.itemKind, itemId: dto.itemId, priceList: dto.priceList, priceMinor: dto.priceMinor, currency, currencyDecimals, from, note: dto.note });
        return row!;
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e, { tariff_no_overlap: { code: 'TARIFF_OVERLAP', message: 'This price overlaps another one' } });
    }
  }
}

const Id = new ZodValidationPipe(z.string().uuid());
const AllQuery = new ZodValidationPipe(z.object({ all: z.enum(['true', 'false']).default('false'), asOf: z.coerce.date().optional(), priceList: PriceList.default('self_pay') }));

@Controller('v1/billing')
export class BillingCatalogController {
  constructor(@Inject(BillingCatalogService) private readonly svc: BillingCatalogService) {}

  @Get('services')
  @RequirePermission('config.manage', 'billing.invoice.read', 'billing.invoice.create')
  services(@Query(AllQuery) q: { all: 'true' | 'false'; asOf?: Date; priceList: string }) {
    return this.svc.listServices(q.all === 'true', q.asOf, q.priceList);
  }

  @Post('services')
  @HttpCode(201)
  @RequirePermission('config.manage')
  create(@Body(new ZodValidationPipe(ServiceSchema)) dto: z.infer<typeof ServiceSchema>) {
    return this.svc.createService(dto);
  }

  @Patch('services/:id')
  @RequirePermission('config.manage')
  update(@Param('id', Id) id: string, @Body(new ZodValidationPipe(ServiceUpdateSchema)) dto: z.infer<typeof ServiceUpdateSchema>) {
    return this.svc.updateService(id, dto);
  }

  @Get('medication-prices')
  @RequirePermission('config.manage', 'pharmacy.catalog', 'billing.invoice.read')
  medicationPrices(@Query(AllQuery) q: { asOf?: Date; priceList: string }) {
    return this.svc.listMedicationPrices(q.asOf, q.priceList);
  }

  @Patch('medications/:id/tax')
  @RequirePermission('config.manage')
  medicationTax(@Param('id', Id) id: string, @Body(new ZodValidationPipe(MedTaxSchema)) dto: { taxKey: string | null }) {
    return this.svc.setMedicationTax(id, dto.taxKey);
  }

  @Get('tariffs')
  @RequirePermission('config.manage', 'billing.invoice.read')
  history(@Query(new ZodValidationPipe(z.object({ itemKind: z.enum(['service', 'medication']), itemId: z.string().uuid(), priceList: PriceList.optional() }))) q: { itemKind: 'service' | 'medication'; itemId: string; priceList?: string }) {
    return this.svc.history(q.itemKind, q.itemId, q.priceList);
  }

  @Post('tariffs')
  @HttpCode(201)
  @RequirePermission('config.manage')
  setPrice(@Body(new ZodValidationPipe(SetPriceSchema)) dto: z.infer<typeof SetPriceSchema>) {
    return this.svc.setPrice(dto);
  }
}

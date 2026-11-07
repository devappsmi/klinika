import { Controller, Get, Inject, Injectable, Query } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuthenticatedOnly } from '../authz/require-permission.decorator.js';
import { BillingContextService } from '../billing/billing-context.js';
import { hasAny, resolveSite, siteTimeZone, todayIn } from '../clinical/clinical-common.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { ConfigService } from '../configuration/config.service.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { events, paid } from './builders.js';
import { dayOf, daysOf, inPeriod, num, type Period } from './report-common.js';

/**
 * 15 days: the 14 the web draws, plus one more so that the 14 days before today are two whole
 * weeks (today is the 15th and still running). The web compares week against week, so every
 * weekday counts the same on both sides.
 */
export const TREND_DAYS = 15;
const DashboardQuery = z.object({ siteId: z.string().uuid().optional() });

/** One row of numbers out of SQL (counts and sums come back as text). */
async function one(tx: Tx, q: ReturnType<typeof sql>): Promise<Record<string, number>> {
  const r = (await tx.execute<Record<string, unknown>>(q)).rows[0] ?? {};
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, num(v)]));
}
/**
 * What each final invoice of the site still has owing — the patient's part less what the patient
 * paid, the claim less what the payer paid and what was written off — in grouped passes over
 * lines, payments and claims (not a function call per invoice: the dashboard refreshes often).
 */
const owedCte = (site: ReturnType<typeof sql>, currency: string) => sql`
  with inv as (select i.id from invoice i where i.site_id = ${site} and i.status = 'finalized' and i.currency = ${currency}),
       part as (select l.invoice_id, coalesce(sum(l.total_minor) filter (where l.payer = 'patient'), 0) as patient_part
                  from invoice_line l join inv on inv.id = l.invoice_id group by l.invoice_id),
       paid_by as (select x.invoice_id,
                          coalesce(sum(case when x.kind = 'payment' then x.amount_minor else -x.amount_minor end) filter (where x.party = 'patient'), 0) as patient_paid,
                          coalesce(sum(case when x.kind = 'payment' then x.amount_minor else -x.amount_minor end) filter (where x.party = 'payer'), 0) as payer_paid
                     from payment x join inv on inv.id = x.invoice_id group by x.invoice_id),
       claim as (select c.invoice_id, sum(c.amount_minor - c.written_off_minor) as claimed
                   from payer_claim c join inv on inv.id = c.invoice_id group by c.invoice_id),
       owed as (select inv.id, coalesce(part.patient_part, 0) - coalesce(paid_by.patient_paid, 0) as patient_owed,
                       coalesce(claim.claimed, 0) - coalesce(paid_by.payer_paid, 0) as payer_owed
                  from inv left join part on part.invoice_id = inv.id left join paid_by on paid_by.invoice_id = inv.id left join claim on claim.invoice_id = inv.id)`;
const shiftDay = (day: string, by: number) => new Date(Date.parse(`${day}T00:00:00Z`) + by * 86_400_000).toISOString().slice(0, 10);

/**
 * FR-ADM-008: the home screen — today at the site, in sections the caller's permissions open
 * (front desk, my clinical day, pharmacy, cashier, and the manager's figures). Counts and sums
 * only, never a patient: each count links to the worklist where the names are, under that
 * screen's own permission and read log.
 */
@Injectable()
export class DashboardService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(BillingContextService) private readonly billing: BillingContextService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  async get(requestedSite?: string) {
    const p = this.ctx.requirePrincipal();
    const can = (...perms: string[]) => hasAny(p, ...perms);
    const show = {
      front: can('appointments.read', 'queue.manage', 'patients.write'),
      clinical: can('clinical.finalize'),
      pharmacy: can('pharmacy.dispense', 'pharmacy.stock', 'reports.pharmacy'),
      cashier: can('billing.payment.record', 'billing.invoice.create'),
      finance: can('reports.aggregate', 'reports.full'),
    };
    const siteId = await this.db.withTenant((tx) => resolveSite(tx, p, requestedSite));
    // Configuration before the data transaction.
    const money = await this.billing.load(siteId);
    const nearDays = show.pharmacy ? await this.config.get<number>('pharmacy.near_expiry_days', { siteId }) : 0;
    return this.db.withTenant(async (tx) => {
      const timezone = await siteTimeZone(tx, siteId, money.timezone);
      const today = todayIn(timezone);
      const site = sql`${siteId}::uuid`;
      const day: Period = { from: today, to: today, timezone, siteIds: [siteId] };
      const out: Record<string, unknown> = { today, timezone, siteId, currency: money.currency, currencyDecimals: money.currencyDecimals };

      if (show.front) {
        out.front = await one(tx, sql`
          select (select count(*) from appointment a where a.site_id = ${site} and ${inPeriod(sql`a.starts_at`, day)} and a.status <> 'cancelled') as appointments,
                 (select count(*) from appointment a where a.site_id = ${site} and ${inPeriod(sql`a.starts_at`, day)} and a.status in ('booked', 'confirmed')) as "appointmentsExpected",
                 (select count(*) from appointment a where a.site_id = ${site} and ${inPeriod(sql`a.starts_at`, day)} and a.status = 'checked_in') as "appointmentsArrived",
                 (select count(*) from appointment a where a.site_id = ${site} and ${inPeriod(sql`a.starts_at`, day)} and a.status = 'no_show') as "noShows",
                 (select count(*) from queue_ticket q where q.site_id = ${site} and q.service_date = ${today}::date and q.status in ('waiting', 'called')) as "queueWaiting",
                 (select count(*) from queue_ticket q where q.site_id = ${site} and q.service_date = ${today}::date and q.status = 'in_consultation') as "queueInConsultation",
                 (select count(*) from queue_ticket q where q.site_id = ${site} and q.service_date = ${today}::date and q.status = 'completed') as "queueCompleted",
                 (select count(*) from patient pt where pt.site_id = ${site} and ${inPeriod(sql`pt.created_at`, day)}) as "patientsRegistered"`);
      }
      if (show.clinical) {
        const me = sql`${p.userId}::uuid`;
        out.clinical = await one(tx, sql`
          select (select count(*) from encounter e where e.site_id = ${site} and e.practitioner_user_id = ${me} and ${inPeriod(sql`e.started_at`, day)} and e.status <> 'cancelled') as "visitsToday",
                 (select count(*) from encounter e where e.site_id = ${site} and e.practitioner_user_id = ${me} and ${inPeriod(sql`e.started_at`, day)} and e.status in ('finalized', 'amended', 'closed')) as "signedToday",
                 (select count(*) from encounter e where e.site_id = ${site} and e.practitioner_user_id = ${me} and e.status in ('draft', 'in_progress')) as "openCharts",
                 (select count(*) from queue_ticket q where q.site_id = ${site} and q.service_date = ${today}::date and q.practitioner_user_id = ${me} and q.status in ('waiting', 'called')) as "queueWaiting",
                 (select count(*) from appointment a where a.site_id = ${site} and a.practitioner_user_id = ${me} and ${inPeriod(sql`a.starts_at`, day)} and a.status in ('booked', 'confirmed', 'checked_in')) as "appointmentsToday"`);
      }
      if (show.pharmacy) {
        out.pharmacy = await one(tx, sql`
          select (select count(*) from prescription rx join encounter e on e.id = rx.encounter_id
                   where rx.site_id = ${site} and rx.status = 'finalized' and e.status <> 'cancelled'
                     and not exists (select 1 from dispense d where d.prescription_id = rx.id and d.closes_remainder)
                     and exists (select 1 from prescription_item i where i.prescription_id = rx.id
                                   and i.quantity > coalesce((select sum(l.quantity) from dispense_line l where l.prescription_item_id = i.id), 0))) as "prescriptionsOpen",
                 (select count(*) from dispense d where d.site_id = ${site} and ${inPeriod(sql`d.created_at`, day)}) as "dispensedToday",
                 (select count(*) from (select m.id from medication m left join stock_batch b on b.medication_id = m.id and b.site_id = ${site}
                   where m.active and m.min_stock is not null group by m.id
                  having coalesce(sum(b.on_hand) filter (where b.expiry_date >= ${today}::date), 0) <= m.min_stock) low) as "lowStock",
                 (select count(*) from stock_batch b where b.site_id = ${site} and b.on_hand > 0 and b.expiry_date >= ${today}::date and b.expiry_date <= ${today}::date + ${nearDays}::int) as "nearExpiry",
                 (select count(*) from stock_batch b where b.site_id = ${site} and b.on_hand > 0 and b.expiry_date < ${today}::date) as expired`);
      }
      if (show.cashier) {
        // What the site took today is the manager's figure; a cashier sees what they took.
        const siteTakings = can('reports.aggregate', 'reports.full');
        out.cashier = await one(tx, sql`
          ${owedCte(site, money.currency)}, p as (${paid({ ...day, currency: money.currency })})
          select (select count(*) from encounter e where e.site_id = ${site} and ${inPeriod(sql`e.started_at`, day)} and e.status in ('finalized', 'amended', 'closed')
                    and not exists (select 1 from invoice i where i.encounter_id = e.id and i.status <> 'void')) as "toBill",
                 (select count(*) from invoice i where i.site_id = ${site} and i.status = 'draft') as drafts,
                 (select count(*) from owed where patient_owed > 0) as "openBalances",
                 (select coalesce(sum(patient_owed), 0) from owed where patient_owed > 0) as "openBalancesMinor",
                 ${siteTakings ? sql`(select coalesce(sum(signed_minor), 0) from p) as "collectedTodayMinor",` : sql``}
                 (select coalesce(sum(signed_minor), 0) from p where p.received_by = ${p.userId}::uuid) as "myCollectedTodayMinor"`);
      }
      if (show.finance) {
        const monthStart = `${today.slice(0, 8)}01`;
        const month: Period = { from: monthStart, to: today, timezone, siteIds: [siteId] };
        const trend: Period = { from: shiftDay(today, -(TREND_DAYS - 1)), to: today, timezone, siteIds: [siteId] };
        const figures = async (pr: Period) =>
          one(tx, sql`
            ${events({ ...pr, currency: money.currency })}, p as (${paid({ ...pr, currency: money.currency })})
            select (select count(*) from encounter e where e.site_id = ${site} and ${inPeriod(sql`e.started_at`, pr)} and e.status <> 'cancelled') as visits,
                   (select count(*) from patient pt where pt.site_id = ${site} and ${inPeriod(sql`pt.created_at`, pr)}) as "newPatients",
                   (select coalesce(sum(sign * total_minor), 0) from el) as "invoicedMinor",
                   (select coalesce(sum(signed_minor), 0) from p) as "collectedMinor"`);
        const recv = await one(tx, sql`
          ${owedCte(site, money.currency)}
          select coalesce(sum(patient_owed) filter (where patient_owed > 0), 0) as "patientMinor",
                 coalesce(sum(payer_owed) filter (where payer_owed > 0), 0) as "payerMinor"
            from owed`);
        const series = await tx.execute<{ day: string; visits: string; invoiced: string; collected: string }>(sql`
          ${events({ ...trend, currency: money.currency })}, p as (${paid({ ...trend, currency: money.currency })})
          select d.day::text as day, coalesce(v.n, 0)::text as visits, coalesce(iv.total, 0)::text as invoiced, coalesce(pc.net, 0)::text as collected
            from ${daysOf(trend)} d
            left join (select ${dayOf(sql`e.started_at`, trend)} as day, count(*) as n from encounter e
                        where e.site_id = ${site} and ${inPeriod(sql`e.started_at`, trend)} and e.status <> 'cancelled' group by 1) v on v.day = d.day
            left join (select ${dayOf(sql`el.at`, trend)} as day, sum(el.sign * el.total_minor) as total from el group by 1) iv on iv.day = d.day
            left join (select ${dayOf(sql`p.received_at`, trend)} as day, sum(p.signed_minor) as net from p group by 1) pc on pc.day = d.day
           order by d.day`);
        out.finance = {
          today: await figures(day),
          month: { from: monthStart, ...(await figures(month)) },
          receivables: recv,
          trend: series.rows.map((x) => ({ day: x.day, visits: num(x.visits), invoicedMinor: num(x.invoiced), collectedMinor: num(x.collected) })),
        };
      }
      return out;
    });
  }
}

@Controller('v1/dashboard')
export class DashboardController {
  constructor(@Inject(DashboardService) private readonly svc: DashboardService) {}

  // Everyone has a home screen; what is on it follows their permissions.
  @Get()
  @AuthenticatedOnly()
  get(@Query(new ZodValidationPipe(DashboardQuery)) q: z.infer<typeof DashboardQuery>) {
    return this.svc.get(q.siteId);
  }
}

import { sql, type SQL } from 'drizzle-orm';
import { agingSql, claimsCte } from '../billing/claims.js';
import type { PaymentMethod, TaxRate } from '../configuration/config-catalog.js';
import type { Tx } from '../db/tenant-db.js';
import { daysOf, dayOf, inPeriod, beforePeriod, num, periodEnd, siteIn, total, type Cell, type Period, type ReportKey, type ReportTable, type SummaryItem } from './report-common.js';

/**
 * The seven core reports (FR-ADM-015), each a set of SQL aggregates over the operational
 * tables. Rules every builder keeps:
 *   · a figure is dated by an event that never moves — a visit's start, an invoice's
 *     finalization (+) or its void (−), a payment's receipt, a stock movement — so a past period
 *     gives the same numbers whenever it is run (FR-LAP-16);
 *   · a void in a later period is a negative entry in THAT period, not a silent change to the
 *     period the invoice was finalized in (BR-010: final documents are never edited);
 *   · nothing identifies a patient — counts and sums only;
 *   · 'own' scope narrows to the caller's activity (their visits, the payments they took).
 */
export interface BuildContext extends Period {
  key: ReportKey;
  scope: 'all' | 'own';
  userId: string;
  today: string;
  currency: string;
  methods: PaymentMethod[];
  taxes: TaxRate[];
}
export interface Built {
  summary: SummaryItem[];
  tables: ReportTable[];
  asOfNow?: boolean;
}

const int = (key: string, value: unknown): SummaryItem => ({ key, type: 'int', value: num(value) });
const money = (key: string, value: unknown): SummaryItem => ({ key, type: 'money', value: num(value) });
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0);
const sumOf = (rows: Record<string, Cell>[], keys: string[]): Record<string, number> => Object.fromEntries(keys.map((k) => [k, total(rows, k)]));
const T = (key: string, columns: [string, ReportTable['columns'][number]['type']][], rows: Record<string, Cell>[], totals?: Record<string, number>): ReportTable => ({
  key,
  columns: columns.map(([k, type]) => ({ key: k, type })),
  rows,
  ...(totals ? { totals } : {}),
});
async function rows<R extends Record<string, unknown>>(tx: Tx, q: SQL): Promise<R[]> {
  return (await tx.execute<R>(q)).rows as R[];
}
/** Numeric strings from SQL (bigint/numeric come back as text) to numbers. */
function numbers<R extends Record<string, unknown>>(r: R, keys: string[]): Record<string, Cell> {
  const out: Record<string, Cell> = {};
  for (const [k, v] of Object.entries(r)) out[k] = keys.includes(k) ? num(v) : (v as Cell);
  return out;
}

// ---- visits ------------------------------------------------------------------------------------

/**
 * A visit belongs to the day it started; whether it was signed or cancelled is judged as at the
 * END of the period, from the moments those happened (signing and cancelling are stamped once,
 * never moved). A visit signed or cancelled after the period closed leaves the period's figures
 * as they were — the same numbers whenever the report is run.
 */
async function visits(tx: Tx, c: BuildContext): Promise<Built> {
  const ownE = c.scope === 'own' ? sql`and e.practitioner_user_id = ${c.userId}::uuid` : sql``;
  const ownA = c.scope === 'own' ? sql`and a.practitioner_user_id = ${c.userId}::uuid` : sql``;
  const end = periodEnd(c);
  const enc = sql`select e.id, e.patient_id, e.practitioner_user_id, ${dayOf(sql`e.started_at`, c)} as day,
                         coalesce(e.cancelled_at < ${end}, false) as was_cancelled,
                         coalesce(e.finalized_at < ${end}, false) as was_signed
                    from encounter e where ${inPeriod(sql`e.started_at`, c)} and ${siteIn(sql`e.site_id`, c)} ${ownE}`;
  const counts = sql`count(e.id) filter (where not e.was_cancelled)::int as visits,
         count(e.id) filter (where e.was_signed)::int as signed,
         count(e.id) filter (where not e.was_cancelled and not e.was_signed)::int as open,
         count(e.id) filter (where e.was_cancelled)::int as cancelled,
         count(distinct e.patient_id) filter (where not e.was_cancelled)::int as patients`;
  const byDay = await rows<{ day: string; visits: number; signed: number; open: number; cancelled: number; patients: number }>(tx, sql`
    with e as (${enc})
    select d.day::text as day, ${counts}
      from ${daysOf(c)} d left join e on e.day = d.day
     group by d.day order by d.day`);
  // Appointments by the day booked for, cancelled / no-show as at the end of the period.
  const appts = await rows<{ day: string; appointments: number; no_shows: number }>(tx, sql`
    select ${dayOf(sql`a.starts_at`, c)}::text as day,
           count(*) filter (where a.cancelled_at is null or a.cancelled_at >= ${end})::int as appointments,
           count(*) filter (where a.no_show_at < ${end})::int as no_shows
      from appointment a where ${inPeriod(sql`a.starts_at`, c)} and ${siteIn(sql`a.site_id`, c)} ${ownA}
     group by 1`);
  // Registrations are the clinic's, not a practitioner's: shown in the clinic-wide view only.
  const created = c.scope === 'all'
    ? await rows<{ day: string; n: number }>(tx, sql`
        select ${dayOf(sql`p.created_at`, c)}::text as day, count(*)::int as n
          from patient p where ${inPeriod(sql`p.created_at`, c)} and ${siteIn(sql`p.site_id`, c)} group by 1`)
    : [];
  const [period] = await rows<{ visits: number; signed: number; open: number; cancelled: number; patients: number }>(tx, sql`with e as (${enc}) select ${counts} from e`);
  const byPractitioner = await rows<{ name: string; visits: number; signed: number; open: number; cancelled: number; patients: number }>(tx, sql`
    with e as (${enc})
    select u.display_name as name, ${counts}
      from e join app_user u on u.id = e.practitioner_user_id
     group by u.id, u.display_name
     order by count(e.id) filter (where not e.was_cancelled) desc, u.display_name`);

  const a = new Map(appts.map((x) => [x.day, x]));
  const n = new Map(created.map((x) => [x.day, x.n]));
  const all = c.scope === 'all';
  const dayRows = byDay.map((x) => ({
    day: x.day,
    visits: x.visits,
    patients: x.patients,
    ...(all ? { newPatients: n.get(x.day) ?? 0 } : {}),
    signed: x.signed,
    open: x.open,
    cancelled: x.cancelled,
    appointments: a.get(x.day)?.appointments ?? 0,
    noShows: a.get(x.day)?.no_shows ?? 0,
  }));
  const dayTotals: Record<string, number> = { ...sumOf(dayRows, ['visits', 'signed', 'open', 'cancelled', 'appointments', 'noShows', ...(all ? ['newPatients'] : [])]), patients: period!.patients };
  const newPatients = total(dayRows, 'newPatients');
  const practitioners = byPractitioner.map((x) => ({ practitioner: x.name, visits: x.visits, patients: x.patients, signed: x.signed, open: x.open, cancelled: x.cancelled }));
  return {
    summary: [
      int('visits', period!.visits),
      int('patients', period!.patients),
      ...(all ? [int('newPatients', newPatients)] : []),
      int('signed', period!.signed),
      int('open', period!.open),
      int('cancelled', period!.cancelled),
      int('appointments', dayTotals.appointments),
      int('noShows', dayTotals.noShows),
    ],
    tables: [
      T('byDay', [['day', 'date'], ['visits', 'int'], ['patients', 'int'], ...(all ? [['newPatients', 'int'] as [string, 'int']] : []), ['signed', 'int'], ['open', 'int'], ['cancelled', 'int'], ['appointments', 'int'], ['noShows', 'int']], dayRows, dayTotals),
      T('byPractitioner', [['practitioner', 'text'], ['visits', 'int'], ['patients', 'int'], ['signed', 'int'], ['open', 'int'], ['cancelled', 'int']], practitioners,
        { ...sumOf(practitioners, ['visits', 'signed', 'open', 'cancelled']), patients: period!.patients }),
    ],
  };
}

// ---- diagnoses ---------------------------------------------------------------------------------

export const TOP_DIAGNOSES = 50;

/**
 * Diagnoses of the visits of the period that were signed by its end, as SIGNED: read from the
 * signed version of the record (append-only) — the latest version signed before the period
 * ended — so a later correction changes later periods, never this one. One code is one row
 * whatever version of the code set it was picked from. A differential diagnosis is a thought,
 * not a finding, and is not counted. In the clinic-wide view, uncoded text seen for a single
 * patient is not listed (it may describe that patient) — only counted.
 */
async function diagnoses(tx: Tx, c: BuildContext): Promise<Built> {
  const own = c.scope === 'own' ? sql`and e.practitioner_user_id = ${c.userId}::uuid` : sql``;
  const end = periodEnd(c);
  const base = sql`
    with s as (
      select e.id, e.patient_id from encounter e
       where e.finalized_at < ${end} and ${inPeriod(sql`e.started_at`, c)} and ${siteIn(sql`e.site_id`, c)} ${own}
    ), v as (
      select distinct on (ev.encounter_id) ev.encounter_id, ev.content
        from encounter_version ev join s on s.id = ev.encounter_id
       where ev.signed_at < ${end}
       order by ev.encounter_id, ev.version desc
    ), dx as (
      select upper(d->>'code') as code, d->>'display' as display, d->>'rank' as rank, s.id as encounter_id, s.patient_id,
             coalesce(split_part(d->>'codeSystem', '@', 1) || ':' || upper(d->>'code'), 'text:' || lower(btrim(d->>'display'))) as dx_key
        from v join s on s.id = v.encounter_id
             cross join lateral jsonb_array_elements(coalesce(v.content->'diagnoses', '[]'::jsonb)) d
       where coalesce(d->>'certainty', 'confirmed') <> 'differential'
    ), g as (
      select dx_key, min(code) as code, mode() within group (order by display) as display,
             count(distinct encounter_id)::int as visits, count(distinct patient_id)::int as patients,
             count(distinct encounter_id) filter (where rank = 'primary')::int as primary_n,
             (min(code) is null and count(distinct patient_id) < 2 and ${c.scope === 'all'}::boolean) as unlisted
        from dx group by dx_key
    )`;
  const [tot] = await rows<{ visits: number; with_dx: number; distinct_dx: number; entries: number; unlisted: number }>(tx, sql`
    ${base}
    select (select count(*) from s)::int as visits,
           (select count(distinct encounter_id) from dx)::int as with_dx,
           (select count(*) from g)::int as distinct_dx,
           (select count(*) from dx)::int as entries,
           (select coalesce(sum(visits), 0) from g where unlisted)::int as unlisted`);
  const top = await rows<{ code: string | null; display: string; visits: number; patients: number; primary_n: number }>(tx, sql`
    ${base}
    select code, display, visits, patients, primary_n from g where not unlisted
     order by visits desc, code nulls last, display
     limit ${TOP_DIAGNOSES}`);
  const visitsN = tot!.visits;
  return {
    summary: [
      int('signedVisits', visitsN),
      int('visitsWithDiagnosis', tot!.with_dx),
      int('distinctDiagnoses', tot!.distinct_dx),
      int('diagnosisEntries', tot!.entries),
      ...(c.scope === 'all' ? [int('uncodedUnlisted', tot!.unlisted)] : []),
    ],
    tables: [
      T('top', [['rank', 'int'], ['code', 'text'], ['diagnosis', 'text'], ['visits', 'int'], ['share', 'percent'], ['patients', 'int'], ['primary', 'int']],
        top.map((x, i) => ({ rank: i + 1, code: x.code ?? null, diagnosis: x.display, visits: x.visits, share: pct(x.visits, visitsN), patients: x.patients, primary: x.primary_n }))),
    ],
  };
}

// ---- revenue & tax -----------------------------------------------------------------------------

/**
 * Invoice events in the period: a finalization adds the invoice, a void of a finalized invoice
 * takes it away again — in the period of the void. `el` is the events' lines with the sign.
 */
export const events = (c: Pick<BuildContext, 'currency' | 'from' | 'to' | 'timezone' | 'siteIds'>) => sql`
  with ev as (
    select i.id, i.payer_id, 1 as sign, i.finalized_at as at from invoice i
     where i.finalized_at is not null and i.currency = ${c.currency} and ${inPeriod(sql`i.finalized_at`, c)} and ${siteIn(sql`i.site_id`, c)}
    union all
    select i.id, i.payer_id, -1 as sign, i.void_at as at from invoice i
     where i.status = 'void' and i.finalized_at is not null and i.currency = ${c.currency} and ${inPeriod(sql`i.void_at`, c)} and ${siteIn(sql`i.site_id`, c)}
  ), el as (
    select ev.id as invoice_id, ev.payer_id, ev.sign, ev.at, l.item_kind, l.service_id, l.medication_id, l.code, l.description,
           l.quantity, l.net_minor, l.tax_minor, l.total_minor, l.payer as party, l.tax_key, l.tax_rate_bp, l.tax_inclusive, l.category
      from ev join invoice_line l on l.invoice_id = ev.id
  )`;
/** Payments received in the period (cash basis), refunds negative. */
export const paid = (c: Pick<BuildContext, 'currency' | 'from' | 'to' | 'timezone' | 'siteIds'>, extra: SQL = sql``) => sql`
  select p.* , case when p.kind = 'payment' then p.amount_minor else -p.amount_minor end as signed_minor
    from payment p where p.currency = ${c.currency} and ${inPeriod(sql`p.received_at`, c)} and ${siteIn(sql`p.site_id`, c)} ${extra}`;
const methodLabel = (c: BuildContext, key: string) => c.methods.find((m) => m.key === key)?.label ?? key;

async function revenue(tx: Tx, c: BuildContext): Promise<Built> {
  const ev = events(c);
  const [s] = await rows<Record<string, string>>(tx, sql`
    ${ev}
    select (select count(*) from ev where sign = 1)::int as invoices,
           (select count(*) from ev where sign = -1)::int as voids,
           coalesce(sum(total_minor) filter (where sign = 1), 0)::text as invoiced,
           coalesce(sum(total_minor) filter (where sign = -1), 0)::text as voided,
           coalesce(sum(sign * total_minor), 0)::text as net,
           coalesce(sum(sign * tax_minor), 0)::text as tax,
           coalesce(sum(sign * total_minor) filter (where party = 'patient'), 0)::text as patient_part,
           coalesce(sum(sign * total_minor) filter (where party = 'payer'), 0)::text as payer_part
      from el`);
  const [cash] = await rows<{ collected: string }>(tx, sql`with p as (${paid(c)}) select coalesce(sum(signed_minor), 0)::text as collected from p`);

  // The category the line was billed under (stored on the line), not the catalog's today.
  const category = sql`el.category`;
  const byItem = await rows<Record<string, string | null>>(tx, sql`
    ${ev}
    select ${category} as category,
           bs.code as code,
           coalesce(bs.name, m.name || coalesce(' ' || m.strength, '')) as item,
           sum(el.sign * el.quantity)::text as quantity,
           sum(el.sign * el.net_minor)::text as net, sum(el.sign * el.tax_minor)::text as tax, sum(el.sign * el.total_minor)::text as total
      from el left join billing_service bs on bs.id = el.service_id left join medication m on m.id = el.medication_id
     group by el.category, el.item_kind, el.service_id, el.medication_id, bs.code, bs.name, m.name, m.strength
     order by sum(el.sign * el.total_minor) desc, 3 nulls last`);
  const byCategory = await rows<Record<string, string | null>>(tx, sql`
    ${ev}
    select ${category} as category, sum(el.sign * el.net_minor)::text as net, sum(el.sign * el.tax_minor)::text as tax, sum(el.sign * el.total_minor)::text as total
      from el
     group by 1 order by sum(el.sign * el.total_minor) desc`);
  const byPayer = await rows<Record<string, string | null>>(tx, sql`
    ${ev}, ep as (select el.*, case when el.party = 'payer' then el.payer_id end as debtor from el)
    select ep.party, py.name as payer,
           (count(distinct ep.invoice_id) filter (where ep.sign = 1) - count(distinct ep.invoice_id) filter (where ep.sign = -1))::text as "invoicesNet",
           sum(ep.sign * ep.net_minor)::text as net, sum(ep.sign * ep.tax_minor)::text as tax, sum(ep.sign * ep.total_minor)::text as total
      from ep left join payer py on py.id = ep.debtor
     group by ep.party, ep.debtor, py.name
     order by ep.party, sum(ep.sign * ep.total_minor) desc`);
  const byMethod = await rows<Record<string, string>>(tx, sql`
    with p as (${paid(c)})
    select p.method, p.party, count(*) filter (where p.kind = 'payment')::text as payments,
           coalesce(sum(p.amount_minor) filter (where p.kind = 'payment'), 0)::text as received,
           coalesce(sum(p.amount_minor) filter (where p.kind = 'refund'), 0)::text as refunded,
           sum(p.signed_minor)::text as net
      from p group by p.method, p.party order by sum(p.signed_minor) desc, p.method`);
  const byDay = await rows<Record<string, string>>(tx, sql`
    ${ev}, p as (${paid(c)})
    select d.day::text as day, coalesce(iv.total, 0)::text as invoiced, coalesce(pc.net, 0)::text as collected
      from ${daysOf(c)} d
      left join (select ${dayOf(sql`el.at`, c)} as day, sum(el.sign * el.total_minor) as total from el group by 1) iv on iv.day = d.day
      left join (select ${dayOf(sql`p.received_at`, c)} as day, sum(p.signed_minor) as net from p group by 1) pc on pc.day = d.day
     order by d.day`);

  const M = ['net', 'tax', 'total'];
  const items = byItem.map((x) => numbers(x, ['quantity', ...M]));
  const cats = byCategory.map((x) => numbers(x, M));
  const payers = byPayer.map((x) => numbers(x, ['invoicesNet', ...M]));
  const methods = byMethod.map((x) => ({ ...numbers(x, ['payments', 'received', 'refunded', 'net']), method: methodLabel(c, x.method!) }));
  const days = byDay.map((x) => numbers(x, ['invoiced', 'collected']));
  return {
    summary: [
      money('net', s!.net),
      money('collected', cash!.collected),
      money('invoiced', s!.invoiced),
      money('voided', s!.voided),
      money('tax', s!.tax),
      money('patientPart', s!.patient_part),
      money('payerPart', s!.payer_part),
      int('invoices', s!.invoices),
      int('voids', s!.voids),
    ],
    tables: [
      T('byCategory', [['category', 'code'], ['net', 'money'], ['tax', 'money'], ['total', 'money']], cats, sumOf(cats, M)),
      T('byService', [['code', 'text'], ['item', 'text'], ['category', 'code'], ['quantity', 'qty'], ['net', 'money'], ['tax', 'money'], ['total', 'money']], items, sumOf(items, M)),
      T('byPayer', [['party', 'code'], ['payer', 'text'], ['invoicesNet', 'int'], ['net', 'money'], ['tax', 'money'], ['total', 'money']], payers, sumOf(payers, M)),
      T('byMethod', [['method', 'text'], ['party', 'code'], ['payments', 'int'], ['received', 'money'], ['refunded', 'money'], ['net', 'money']], methods, sumOf(methods, ['payments', 'received', 'refunded', 'net'])),
      T('byDay', [['day', 'date'], ['invoiced', 'money'], ['collected', 'money']], days, sumOf(days, ['invoiced', 'collected'])),
    ],
  };
}

async function tax(tx: Tx, c: BuildContext): Promise<Built> {
  const r = await rows<{ tax_key: string | null; tax_rate_bp: number; tax_inclusive: boolean; lines: string; net: string; tax: string; total: string }>(tx, sql`
    ${events(c)}
    select el.tax_key, el.tax_rate_bp, el.tax_inclusive,
           (count(*) filter (where el.sign = 1) - count(*) filter (where el.sign = -1))::text as lines,
           sum(el.sign * el.net_minor)::text as net, sum(el.sign * el.tax_minor)::text as tax, sum(el.sign * el.total_minor)::text as total
      from el group by el.tax_key, el.tax_rate_bp, el.tax_inclusive
     order by (el.tax_key is null or el.tax_rate_bp = 0), el.tax_rate_bp desc, el.tax_key`);
  const label = (k: string | null) => (k ? (c.taxes.find((t) => t.key === k)?.label ?? k) : null);
  const out = r.map((x) => ({
    taxName: label(x.tax_key),
    treatment: !x.tax_key || x.tax_rate_bp === 0 ? 'untaxed' : x.tax_inclusive ? 'inclusive' : 'exclusive',
    rate: x.tax_rate_bp / 100,
    lines: num(x.lines),
    net: num(x.net),
    tax: num(x.tax),
    total: num(x.total),
  }));
  const taxed = out.filter((x) => x.treatment !== 'untaxed');
  return {
    summary: [money('tax', total(out, 'tax')), money('taxableNet', total(taxed, 'net')), money('untaxedNet', total(out.filter((x) => x.treatment === 'untaxed'), 'net')), money('total', total(out, 'total'))],
    tables: [T('byRate', [['taxName', 'text'], ['treatment', 'code'], ['rate', 'percent'], ['lines', 'int'], ['net', 'money'], ['tax', 'money'], ['total', 'money']], out, sumOf(out, ['lines', 'net', 'tax', 'total']))],
  };
}

// ---- receivables -------------------------------------------------------------------------------

async function receivables(tx: Tx, c: BuildContext): Promise<Built> {
  const B = ['d0_30', 'd31_60', 'd61_90', 'd90_plus'];
  // What is owed now, aged as of today; the period does not apply.
  const payers = await rows<Record<string, string>>(tx, sql`
    ${claimsCte(c.timezone, c.today)}
    select py.name as payer, count(*)::text as items, sum(cl.outstanding)::text as outstanding,
           coalesce(sum(cl.outstanding) filter (where cl.submitted_on is not null), 0)::text as submitted,
           max(cl.age_days)::text as oldest, ${agingSql(sql`cl.outstanding`)}
      from cl join payer py on py.id = cl.payer_id
     where cl.invoice_status = 'finalized' and cl.currency = ${c.currency} and cl.outstanding > 0 and ${siteIn(sql`cl.invoice_site_id`, c)}
     group by cl.payer_id, py.name order by sum(cl.outstanding) desc`);
  const [pt] = await rows<Record<string, string>>(tx, sql`
    with po as (
      select app.invoice_portion(i.id, 'patient') - app.invoice_party_paid(i.id, 'patient') as balance,
             (${c.today}::date - (i.finalized_at at time zone ${c.timezone})::date) as age_days
        from invoice i where i.status = 'finalized' and i.currency = ${c.currency} and ${siteIn(sql`i.site_id`, c)})
    select count(*)::text as items, coalesce(sum(balance), 0)::text as outstanding, coalesce(max(age_days), 0)::text as oldest, ${agingSql(sql`balance`)}
      from po where balance > 0`);
  const K = ['items', 'outstanding', 'oldest', ...B];
  const patientRow: Record<string, Cell> = { party: 'patient', payer: null, ...numbers(pt!, K), submitted: null };
  const payerRows = payers.map((x) => ({ party: 'payer', ...numbers(x, [...K, 'submitted']) }));
  const all = [patientRow, ...payerRows];
  const payerTotal = total(payerRows, 'outstanding');
  const submitted = total(payerRows, 'submitted');
  return {
    asOfNow: true,
    summary: [
      money('outstanding', num(patientRow.outstanding) + payerTotal),
      money('patientOutstanding', patientRow.outstanding),
      money('payerOutstanding', payerTotal),
      money('payerSubmitted', submitted),
      money('payerNotSubmitted', payerTotal - submitted),
      int('openClaims', total(payerRows, 'items')),
      int('openPatientInvoices', patientRow.items),
    ],
    tables: [
      T('aging', [['party', 'code'], ['payer', 'text'], ['items', 'int'], ['outstanding', 'money'], ['submitted', 'money'], ['d0_30', 'money'], ['d31_60', 'money'], ['d61_90', 'money'], ['d90_plus', 'money'], ['oldest', 'int']],
        all, sumOf(all, ['items', 'outstanding', 'submitted', ...B])),
    ],
  };
}

// ---- stock -------------------------------------------------------------------------------------

async function stock(tx: Tx, c: BuildContext): Promise<Built> {
  // Opening = every movement before the period; closing = opening + the period's movements.
  // Dispensing is stored as a negative movement and shown here as the quantity handed out.
  const r = await rows<Record<string, string | null>>(tx, sql`
    select m.name || coalesce(' ' || m.strength, '') as item, m.item_type as "itemType", m.dispense_unit as unit,
           coalesce(sum(x.quantity) filter (where ${beforePeriod(sql`x.created_at`, c)}), 0)::text as opening,
           coalesce(sum(x.quantity) filter (where x.kind = 'receipt' and ${inPeriod(sql`x.created_at`, c)}), 0)::text as received,
           (-coalesce(sum(x.quantity) filter (where x.kind = 'dispense' and ${inPeriod(sql`x.created_at`, c)}), 0))::text as dispensed,
           coalesce(sum(x.quantity) filter (where x.kind in ('adjustment', 'opname') and ${inPeriod(sql`x.created_at`, c)}), 0)::text as adjusted,
           coalesce(sum(x.quantity), 0)::text as closing,
           count(*) filter (where ${inPeriod(sql`x.created_at`, c)})::text as movements
      from stock_movement x join medication m on m.id = x.medication_id
     where ${siteIn(sql`x.site_id`, c)} and x.created_at < (${c.to}::date + 1)::timestamp at time zone ${c.timezone}
     group by m.id, m.name, m.strength, m.item_type, m.dispense_unit
    having coalesce(sum(x.quantity), 0) <> 0 or count(*) filter (where ${inPeriod(sql`x.created_at`, c)}) > 0
     order by lower(m.name), m.strength`);
  const [k] = await rows<Record<string, string>>(tx, sql`
    select count(*) filter (where kind = 'receipt')::text as receipts, count(*) filter (where kind = 'dispense')::text as dispenses,
           count(*) filter (where kind in ('adjustment', 'opname'))::text as adjustments
      from stock_movement x where ${siteIn(sql`x.site_id`, c)} and ${inPeriod(sql`x.created_at`, c)}`);
  const items = r.map((x) => numbers(x, ['opening', 'received', 'dispensed', 'adjusted', 'closing', 'movements']));
  return {
    summary: [int('items', items.length), int('itemsMoved', items.filter((x) => num(x.movements) > 0).length), int('receiptMovements', k!.receipts), int('dispenseMovements', k!.dispenses), int('adjustmentMovements', k!.adjustments)],
    // Quantities are in each item's own unit: no totals row.
    tables: [T('byItem', [['item', 'text'], ['itemType', 'code'], ['unit', 'text'], ['opening', 'qty'], ['received', 'qty'], ['dispensed', 'qty'], ['adjusted', 'qty'], ['closing', 'qty']], items.map(({ movements: _m, ...x }) => x))],
  };
}

// ---- payments ----------------------------------------------------------------------------------

async function payments(tx: Tx, c: BuildContext): Promise<Built> {
  const own = c.scope === 'own';
  const mine = own ? sql`and p.received_by = ${c.userId}::uuid` : sql``;
  const P = paid(c, mine);
  const agg = sql`count(*) filter (where p.kind = 'payment')::text as payments,
                  coalesce(sum(p.amount_minor) filter (where p.kind = 'payment'), 0)::text as received,
                  coalesce(sum(p.amount_minor) filter (where p.kind = 'refund'), 0)::text as refunded,
                  coalesce(sum(p.signed_minor), 0)::text as net`;
  const [s] = await rows<Record<string, string>>(tx, sql`with p as (${P}) select ${agg}, count(*) filter (where p.kind = 'refund')::text as refunds from p`);
  const byMethod = await rows<Record<string, string>>(tx, sql`with p as (${P}) select p.method, p.party, ${agg} from p group by p.method, p.party order by sum(p.signed_minor) desc, p.method`);
  const byDay = await rows<Record<string, string>>(tx, sql`
    with p as (${P}), pd as (select ${dayOf(sql`p.received_at`, c)} as day, p.* from p)
    select d.day::text as day, count(pd.id) filter (where pd.kind = 'payment')::text as payments,
           coalesce(sum(pd.amount_minor) filter (where pd.kind = 'payment'), 0)::text as received,
           coalesce(sum(pd.amount_minor) filter (where pd.kind = 'refund'), 0)::text as refunded,
           coalesce(sum(pd.signed_minor), 0)::text as net
      from ${daysOf(c)} d left join pd on pd.day = d.day group by d.day order by d.day`);
  const byCashier = own
    ? []
    : await rows<Record<string, string>>(tx, sql`with p as (${P}) select u.display_name as cashier, ${agg} from p join app_user u on u.id = p.received_by group by u.id, u.display_name order by sum(p.signed_minor) desc, u.display_name`);
  const closings = await rows<Record<string, string>>(tx, sql`
    select cc.number, u.display_name as cashier, to_char(cc.closed_at at time zone ${c.timezone}, 'YYYY-MM-DD HH24:MI') as "closedAt",
           (select count(*) from payment p where p.closing_id = cc.id and p.kind = 'payment')::text as payments, cc.payments_minor::text as received, cc.refunds_minor::text as refunded,
           (cc.payments_minor - cc.refunds_minor)::text as net,
           (select coalesce(sum(v::bigint), 0) from jsonb_each_text(cc.difference) as d(k, v))::text as difference
      from cashier_closing cc join app_user u on u.id = cc.cashier_user_id
     where cc.currency = ${c.currency} and ${inPeriod(sql`cc.closed_at`, c)} and ${siteIn(sql`cc.site_id`, c)} ${own ? sql`and cc.cashier_user_id = ${c.userId}::uuid` : sql``}
     order by cc.closed_at`);
  const N = ['payments', 'received', 'refunded', 'net'];
  const methods = byMethod.map((x) => ({ ...numbers(x, N), method: methodLabel(c, x.method!) }));
  const days = byDay.map((x) => numbers(x, N));
  const cashiers = byCashier.map((x) => numbers(x, N));
  const closed = closings.map((x) => numbers(x, [...N, 'difference']));
  return {
    summary: [money('net', s!.net), money('received', s!.received), money('refunded', s!.refunded), int('payments', s!.payments), int('refunds', s!.refunds), int('closings', closed.length), money('closingDifference', total(closed, 'difference'))],
    tables: [
      T('byMethod', [['method', 'text'], ['party', 'code'], ['payments', 'int'], ['received', 'money'], ['refunded', 'money'], ['net', 'money']], methods, sumOf(methods, N)),
      T('byDay', [['day', 'date'], ['payments', 'int'], ['received', 'money'], ['refunded', 'money'], ['net', 'money']], days, sumOf(days, N)),
      ...(own ? [] : [T('byCashier', [['cashier', 'text'], ['payments', 'int'], ['received', 'money'], ['refunded', 'money'], ['net', 'money']], cashiers, sumOf(cashiers, N))]),
      T('closings', [['number', 'text'], ['cashier', 'text'], ['closedAt', 'text'], ['payments', 'int'], ['received', 'money'], ['refunded', 'money'], ['net', 'money'], ['difference', 'money']], closed, sumOf(closed, [...N, 'difference'])),
    ],
  };
}

export const BUILDERS: Record<ReportKey, (tx: Tx, c: BuildContext) => Promise<Built>> = { visits, diagnoses, revenue, tax, receivables, stock, payments };

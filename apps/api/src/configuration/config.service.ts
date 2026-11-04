import { isExclusionViolation } from '../db/pg-errors.js';
import { BadRequestException, ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNull, lte, or, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { assertInputBounds, clientIssues } from '../common/input-bounds.js';
import { configSetting, site } from '../db/schema.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { CONFIG_CATALOG, configDef, currencyDecimals, type ConfigKeyDef } from './config-catalog.js';

/** Keys whose change would re-denominate stored money. */
const MONEY_KEYS = new Set(['localization.currency', 'localization.currency_decimals']);

export interface EffectiveValue {
  key: string;
  group: string;
  scope: 'organization' | 'site';
  value: unknown;
  /** Where the value came from: a stored row (and at which scope) or the catalog default. */
  source: 'site' | 'organization' | 'default';
  settingId: string | null;
  effectiveFrom: Date | null;
  effectiveTo: Date | null;
  /** Next scheduled change for this key (same scope), if any. */
  scheduled: { id: string; value: unknown; effectiveFrom: Date; createdBy: string | null; note: string | null } | null;
}

export interface SetInput {
  key: string;
  value: unknown;
  siteId?: string | null;
  /** When the value takes effect. Omit = now. Past dates are refused: history is append-only. */
  effectiveFrom?: Date;
  note?: string;
}

const ZERO_UUID = '00000000-0000-0000-0000-000000000000';

/**
 * Effective-dated configuration (BR-015, FR-ADM-017; tickets hp9/hpa/hpb).
 *
 * Every read is relative to a timestamp (`asOf`), never "the current value" — a document
 * re-computed for last month resolves last month's rules. Resolution order for a key:
 * site row (if siteId given and key is site-scoped) → organization row → catalog default.
 *
 * Writes never mutate a row's value: setting a key closes the open interval of the previous
 * row at the new effective_from and inserts a new row. Overlap is impossible: the EXCLUDE
 * constraint on config_setting rejects it at the database. Scheduled (future) rows can be
 * cancelled, which is the only delete this table ever sees.
 */
@Injectable()
export class ConfigService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  catalog() {
    return CONFIG_CATALOG.map((d) => ({ key: d.key, group: d.group, scope: d.scope, default: d.default, hasLoosenCheck: Boolean(d.loosensWhen) }));
  }

  /** All keys resolved as of `asOf` for the organization (and optionally one site). */
  async effective(opts: { asOf?: Date; siteId?: string | null } = {}): Promise<EffectiveValue[]> {
    const asOf = opts.asOf ?? new Date();
    return this.db.withTenant(async (tx) => {
      if (opts.siteId) await this.assertSite(tx, opts.siteId);
      const rows = await tx
        .select()
        .from(configSetting)
        .where(and(lte(configSetting.effectiveFrom, asOf), or(isNull(configSetting.effectiveTo), gt(configSetting.effectiveTo, asOf)), opts.siteId ? or(isNull(configSetting.siteId), eq(configSetting.siteId, opts.siteId)) : isNull(configSetting.siteId)));
      const scheduled = await tx
        .select()
        .from(configSetting)
        .where(and(gt(configSetting.effectiveFrom, asOf), opts.siteId ? or(isNull(configSetting.siteId), eq(configSetting.siteId, opts.siteId)) : isNull(configSetting.siteId)))
        .orderBy(asc(configSetting.effectiveFrom));

      return CONFIG_CATALOG.map((d) => {
        const siteRow = opts.siteId && d.scope === 'site' ? rows.find((r) => r.key === d.key && r.siteId === opts.siteId) : undefined;
        const orgRow = rows.find((r) => r.key === d.key && r.siteId === null);
        const row = siteRow ?? orgRow;
        const scopeOfRow = siteRow ? 'site' : 'organization';
        const next = scheduled.find((r) => r.key === d.key && (siteRow ? r.siteId === opts.siteId : r.siteId === null));
        return {
          key: d.key,
          group: d.group,
          scope: d.scope,
          value: row ? row.value : d.default,
          source: row ? scopeOfRow : 'default',
          settingId: row?.id ?? null,
          effectiveFrom: row?.effectiveFrom ?? null,
          effectiveTo: row?.effectiveTo ?? null,
          scheduled: next ? { id: next.id, value: next.value, effectiveFrom: next.effectiveFrom, createdBy: next.createdBy, note: next.note } : null,
        };
      });
    });
  }

  /** One key as of a timestamp — what domain code calls (e.g. billing recomputation). */
  async get<T = unknown>(key: string, opts: { asOf?: Date; siteId?: string | null } = {}): Promise<T> {
    this.mustDef(key);
    return this.db.withTenant((tx) => this.getIn<T>(tx, key, opts));
  }

  /** `get` inside the caller's transaction (no second pooled connection). */
  async getIn<T = unknown>(tx: Tx, key: string, opts: { asOf?: Date; siteId?: string | null } = {}): Promise<T> {
    const d = this.mustDef(key);
    const asOf = opts.asOf ?? new Date();
    {
      const candidates = await tx
        .select()
        .from(configSetting)
        .where(and(eq(configSetting.key, key), lte(configSetting.effectiveFrom, asOf), or(isNull(configSetting.effectiveTo), gt(configSetting.effectiveTo, asOf)), opts.siteId && d.scope === 'site' ? or(isNull(configSetting.siteId), eq(configSetting.siteId, opts.siteId)) : isNull(configSetting.siteId)));
      const row = candidates.find((r) => r.siteId !== null) ?? candidates[0];
      return (row ? row.value : d.default) as T;
    }
  }

  /** Convenience: the formatting bundle a site needs (FR-LOC-002), with currency decimals resolved. */
  async localization(opts: { asOf?: Date; siteId?: string | null } = {}) {
    const all = await this.effective(opts);
    const v = Object.fromEntries(all.filter((e) => e.group === 'localization').map((e) => [e.key.replace('localization.', ''), e.value])) as Record<string, unknown>;
    const currency = v.currency as string;
    return {
      locale: v.locale as string,
      currency,
      currencyDecimals: (v.currency_decimals as number | null) ?? currencyDecimals(currency),
      timezone: v.timezone as string,
      dateStyle: v.date_style as string,
      hourCycle: v.hour_cycle as string,
      firstDayOfWeek: v.first_day_of_week as string,
      unitSystem: v.unit_system as string,
      temperatureUnit: v.temperature_unit as string,
    };
  }

  /** Full history of a key (both scopes), newest first, with who/when/from/to. */
  async history(key: string, siteId?: string | null) {
    this.mustDef(key);
    return this.db.withTenant((tx) =>
      tx
        .select()
        .from(configSetting)
        .where(and(eq(configSetting.key, key), siteId ? eq(configSetting.siteId, siteId) : isNull(configSetting.siteId)))
        .orderBy(desc(configSetting.effectiveFrom)),
    );
  }

  /**
   * Set a value, effective now or at a future instant. Closes the previous open interval at
   * `effectiveFrom`; an already-scheduled row at the same scope that starts later is left in
   * place (it will take over at its own time) — unless it overlaps, which the database refuses.
   */
  async set(input: SetInput): Promise<{ id: string; effectiveFrom: Date; loosened: boolean }> {
    const d = this.mustDef(input.key);
    assertInputBounds(input.value);
    const parsed = d.schema.safeParse(input.value);
    if (!parsed.success) throw new BadRequestException({ code: 'CONFIG_INVALID', message: 'Value does not match the parameter schema', ...clientIssues(parsed.error) });
    const value = parsed.data;
    const siteId = input.siteId ?? null;
    if (siteId && d.scope !== 'site') throw new BadRequestException({ code: 'CONFIG_SCOPE', message: `${d.key} cannot be overridden per site` });
    const now = new Date();
    const effectiveFrom = input.effectiveFrom ?? now;
    if (effectiveFrom.getTime() < now.getTime() - 60_000) throw new BadRequestException({ code: 'CONFIG_PAST', message: 'Configuration cannot be back-dated; history is append-only' });
    const actor = this.ctx.principal();

    return this.db.withTenant(async (tx) => {
      if (siteId) await this.assertSite(tx, siteId);
      const siteCond = siteId ? eq(configSetting.siteId, siteId) : isNull(configSetting.siteId);

      // The row in force at effectiveFrom (if any) — becomes "previous".
      const [current] = await tx
        .select()
        .from(configSetting)
        .where(and(eq(configSetting.key, d.key), siteCond, lte(configSetting.effectiveFrom, effectiveFrom), or(isNull(configSetting.effectiveTo), gt(configSetting.effectiveTo, effectiveFrom))))
        .limit(1);
      const prevValue = current ? current.value : d.default;
      if (JSON.stringify(prevValue) === JSON.stringify(value) && !current?.effectiveTo) {
        throw new ConflictException({ code: 'CONFIG_UNCHANGED', message: 'The value already in force is identical' });
      }
      if (MONEY_KEYS.has(d.key)) await this.assertMoneyUnchanged(tx, d.key, value, effectiveFrom);

      // Close the current interval at the switch-over instant. If a later scheduled row exists,
      // bound the new row to end where that one starts so the EXCLUDE constraint is satisfied.
      if (current) {
        if (current.effectiveFrom.getTime() === effectiveFrom.getTime()) {
          // Same instant (two edits in one minute): replace rather than create a zero-length interval.
          await tx.delete(configSetting).where(eq(configSetting.id, current.id));
        } else {
          await tx.update(configSetting).set({ effectiveTo: effectiveFrom }).where(eq(configSetting.id, current.id));
        }
      }
      const [nextScheduled] = await tx
        .select({ from: configSetting.effectiveFrom })
        .from(configSetting)
        .where(and(eq(configSetting.key, d.key), siteCond, gt(configSetting.effectiveFrom, effectiveFrom)))
        .orderBy(asc(configSetting.effectiveFrom))
        .limit(1);

      let inserted;
      try {
        [inserted] = await tx
          .insert(configSetting)
          .values({ organizationId: sql`app.current_tenant_id()`, siteId, key: d.key, value, effectiveFrom, effectiveTo: nextScheduled?.from ?? null, createdBy: actor?.userId ?? null, note: input.note ?? null })
          .returning();
      } catch (e) {
        if (isExclusionViolation(e)) throw new ConflictException({ code: 'CONFIG_OVERLAP', message: 'Effective range overlaps an existing one' });
        throw e;
      }

      const loosened = Boolean(d.loosensWhen?.(prevValue as never, value as never));
      await this.audit.record(tx, {
        action: effectiveFrom > now ? 'config.scheduled' : 'config.changed',
        category: 'change',
        resourceType: 'config_setting',
        resourceId: d.key,
        oldValue: { value: prevValue, source: current ? (siteId ? 'site' : 'organization') : 'default' },
        newValue: { value, effectiveFrom, siteId, note: input.note ?? null },
        metadata: { loosened, settingId: inserted!.id },
      });
      return { id: inserted!.id, effectiveFrom, loosened };
    });
  }

  /**
   * Prices, invoices and payments are stored as minor units of one currency at one number of
   * decimals (BR-014). Once any exist, a change that would make them mean something else is
   * refused; changing a stored null to the same resolved decimals is harmless and allowed.
   */
  private async assertMoneyUnchanged(tx: Tx, key: string, value: unknown, at: Date): Promise<void> {
    const r = await tx.execute<{ used: boolean }>(sql`select exists (select 1 from tariff) or exists (select 1 from invoice) as used`);
    if (!r.rows[0]?.used) return;
    const inForce = async (k: string) => {
      const [row] = await tx
        .select({ value: configSetting.value })
        .from(configSetting)
        .where(and(eq(configSetting.key, k), isNull(configSetting.siteId), lte(configSetting.effectiveFrom, at), or(isNull(configSetting.effectiveTo), gt(configSetting.effectiveTo, at))))
        .limit(1);
      return row ? row.value : configDef(k)!.default;
    };
    const currency = (await inForce('localization.currency')) as string;
    const decimals = (await inForce('localization.currency_decimals')) as number | null;
    const resolved = (c: string, dec: number | null) => `${c}:${dec ?? currencyDecimals(c)}`;
    const after = key === 'localization.currency' ? resolved(value as string, decimals) : resolved(currency, value as number | null);
    if (after !== resolved(currency, decimals)) {
      throw new ConflictException({ code: 'CONFIG_LOCKED_BY_BILLING', message: 'Prices or invoices already exist; the currency and its decimals can no longer change' });
    }
  }

  /** Cancel a change that has not taken effect yet (hpb AC-4). Re-opens the previous interval. */
  async cancelScheduled(id: string): Promise<void> {
    await this.db.withTenant(async (tx) => {
      const [row] = await tx.select().from(configSetting).where(eq(configSetting.id, id)).limit(1);
      if (!row) throw new NotFoundException({ code: 'CONFIG_NOT_FOUND' });
      if (row.effectiveFrom <= new Date()) throw new ConflictException({ code: 'CONFIG_ALREADY_EFFECTIVE', message: 'This change is already in force and cannot be cancelled; set a new value instead' });
      const siteCond = row.siteId ? eq(configSetting.siteId, row.siteId) : isNull(configSetting.siteId);
      await tx.delete(configSetting).where(eq(configSetting.id, id));
      // The row that was closed at this instant gets its end moved to whatever comes next (or open).
      const [follower] = await tx
        .select({ from: configSetting.effectiveFrom })
        .from(configSetting)
        .where(and(eq(configSetting.key, row.key), siteCond, gt(configSetting.effectiveFrom, row.effectiveFrom)))
        .orderBy(asc(configSetting.effectiveFrom))
        .limit(1);
      await tx
        .update(configSetting)
        .set({ effectiveTo: follower?.from ?? null })
        .where(and(eq(configSetting.key, row.key), siteCond, eq(configSetting.effectiveTo, row.effectiveFrom)));
      await this.audit.record(tx, { action: 'config.schedule_cancelled', category: 'change', resourceType: 'config_setting', resourceId: row.key, oldValue: { value: row.value, effectiveFrom: row.effectiveFrom, siteId: row.siteId } });
    });
  }

  private mustDef(key: string): ConfigKeyDef {
    const d = configDef(key);
    if (!d) throw new NotFoundException({ code: 'CONFIG_KEY_UNKNOWN', message: `Unknown configuration key ${key}` });
    return d;
  }

  private async assertSite(tx: Tx, siteId: string): Promise<void> {
    const [s] = await tx.select({ id: site.id }).from(site).where(eq(site.id, siteId)).limit(1);
    if (!s) throw new NotFoundException({ code: 'SITE_NOT_FOUND' });
  }
}

export { ZERO_UUID };

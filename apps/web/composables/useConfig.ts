import type { ApiError } from '~/composables/useApi';

export interface EffectiveValue {
  key: string;
  group: 'localization' | 'regulatory' | 'identifiers' | 'billing' | 'appointments' | 'pharmacy' | 'patients' | 'documents' | 'clinical';
  scope: 'organization' | 'site';
  value: unknown;
  source: 'site' | 'organization' | 'default';
  settingId: string | null;
  effectiveFrom: string | null;
  effectiveTo: string | null;
  scheduled: { id: string; value: unknown; effectiveFrom: string; createdBy: string | null; note: string | null } | null;
}

export interface HistoryRow {
  id: string;
  siteId: string | null;
  value: unknown;
  effectiveFrom: string;
  effectiveTo: string | null;
  createdAt: string;
  createdBy: string | null;
  note: string | null;
}

/** Configuration state shared by the settings screens (FR-ADM-006/017). */
export function useConfig(siteId: Ref<string | null>) {
  const query = computed(() => (siteId.value ? { siteId: siteId.value } : {}));
  const { data, refresh, status } = useApi<EffectiveValue[]>('/v1/config', { query, watch: [query] });
  const byKey = computed(() => Object.fromEntries((data.value ?? []).map((e) => [e.key, e])) as Record<string, EffectiveValue>);

  async function set(key: string, value: unknown, opts: { effectiveFrom?: Date | null; note?: string; siteScoped?: boolean } = {}): Promise<{ loosened: boolean }> {
    const r = await apiCall<{ id: string; effectiveFrom: string; loosened: boolean }>(`/v1/config/${key}`, {
      method: 'PUT',
      body: { value, siteId: opts.siteScoped ? siteId.value : null, effectiveFrom: opts.effectiveFrom ? opts.effectiveFrom.toISOString() : undefined, note: opts.note || undefined },
    });
    await refresh();
    return r;
  }

  async function cancelScheduled(id: string): Promise<void> {
    await apiCall(`/v1/config/scheduled/${id}`, { method: 'DELETE' });
    await refresh();
  }

  async function history(key: string, siteScoped = false): Promise<HistoryRow[]> {
    return apiCall<HistoryRow[]>(`/v1/config/${key}/history`, { query: siteScoped && siteId.value ? { siteId: siteId.value } : undefined });
  }

  function describeError(e: ApiError, t: (k: string, p?: Record<string, unknown>) => string): string {
    switch (e.code) {
      case 'CONFIG_INVALID': return t('config.errors.invalid');
      case 'CONFIG_UNCHANGED': return t('config.errors.unchanged');
      case 'CONFIG_PAST': return t('config.errors.past');
      case 'CONFIG_OVERLAP': return t('config.errors.overlap');
      case 'CONFIG_SCOPE': return t('config.errors.scope');
      case 'CONFIG_LOCKED_BY_BILLING': return t('config.errors.lockedByBilling');
      default: return e.message ?? t('errors.generic');
    }
  }

  return { data, byKey, refresh, status, set, cancelScheduled, history, describeError };
}

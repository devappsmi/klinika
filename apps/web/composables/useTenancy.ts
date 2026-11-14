/**
 * What kind of server this is, read once from the public sign-up config (before anyone is signed in):
 * `single` = TENANCY=single, one clinic; `needsSetup` = that clinic has not been created yet, so the
 * first person to open the app sets it up. A server that does not say (an older API) counts as
 * multi-clinic, so nothing is hidden by mistake. See utils/tenancy.ts for the routing rules.
 */
interface PublicConfig {
  tenancy?: 'multi' | 'single';
  needsSetup?: boolean;
}

export function useTenancy() {
  const state = useState('ucms.tenancy', () => ({ loaded: false, single: false, needsSetup: false }));

  async function refresh(): Promise<void> {
    try {
      const c = await apiCall<PublicConfig>('/v1/signup/config');
      state.value = { loaded: true, single: c.tenancy === 'single', needsSetup: c.needsSetup === true };
    } catch {
      // The API is not reachable: keep what we knew, and treat the server as multi-clinic until it answers.
      state.value = { ...state.value, loaded: true };
    }
  }

  return {
    loaded: computed(() => state.value.loaded),
    single: computed(() => state.value.single),
    needsSetup: computed(() => state.value.needsSetup),
    refresh,
  };
}

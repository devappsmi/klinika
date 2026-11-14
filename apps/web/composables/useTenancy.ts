/**
 * What kind of server this is, read once from the public sign-up config (before anyone is signed in):
 * `single` = TENANCY=single, one clinic; `needsSetup` = that clinic has not been created yet, so the
 * first person to open the app sets it up. A server that does not say (an older API) counts as
 * multi-clinic, so nothing is hidden by mistake. See utils/tenancy.ts for the routing rules.
 *
 * `showClinicId`: whether sign-in asks for a Clinic ID. Always on a multi-clinic server; on a single-clinic
 * one only while it holds several clinics anyway (a server switched over), or the people there could not sign in.
 */
interface PublicConfig {
  tenancy?: 'multi' | 'single';
  needsSetup?: boolean;
  clinicIdRequired?: boolean;
}

export function useTenancy() {
  const state = useState('ucms.tenancy', () => ({ loaded: false, single: false, needsSetup: false, clinicIdRequired: true }));

  async function refresh(): Promise<void> {
    try {
      const c = await apiCall<PublicConfig>('/v1/signup/config');
      const single = c.tenancy === 'single';
      state.value = { loaded: true, single, needsSetup: c.needsSetup === true, clinicIdRequired: !single || c.clinicIdRequired === true };
    } catch {
      // The API is not reachable: keep what we knew (a multi-clinic server, the safe guess) and stay "not
      // loaded", so the next navigation asks again instead of remembering the failure for the whole session.
    }
  }

  return {
    loaded: computed(() => state.value.loaded),
    single: computed(() => state.value.single),
    needsSetup: computed(() => state.value.needsSetup),
    showClinicId: computed(() => !state.value.single || state.value.clinicIdRequired),
    refresh,
  };
}

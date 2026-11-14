export interface Me {
  organizationId: string;
  userId: string;
  email: string;
  displayName: string;
  roles: string[];
  permissions: string[];
  /** Sites the user works at; null = every site of the clinic. */
  siteIds: string[] | null;
  mfaVerified: boolean;
  mustChangePassword: boolean;
  mfaEnrollmentRequired: boolean;
  breakGlassActive: boolean;
  /** A current ToS/DPA version awaits acceptance by the clinic (WS-5). */
  legalPending: boolean;
  /** 'setup' until the setup wizard is finished, then 'configured'. */
  organizationStatus: string;
  /** Features this server offers (switched off ones are hidden). */
  features?: { dataExport: boolean; mfa: boolean };
}

export interface LoginResponse {
  mfaRequired: boolean;
  mfaToken?: string;
  mustChangePassword?: boolean;
  mfaEnrollmentRequired?: boolean;
}

/**
 * Session state. The tenant is never chosen client-side: it is whatever the session
 * cookie resolves to on the server (WS-2 replaced the dev tenant picker).
 */
export function useAuth() {
  const me = useState<Me | null>('auth.me', () => null);
  const loaded = useState<boolean>('auth.loaded', () => false);

  async function refresh(): Promise<Me | null> {
    try {
      me.value = await apiCall<Me>('/v1/auth/me');
    } catch {
      me.value = null;
    }
    loaded.value = true;
    return me.value;
  }

  async function login(organizationSlug: string, email: string, password: string): Promise<LoginResponse> {
    // A single-clinic server has no Clinic ID: nothing is sent, and the API signs in to its one clinic.
    const r = await apiCall<LoginResponse>('/v1/auth/login', { method: 'POST', body: { ...(organizationSlug ? { organizationSlug } : {}), email, password } });
    if (!r.mfaRequired) await refresh();
    return r;
  }

  async function verifyMfa(mfaToken: string, input: { code?: string; recoveryCode?: string }): Promise<LoginResponse> {
    const r = await apiCall<LoginResponse>('/v1/auth/mfa/verify', { method: 'POST', body: { mfaToken, ...input } });
    await refresh();
    return r;
  }

  async function logout(): Promise<void> {
    try {
      await apiCall('/v1/auth/logout', { method: 'POST' });
    } finally {
      draftStore.clearAll(); // unsaved notes never outlive the session on a shared computer
      me.value = null;
      await navigateTo('/auth/login');
    }
  }

  function can(permission: string): boolean {
    return me.value?.permissions.includes(permission) ?? false;
  }

  /** Whether the server offers a feature (e.g. the full data export, off by default). */
  function feature(name: keyof NonNullable<Me['features']>): boolean {
    // MFA predates the flag: an older server that does not send it still has MFA on.
    return me.value?.features?.[name] ?? name === 'mfa';
  }

  function onUnauthenticated(): void {
    me.value = null;
    const route = useRoute();
    if (!isPublicPath(route.path)) void navigateTo({ path: '/auth/login', query: { next: route.fullPath } });
  }

  /**
   * Where an account in a setup state must go first (mirrors TenantScopeGuard gating):
   * forced password change, mandatory MFA, then — for whoever can accept on the clinic's
   * behalf — pending ToS/DPA. Others are not sent anywhere: the legal gate only pauses
   * administrative work, never clinical work.
   */
  function setupRedirect(): string | null {
    if (!me.value) return null;
    if (me.value.mustChangePassword) return '/auth/change-password';
    if (me.value.mfaEnrollmentRequired) return '/auth/mfa-setup';
    if (me.value.legalPending && can('legal.accept')) return '/legal/accept';
    return null;
  }

  /** The clinic is still in the setup wizard and this user is the one who can finish it. */
  const needsSetup = computed(() => me.value?.organizationStatus === 'setup' && can('organization.manage'));

  return { me, loaded, refresh, login, verifyMfa, logout, can, feature, onUnauthenticated, setupRedirect, needsSetup };
}

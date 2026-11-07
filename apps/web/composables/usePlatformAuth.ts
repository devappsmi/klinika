/** Platform staff session (separate cookie from clinic sessions). */
export interface PlatformMe {
  id: string;
  email: string;
  displayName: string;
  role: 'admin' | 'reviewer';
  mustChangePassword: boolean;
  mfaEnrollmentRequired: boolean;
  mfaVerified: boolean;
  /** Absent on an older server, which has MFA on. */
  features?: { mfa: boolean };
}

export function usePlatformAuth() {
  const me = useState<PlatformMe | null>('platform.me', () => null);
  const loaded = useState<boolean>('platform.loaded', () => false);

  async function refresh(): Promise<PlatformMe | null> {
    try {
      me.value = await apiCall<PlatformMe>('/v1/platform/auth/me');
    } catch {
      me.value = null;
    }
    loaded.value = true;
    return me.value;
  }

  /** Signed in AND past password change + MFA — may do platform work. */
  const ready = computed(() => Boolean(me.value && !me.value.mustChangePassword && !me.value.mfaEnrollmentRequired && me.value.mfaVerified));

  async function logout(): Promise<void> {
    try {
      await apiCall('/v1/platform/auth/logout', { method: 'POST' });
    } finally {
      me.value = null;
      await navigateTo('/platform/login');
    }
  }

  return { me, loaded, ready, refresh, logout };
}

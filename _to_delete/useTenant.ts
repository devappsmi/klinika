/**
 * DEV-ONLY tenant selection. With TENANT_RESOLVER=header the API reads X-Tenant-Id;
 * this composable keeps the id in the URL-independent app state so screens can be
 * exercised before WS-2 (sessions) exists. WS-2 deletes this file: the tenant then comes
 * from the authenticated session and is never chosen client-side.
 */
export function useTenant() {
  const id = useState<string>('dev-tenant-id', () => {
    try {
      return typeof localStorage !== 'undefined' ? localStorage.getItem('ucms.dev.tenantId') ?? '' : '';
    } catch {
      return '';
    }
  });
  watch(id, (v) => {
    try {
      localStorage.setItem('ucms.dev.tenantId', v);
    } catch {
      /* storage unavailable (private mode) — state still works in-memory */
    }
  });
  return { id };
}

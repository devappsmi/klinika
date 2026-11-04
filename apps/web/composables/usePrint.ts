/** Shared bits of the printed documents (prescription, visit summary). */
export interface ClinicIdentity {
  name: string;
  legalName: string | null;
  address: Record<string, string | null> | null;
  phone: string | null;
  email: string | null;
  facilityIdentifier: string | null;
  facilityIdentifierLabel: string | null;
}

export function addressLine(a: Record<string, string | null> | null | undefined): string {
  if (!a) return '';
  return ['line1', 'line2', 'city', 'region', 'postalCode', 'country'].map((k) => a[k]).filter(Boolean).join(', ');
}

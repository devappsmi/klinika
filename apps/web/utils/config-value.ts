/**
 * A configuration value as text for the settings screens: an embedded image (a letterhead
 * logo, FR-ADM-011) is named rather than dumped, and a long value is cut to `max` characters.
 */
export function configValueText(v: unknown, max = 240): string {
  const s = typeof v === 'object' && v !== null ? JSON.stringify(v, (_k, x: unknown) => (typeof x === 'string' && x.startsWith('data:image/') ? '[image]' : x)) : String(v);
  return s.length > max ? `${s.slice(0, max - 1)}…` : s;
}

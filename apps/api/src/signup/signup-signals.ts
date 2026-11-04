import { isIP } from 'node:net';

/**
 * Pure helpers for sign-up abuse signals (ticket hpm). No I/O — unit-testable.
 */

export function emailDomain(email: string): string {
  return email.slice(email.lastIndexOf('@') + 1).toLowerCase();
}

/**
 * Local part reduced to what a script typically varies: lower-cased, "+tag" dropped,
 * dots/underscores/hyphens dropped, digits dropped. klinik.sehat+1@x, klinik_sehat2@x and
 * klinik-sehat03@x all become "kliniksehat". A local part that is ONLY digits keeps its
 * digits (otherwise every numeric address would collide).
 */
export function emailSkeleton(email: string): string {
  const local = email.slice(0, email.lastIndexOf('@')).toLowerCase().split('+')[0] ?? '';
  const stripped = local.replace(/[._-]/g, '');
  const noDigits = stripped.replace(/\d+/g, '');
  return (noDigits.length >= 2 ? noDigits : stripped).slice(0, 64);
}

/** /24 for IPv4, /48 for IPv6 (IPv4-mapped IPv6 is treated as IPv4). Undefined when unparseable. */
export function networkPrefix(ip: string | undefined): string | undefined {
  if (!ip) return undefined;
  let addr = ip.trim();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(addr);
  if (mapped) addr = mapped[1]!;
  const kind = isIP(addr);
  if (kind === 4) {
    const [a, b, c] = addr.split('.');
    return `${a}.${b}.${c}.0/24`;
  }
  if (kind === 6) {
    const groups = expandIpv6(addr);
    return `${groups.slice(0, 3).join(':')}::/48`;
  }
  return undefined;
}

function expandIpv6(addr: string): string[] {
  const [head, tail] = addr.split('::');
  const h = head ? head.split(':') : [];
  const t = tail !== undefined && tail !== '' ? tail.split(':') : [];
  const fill = addr.includes('::') ? Array(8 - h.length - t.length).fill('0') : [];
  return [...h, ...fill, ...t].map((g) => g.toLowerCase().replace(/^0+(?=.)/, ''));
}

/** Domain or any parent domain in the list (sub.mailinator.com matches mailinator.com). */
export function matchesDisposable(domain: string, list: ReadonlySet<string>): boolean {
  const parts = domain.toLowerCase().split('.');
  for (let i = 0; i < parts.length - 1; i++) if (list.has(parts.slice(i).join('.'))) return true;
  return false;
}

/** Candidate domains to look up for `domain` (itself and its parents, excluding the TLD). */
export function domainCandidates(domain: string): string[] {
  const parts = domain.toLowerCase().split('.');
  const out: string[] = [];
  for (let i = 0; i < parts.length - 1; i++) out.push(parts.slice(i).join('.'));
  return out;
}

/** Clinic name → URL-safe slug base ("Klinik Bunda Sehat" → "klinik-bunda-sehat"). */
export function slugBase(name: string): string {
  const ascii = name.normalize('NFKD').replace(/[̀-ͯ]/g, '');
  const s = ascii.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40).replace(/-+$/g, '');
  return s.length >= 2 ? s : 'clinic';
}

/** previously_rejected: a reviewer rejected this address before (only checked when sign-up skips the e-mail). */
export type RiskFlag = 'similar_email' | 'network_burst' | 'shared_fingerprint' | 'manual_review_all' | 'previously_rejected';

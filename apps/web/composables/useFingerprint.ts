/**
 * Coarse, privacy-light device hash sent with sign-up as an ADVISORY abuse signal (hpm AC-2):
 * user agent, languages, time zone, screen size, CPU count. No canvas/audio tricks, nothing
 * stored client-side. Several sign-ups from one device in a day → held for human review.
 */
export async function deviceFingerprint(): Promise<string | undefined> {
  try {
    const parts = [
      navigator.userAgent,
      (navigator.languages ?? []).join(','),
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      `${screen.width}x${screen.height}x${screen.colorDepth}`,
      String(navigator.hardwareConcurrency ?? ''),
    ].join('|');
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(parts));
    return [...new Uint8Array(digest)].slice(0, 16).map((b) => b.toString(16).padStart(2, '0')).join('');
  } catch {
    return undefined;
  }
}

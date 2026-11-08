import { afterEach, describe, expect, it, vi } from 'vitest';
import { newRequestId } from '../composables/usePharmacy';

/**
 * The pharmacy screens create a request id (a UUID: the API validates it) as soon as they are
 * built. On the development server, which is plain HTTP by IP, `crypto.randomUUID` does not exist
 * (secure contexts only), and calling it used to leave the prescription screen blank.
 */
const UUID_V4 = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

describe('newRequestId', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('uses crypto.randomUUID when the browser has it', () => {
    vi.stubGlobal('crypto', { randomUUID: () => '11111111-2222-4333-8444-555555555555', getRandomValues: () => { throw new Error('not needed'); } });
    expect(newRequestId()).toBe('11111111-2222-4333-8444-555555555555');
  });

  it('still returns a valid UUID v4 in an insecure context, where randomUUID is missing', () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
    for (let i = 0; i < 50; i++) expect(newRequestId()).toMatch(UUID_V4);
  });

  it('sets the version and variant bits whatever the random bytes are', () => {
    for (const fill of [0x00, 0xff]) {
      vi.stubGlobal('crypto', { getRandomValues: (a: Uint8Array) => a.fill(fill) });
      expect(newRequestId()).toMatch(UUID_V4);
    }
  });

  it('does not repeat (two submissions never share an id)', () => {
    vi.stubGlobal('crypto', { getRandomValues: globalThis.crypto.getRandomValues.bind(globalThis.crypto) });
    expect(new Set(Array.from({ length: 2000 }, () => newRequestId())).size).toBe(2000);
  });
});

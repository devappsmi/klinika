import { describe, expect, it } from 'vitest';
import { TenantContext, TenantContextMissingError, isUuid } from './tenant-context.js';

describe('TenantContext', () => {
  const ctx = new TenantContext();
  const id = '0f3a1b2c-4d5e-4f60-8a9b-0c1d2e3f4a5b';

  it('has no default tenant', () => {
    expect(ctx.current()).toBeUndefined();
    expect(() => ctx.require()).toThrow(TenantContextMissingError);
  });

  it('propagates through async calls inside run()', async () => {
    const seen = await ctx.run({ tenantId: id, source: 'test' }, async () => {
      await new Promise((r) => setTimeout(r, 1));
      return ctx.require().tenantId;
    });
    expect(seen).toBe(id);
    expect(ctx.current()).toBeUndefined();
  });

  it('refuses a non-UUID tenant id', () => {
    expect(() => ctx.run({ tenantId: '1 OR 1=1', source: 'test' }, () => 0)).toThrow(TenantContextMissingError);
  });

  it('isUuid accepts v4/v7 and rejects garbage', () => {
    expect(isUuid(id)).toBe(true);
    expect(isUuid('019a1b2c-4d5e-7f60-8a9b-0c1d2e3f4a5b')).toBe(true);
    expect(isUuid('')).toBe(false);
    expect(isUuid('not-a-uuid')).toBe(false);
    expect(isUuid(42)).toBe(false);
  });
});

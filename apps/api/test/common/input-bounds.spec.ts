import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PayloadTooLargeException } from '@nestjs/common';
import { z } from 'zod';
import { assertInputBounds, clientIssues, INPUT_LIMITS } from '../../src/common/input-bounds.js';
import { getHarness, type Harness } from '../support/app.js';

/**
 * Structural request limits (hnv supply-chain follow-up). zod keeps validating — and recording
 * one issue per element — after an array's `.max()` already failed (GHSA-mrhx-c7xc-m3w5), so a
 * single hostile body could cost hundreds of MiB. These limits run before every schema.
 */
describe('input bounds before validation', () => {
  describe('assertInputBounds', () => {
    const rejects = (v: unknown) => {
      try {
        assertInputBounds(v);
      } catch (e) {
        expect(e).toBeInstanceOf(PayloadTooLargeException);
        return (e as PayloadTooLargeException).getResponse() as { code: string; path?: string };
      }
      throw new Error('expected a rejection');
    };

    it('accepts the largest legitimate list and ordinary bodies', () => {
      expect(() => assertInputBounds({ domains: Array(INPUT_LIMITS.maxArrayItems).fill('a.example') })).not.toThrow();
      expect(() => assertInputBounds({ a: 1, b: 'x', c: null, d: { e: [1, 2, { f: [3] }] } })).not.toThrow();
      expect(() => assertInputBounds(undefined)).not.toThrow();
    });

    it('rejects one list over the item limit and names where', () => {
      expect(rejects({ outer: { list: Array(INPUT_LIMITS.maxArrayItems + 1).fill(1) } })).toMatchObject({ code: 'INPUT_TOO_LARGE', path: 'outer.list' });
    });

    it('rejects many lists that are each small but large in total', () => {
      const body = Object.fromEntries(Array.from({ length: 5 }, (_, i) => [`k${i}`, Array(INPUT_LIMITS.maxArrayItems).fill(1)]));
      expect(rejects(body).code).toBe('INPUT_TOO_LARGE');
    });

    it('rejects deep nesting', () => {
      let deep: unknown = 1;
      for (let i = 0; i < INPUT_LIMITS.maxDepth + 2; i++) deep = { n: deep };
      expect(rejects(deep).code).toBe('INPUT_TOO_LARGE');
    });

    it('caps the issues an error response can carry', () => {
      const r = z.array(z.literal('x')).safeParse(Array(500).fill('y'));
      expect(r.success).toBe(false);
      const out = clientIssues(r.error!);
      expect(out.issues).toHaveLength(INPUT_LIMITS.maxReportedIssues);
      expect(out).toMatchObject({ issuesTruncated: 500 - INPUT_LIMITS.maxReportedIssues });
    });
  });

  describe('over HTTP', () => {
    let h: Harness;
    beforeAll(async () => {
      h = await getHarness();
    });
    afterAll(async () => h.close());

    it('a hostile array on an authenticated route is refused fast, before the schema runs', async () => {
      const t = Date.now();
      const res = await h.as(h.tenantA.admin, { method: 'PUT', url: '/v1/config/regulatory.required_patient_fields', payload: { value: Array(300_000).fill(1) } });
      expect(res.statusCode).toBe(413);
      expect(res.json()).toMatchObject({ code: 'INPUT_TOO_LARGE', path: 'value' });
      expect(Date.now() - t).toBeLessThan(1_000);
    });

    it('the same on a public route (no session needed to send it)', async () => {
      const res = await h.app.inject({ method: 'POST', url: '/v1/auth/login', headers: { 'x-requested-with': 'UCMS', 'x-forwarded-for': '10.77.0.1' }, payload: { email: Array(100_000).fill('a'), password: 'x' } });
      expect(res.statusCode).toBe(413);
      expect(res.json().code).toBe('INPUT_TOO_LARGE');
    });

    it('a merely invalid list still gets a validation error, with a capped issue list', async () => {
      const res = await h.as(h.tenantA.admin, { method: 'PUT', url: '/v1/config/regulatory.required_patient_fields', payload: { value: Array(600).fill('shoe_size') } });
      expect(res.statusCode).toBe(400);
      const body = res.json() as { code: string; issues: unknown[]; issuesTruncated?: number };
      expect(body.code).toBe('CONFIG_INVALID');
      expect(body.issues).toHaveLength(INPUT_LIMITS.maxReportedIssues);
      expect(body.issuesTruncated).toBeGreaterThan(500);
    });
  });
});

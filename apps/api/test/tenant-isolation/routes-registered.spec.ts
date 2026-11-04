import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants.js';
import { RequestMethod } from '@nestjs/common';
import { ModulesContainer } from '@nestjs/core';
import { afterAll, describe, expect, it } from 'vitest';
import { ROUTE_PERMISSION_KEY } from '../../src/authz/require-permission.decorator.js';
import { ROUTE_SCOPE_KEY } from '../../src/tenant/scope.decorator.js';
import { PLATFORM_ACCESS_KEY } from '../../src/platform/platform-access.js';
import { getHarness } from '../support/app.js';
import { ENDPOINTS } from './registry.js';

/**
 * FR-CLD-003 + BR-003 (ticket hp0 AC-2): an endpoint that is not registered in the harness,
 * or a tenant endpoint without a permission declaration, fails the build.
 */
describe('endpoint registry (FR-CLD-003)', () => {
  afterAll(async () => (await getHarness()).close());

  it('every registered Fastify route appears in test/tenant-isolation/registry.ts', async () => {
    const { routes } = await getHarness();
    const known = new Set(ENDPOINTS.map((e) => `${e.method} ${e.url}`));
    const actual = routes.map((r) => `${r.method} ${r.url}`);
    const missing = actual.filter((r) => !known.has(r));
    expect(missing, `Routes missing from the two-tenant registry:\n  ${missing.join('\n  ')}\nAdd them to registry.ts with an explicit scope and permission.`).toEqual([]);
  });

  it('every registry entry corresponds to a real route (no stale entries)', async () => {
    const { routes } = await getHarness();
    const actual = new Set(routes.map((r) => `${r.method} ${r.url}`));
    const stale = ENDPOINTS.map((e) => `${e.method} ${e.url}`).filter((k) => !actual.has(k));
    expect(stale).toEqual([]);
  });

  it('every tenant-scoped entry declares a permission and (unless sweep:false) a request builder', () => {
    const bad = ENDPOINTS.filter((e) => e.scope === 'tenant' && (e.permission === undefined || (e.sweep !== false && !e.request))).map((e) => `${e.method} ${e.url}`);
    expect(bad).toEqual([]);
  });

  it('every tenant-scoped controller handler carries @RequirePermission / @AuthenticatedOnly metadata (BR-003)', async () => {
    const { app } = await getHarness();
    const modules = app.get(ModulesContainer);
    const undeclared: string[] = [];
    const mismatched: string[] = [];
    const byRoute = new Map(ENDPOINTS.map((e) => [`${e.method} ${e.url}`, e]));

    for (const mod of modules.values()) {
      for (const wrapper of mod.controllers.values()) {
        const ctor = wrapper.metatype as (new () => unknown) | undefined;
        if (!ctor) continue;
        const proto = ctor.prototype as Record<string, unknown>;
        const classPath = String(Reflect.getMetadata(PATH_METADATA, ctor) ?? '');
        const classScope = Reflect.getMetadata(ROUTE_SCOPE_KEY, ctor) as string | undefined;
        for (const name of Object.getOwnPropertyNames(proto)) {
          const fn = proto[name];
          if (typeof fn !== 'function' || name === 'constructor') continue;
          const methodIdx = Reflect.getMetadata(METHOD_METADATA, fn) as number | undefined;
          if (methodIdx === undefined) continue;
          const scope = (Reflect.getMetadata(ROUTE_SCOPE_KEY, fn) as string | undefined) ?? classScope ?? 'tenant';
          const route = `${RequestMethod[methodIdx]} ${joinPath(classPath, String(Reflect.getMetadata(PATH_METADATA, fn) ?? ''))}`;
          if (scope === 'platform') {
            // Platform routes: the registry's declared caller must equal the decorator (no silent widening).
            const declared = (Reflect.getMetadata(PLATFORM_ACCESS_KEY, fn) as object | undefined) ?? {};
            const entry = byRoute.get(route);
            if (entry && JSON.stringify(sortKeys(entry.platform ?? {})) !== JSON.stringify(sortKeys(declared))) mismatched.push(`${route}: registry ${JSON.stringify(entry.platform ?? {})} ≠ @PlatformAccess ${JSON.stringify(declared)}`);
            continue;
          }
          if (scope !== 'tenant') continue;
          const perm = Reflect.getMetadata(ROUTE_PERMISSION_KEY, fn) as string[] | undefined;
          if (perm === undefined) undeclared.push(`${ctor.name}.${name} (${route})`);
          // Registry must agree with the code.
          const spec = byRoute.get(route);
          if (spec && perm !== undefined) {
            const expected = spec.permission === 'authenticated' ? [] : (spec.permission ?? []);
            if (JSON.stringify([...perm].sort()) !== JSON.stringify([...expected].sort())) mismatched.push(`${route}: code=${JSON.stringify(perm)} registry=${JSON.stringify(expected)}`);
          }
        }
      }
    }
    expect(undeclared, `Tenant handlers without a permission declaration:\n  ${undeclared.join('\n  ')}`).toEqual([]);
    expect(mismatched, `Registry disagrees with @RequirePermission:\n  ${mismatched.join('\n  ')}`).toEqual([]);
  });
});

function joinPath(a: string, b: string): string {
  const p = `/${[a, b].map((s) => s.replace(/^\/+|\/+$/g, '')).filter(Boolean).join('/')}`;
  return p === '' ? '/' : p;
}

function sortKeys(o: object): Record<string, unknown> {
  return Object.fromEntries(Object.entries(o).sort(([a], [b]) => a.localeCompare(b)));
}

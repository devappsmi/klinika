import 'reflect-metadata';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import helmet from '@fastify/helmet';
import cookie from '@fastify/cookie';
import { Logger } from 'nestjs-pino';
import { AppModule } from './app.module.js';
import { dataExportEnabled, getEnv, singleTenant } from './config/env.js';
import { MAX_FILE_BYTES } from './imports/import-specs.js';

export interface RegisteredRoute {
  method: string;
  url: string;
}

export interface CreatedApp {
  app: NestFastifyApplication;
  /** Every route Fastify registered — consumed by the two-tenant harness (FR-CLD-003). */
  routes: RegisteredRoute[];
}

/**
 * Builds the application without listening. Shared by main.ts and the test harness so
 * tests exercise the exact hook/guard/filter chain that runs in production.
 */
export async function createApp(): Promise<CreatedApp> {
  const env = getEnv();
  const adapter = new FastifyAdapter({
    logger: false,
    trustProxy: true,
    requestIdHeader: 'x-request-id',
    genReqId: () => crypto.randomUUID(),
  });

  // A file sent as the body itself (master data import, FR-ADM-016): read as bytes, with its own
  // size limit — every other route keeps Fastify's 1 MB JSON limit.
  adapter.getInstance().addContentTypeParser('application/octet-stream', { parseAs: 'buffer', bodyLimit: MAX_FILE_BYTES + 64 * 1024 }, (_req, body, done) => done(null, body));

  // A feature switched off answers 404 before anything else runs (sign-in, permissions,
  // validation), as if its routes did not exist. Read per request: an operator's change of
  // DATA_EXPORT or TENANCY applies at the next restart; tests flip them with resetEnvCache().
  //
  // Both the raw URL and the route Fastify matched are checked: the router decodes percent-escapes
  // (/v1/%70latform/... reaches the platform routes), so the raw URL alone is not enough.
  const under = (prefix: string, req: { url: string; routeOptions?: { url?: string } }) => {
    const hit = (u: string) => u === prefix || u.startsWith(`${prefix}/`) || u.startsWith(`${prefix}?`);
    return hit(req.url) || hit(req.routeOptions?.url ?? '');
  };
  adapter.getInstance().addHook('onRequest', (req, reply, done) => {
    if (under('/v1/data-export', req) && !dataExportEnabled()) {
      void reply.code(404).send({ code: 'FEATURE_OFF', message: 'Full data export is not offered on this server' });
      return;
    }
    // A single-clinic server (TENANCY=single) has no platform to run: staff, sign-up review and clinic
    // lifecycle belong to a multi-clinic server, so the whole console answers 404 as if it did not exist.
    if (under('/v1/platform', req) && singleTenant()) {
      void reply.code(404).send({ code: 'FEATURE_OFF', message: 'The platform console is not offered on a single-clinic server' });
      return;
    }
    done();
  });

  const routes: RegisteredRoute[] = [];
  adapter.getInstance().addHook('onRoute', (route: { method: string | string[]; url: string }) => {
    const methods = Array.isArray(route.method) ? route.method : [route.method];
    for (const method of methods) if (method !== 'HEAD' && method !== 'OPTIONS') routes.push({ method, url: route.url });
  });

  const app = await NestFactory.create<NestFastifyApplication>(AppModule, adapter, { bufferLogs: true });
  app.useLogger(app.get(Logger));
  app.enableShutdownHooks();

  await app.register(helmet, { contentSecurityPolicy: false });
  await app.register(cookie);
  app.enableCors({ origin: env.WEB_ORIGIN, credentials: true, methods: ['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'], allowedHeaders: ['content-type', 'x-requested-with', 'x-platform-key'], exposedHeaders: ['x-next-cursor', 'x-range-from', 'x-range-to', 'x-export-rows', 'x-export-truncated', 'content-disposition', 'retry-after'] });

  await app.init();
  return { app, routes };
}

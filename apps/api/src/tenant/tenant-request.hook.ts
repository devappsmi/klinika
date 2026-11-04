import { Inject, Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { HttpAdapterHost } from '@nestjs/core';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { SessionService } from '../auth/session.service.js';
import { getEnv } from '../config/env.js';
import { TenantContext } from './tenant-context.js';

/**
 * Establishes tenant context for each request from the session cookie (FR-CLD-002, WS-2).
 * Registered as a Fastify onRequest hook so the context exists before any Nest guard,
 * interceptor or handler runs.
 *
 * The tenant is whatever the session row says — the client never names it. A request with
 * no (valid) cookie simply runs without context, and TenantScopeGuard refuses it on every
 * tenant-scoped route. The cookie is cleared when it no longer resolves, so a stale browser
 * does not keep retrying a dead session.
 */
@Injectable()
export class TenantRequestHook implements OnModuleInit {
  private readonly log = new Logger('tenant');

  constructor(
    @Inject(HttpAdapterHost) private readonly adapterHost: HttpAdapterHost,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(SessionService) private readonly sessions: SessionService,
  ) {}

  onModuleInit(): void {
    const fastify = this.adapterHost.httpAdapter.getInstance<FastifyInstance>();
    const cookieName = getEnv().SESSION_COOKIE_NAME;

    fastify.addHook('onRequest', (req: FastifyRequest, reply: FastifyReply, done: (err?: Error) => void) => {
      const token = (req as FastifyRequest & { cookies?: Record<string, string | undefined> }).cookies?.[cookieName];
      if (!token) {
        done();
        return;
      }
      this.sessions
        .resolve(token)
        .then((resolved) => {
          if (!resolved) {
            void reply.clearCookie(cookieName, { path: '/' });
            done();
            return;
          }
          this.ctx.run({ tenantId: resolved.tenantId, source: 'session', requestId: String(req.id), ip: req.ip, principal: resolved.principal }, () => done());
        })
        .catch((err: Error) => {
          this.log.error({ event: 'session.resolve_failed', requestId: req.id }, err.message);
          done(err);
        });
    });
  }
}

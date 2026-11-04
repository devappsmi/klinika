import { ArgumentsHost, Catch, ExceptionFilter, Logger } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { TenantContextMissingError } from './tenant-context.js';

/**
 * A TenantContextMissingError thrown deep in a service (TenantDb.withTenant on a code
 * path that bypassed the guard) is a bug AND a security event. Surface it as 403 with
 * a stable code and log it; never let it degrade to a generic 500 nobody looks at.
 */
@Catch(TenantContextMissingError)
export class TenantErrorFilter implements ExceptionFilter {
  private readonly log = new Logger('tenant');

  catch(exception: TenantContextMissingError, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<FastifyRequest>();
    const reply = http.getResponse<FastifyReply>();
    this.log.error({ event: 'tenant.context_missing_deep', requestId: req.id, method: req.method, path: req.url }, exception.message);
    void reply.code(403).send({ code: 'TENANT_CONTEXT_MISSING', message: 'Tenant context is required' });
  }
}

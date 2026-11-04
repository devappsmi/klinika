import { Body, Controller, Get, Header, HttpCode, Inject, Param, Post, Query, Req, Res } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { AuthenticatedOnly, RequirePermission } from '../authz/require-permission.decorator.js';
import { AllowPendingLegal } from '../tenant/allow-pending-legal.decorator.js';
import { PlatformScope, Public } from '../tenant/scope.decorator.js';
import { CurrentPlatformActor, PlatformAccess, type PlatformActor } from '../platform/platform-access.js';
import { AcceptLegalSchema, LocaleQuerySchema, PublishLegalSchema, type AcceptLegalDto, type PublishLegalDto } from './legal.dto.js';
import { LegalService, acceptancesToCsv } from './legal.service.js';

const metaOf = (req: FastifyRequest) => ({ ip: req.ip, userAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined, requestId: String(req.id) });

/** Public: anyone deciding whether to sign up can read the terms first. */
@Controller('v1/legal')
export class LegalPublicController {
  constructor(@Inject(LegalService) private readonly legal: LegalService) {}

  @Public()
  @Get('current')
  current(@Query(new ZodValidationPipe(LocaleQuerySchema)) q: { locale: string }) {
    return this.legal.current(q.locale);
  }

  @Public()
  @Get('documents/:id')
  document(@Param('id', new ZodValidationPipe(z.string().uuid())) id: string, @Query(new ZodValidationPipe(LocaleQuerySchema)) q: { locale: string }) {
    return this.legal.document(id, q.locale);
  }
}

/** Tenant: the organization's acceptance state and history. */
@Controller('v1/legal')
export class LegalController {
  constructor(@Inject(LegalService) private readonly legal: LegalService) {}

  @Get('status')
  @AuthenticatedOnly()
  status(@Query(new ZodValidationPipe(LocaleQuerySchema)) q: { locale: string }) {
    return this.legal.status(q.locale);
  }

  @Post('accept')
  @HttpCode(200)
  @RequirePermission('legal.accept')
  @AllowPendingLegal()
  accept(@Body(new ZodValidationPipe(AcceptLegalSchema)) dto: AcceptLegalDto, @Req() req: FastifyRequest) {
    return this.legal.accept(dto, metaOf(req));
  }

  /** JSON by default; `?format=csv` downloads the history (hpj AC-5). */
  @Get('acceptances')
  @RequirePermission('legal.read')
  @AllowPendingLegal()
  async acceptances(@Query(new ZodValidationPipe(z.object({ format: z.enum(['json', 'csv']).default('json') }))) q: { format: 'json' | 'csv' }, @Res({ passthrough: true }) reply: FastifyReply) {
    const rows = await this.legal.acceptances();
    if (q.format === 'csv') {
      void reply.header('content-type', 'text/csv; charset=utf-8').header('content-disposition', 'attachment; filename="legal-acceptances.csv"');
      return acceptancesToCsv(rows as unknown as Record<string, unknown>[]);
    }
    return rows;
  }
}

/** Platform: publishing a new version is a Syntechmi act, never a tenant one. */
@Controller('v1/platform/legal-documents')
export class PlatformLegalController {
  constructor(@Inject(LegalService) private readonly legal: LegalService) {}

  @PlatformScope()
  @Get()
  list() {
    return this.legal.listAll();
  }

  /** A legal act: a named platform ADMIN, never the shared key. */
  @PlatformScope()
  @PlatformAccess({ staffOnly: true, role: 'admin' })
  @Post()
  @HttpCode(201)
  @Header('cache-control', 'no-store')
  publish(@Body(new ZodValidationPipe(PublishLegalSchema)) dto: PublishLegalDto, @Req() req: FastifyRequest, @CurrentPlatformActor() actor: PlatformActor) {
    return this.legal.publish(dto, metaOf(req), actor);
  }
}

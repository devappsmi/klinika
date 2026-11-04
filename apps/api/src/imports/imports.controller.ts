import { BadRequestException, Body, Controller, Get, HttpCode, Inject, Param, Post, Query, Res } from '@nestjs/common';
import type { FastifyReply } from 'fastify';
import { z } from 'zod';
import { RequirePermission } from '../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../common/zod-validation.pipe.js';
import { IMPORT_ENTITIES, TEMPLATE_ONLY, type ImportEntity } from './import-specs.js';
import { ImportsService } from './imports.service.js';

/** Anyone who can import something; each file kind then needs its own permissions (NEEDS). */
const IMPORTERS = ['config.manage', 'users.manage', 'pharmacy.catalog'] as const;
const Entity = new ZodValidationPipe(z.enum(IMPORT_ENTITIES));
const TemplateEntity = new ZodValidationPipe(z.enum([...IMPORT_ENTITIES, ...TEMPLATE_ONLY]));
/** The file's own name, without any folder a browser may add. */
const FileName = z.string().trim().min(1).max(255).transform((n) => n.split(/[\\/]/).pop()!.trim() || 'file');
const CheckQuery = z.object({ fileName: FileName });
const CommitQuery = z.object({ fileName: FileName, sha256: z.string().regex(/^[0-9a-f]{64}$/), acceptWarnings: z.enum(['true', 'false']).default('false') });

/** The file is the request body itself (application/octet-stream), not JSON. */
function fileOf(body: unknown): Buffer {
  if (!Buffer.isBuffer(body)) throw new BadRequestException({ code: 'FILE_EXPECTED', message: 'Send the file as the request body with content-type application/octet-stream' });
  return body;
}

@Controller('v1/imports')
export class ImportsController {
  constructor(@Inject(ImportsService) private readonly svc: ImportsService) {}

  @Get()
  @RequirePermission(...IMPORTERS)
  overview() {
    return this.svc.overview();
  }

  @Get(':entity/template')
  @RequirePermission(...IMPORTERS)
  async template(@Param('entity', TemplateEntity) entity: ImportEntity | 'code_sets', @Query(new ZodValidationPipe(z.object({ format: z.enum(['csv', 'xlsx']).default('xlsx') }))) q: { format: 'csv' | 'xlsx' }, @Res({ passthrough: true }) reply: FastifyReply) {
    const t = await this.svc.template(entity, q.format);
    void reply.header('content-type', t.contentType).header('content-disposition', `attachment; filename="${t.fileName}"`).header('cache-control', 'no-store');
    return t.body;
  }

  /** Dry run: the report of errors and warnings; nothing is written. */
  @Post(':entity/check')
  @HttpCode(200)
  @RequirePermission(...IMPORTERS)
  check(@Param('entity', Entity) entity: ImportEntity, @Query(new ZodValidationPipe(CheckQuery)) q: z.infer<typeof CheckQuery>, @Body() body: unknown) {
    return this.svc.validate(entity, q.fileName, fileOf(body));
  }

  /** All or nothing, for the file that was checked (same SHA-256), warnings accepted. */
  @Post(':entity')
  @HttpCode(201)
  @RequirePermission(...IMPORTERS)
  commit(@Param('entity', Entity) entity: ImportEntity, @Query(new ZodValidationPipe(CommitQuery)) q: z.infer<typeof CommitQuery>, @Body() body: unknown) {
    return this.svc.commit(entity, q.fileName, fileOf(body), { sha256: q.sha256, acceptWarnings: q.acceptWarnings === 'true' });
  }
}

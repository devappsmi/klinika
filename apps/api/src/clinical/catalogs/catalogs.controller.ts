import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { CatalogsService, CodeBatchSchema, CodeSystemSchema, MedicationSchema, UpdateMedicationSchema } from './catalogs.service.js';

const Id = new ZodValidationPipe(z.string().uuid());
const Kind = z.enum(['diagnosis', 'procedure']);

@Controller('v1/medications')
export class MedicationsController {
  constructor(@Inject(CatalogsService) private readonly svc: CatalogsService) {}

  @Get()
  @RequirePermission('prescriptions.create', 'pharmacy.read', 'pharmacy.catalog')
  list(@Query(new ZodValidationPipe(z.object({ q: z.string().trim().max(100).optional(), all: z.enum(['true', 'false']).default('false'), limit: z.coerce.number().int().min(1).max(200).default(50) }))) q: { q?: string; all: 'true' | 'false'; limit: number }) {
    return this.svc.listMedications(q.q || undefined, q.all === 'true', q.limit);
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('pharmacy.catalog')
  create(@Body(new ZodValidationPipe(MedicationSchema)) dto: z.infer<typeof MedicationSchema>) {
    return this.svc.createMedication(dto);
  }

  @Patch(':id')
  @RequirePermission('pharmacy.catalog')
  update(@Param('id', Id) id: string, @Body(new ZodValidationPipe(UpdateMedicationSchema)) dto: z.infer<typeof UpdateMedicationSchema>) {
    return this.svc.updateMedication(id, dto);
  }
}

@Controller('v1/code-systems')
export class CodeSystemsController {
  constructor(@Inject(CatalogsService) private readonly svc: CatalogsService) {}

  @Get()
  @RequirePermission('config.manage', 'clinical.read', 'clinical.write')
  list() {
    return this.svc.listCodeSystems();
  }

  /** The sets bundled with UCMS; which ones the clinic codes with is configuration clinical.bundled_code_sets. */
  @Get('bundled')
  @RequirePermission('config.manage', 'clinical.read', 'clinical.write')
  bundled() {
    return this.svc.listBundledCodeSystems();
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('config.manage')
  create(@Body(new ZodValidationPipe(CodeSystemSchema)) dto: z.infer<typeof CodeSystemSchema>) {
    return this.svc.createCodeSystem(dto);
  }

  @Post(':id/codes')
  @HttpCode(200)
  @RequirePermission('config.manage')
  importCodes(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CodeBatchSchema)) dto: z.infer<typeof CodeBatchSchema>) {
    return this.svc.importCodes(id, dto.rows);
  }

  @Patch(':id')
  @RequirePermission('config.manage')
  update(@Param('id', Id) id: string, @Body(new ZodValidationPipe(z.object({ active: z.boolean() }))) dto: { active: boolean }) {
    return this.svc.setCodeSystemActive(id, dto.active);
  }
}

@Controller('v1/codes')
export class CodesController {
  constructor(@Inject(CatalogsService) private readonly svc: CatalogsService) {}

  @Get()
  @RequirePermission('clinical.read', 'clinical.write')
  search(@Query(new ZodValidationPipe(z.object({ kind: Kind, q: z.string().trim().min(1).max(100), limit: z.coerce.number().int().min(1).max(50).default(20) }))) q: { kind: 'diagnosis' | 'procedure'; q: string; limit: number }) {
    return this.svc.searchCodes(q.kind, q.q, q.limit);
  }

  @Get('favourites')
  @RequirePermission('clinical.write')
  favourites(@Query(new ZodValidationPipe(z.object({ kind: Kind }))) q: { kind: 'diagnosis' | 'procedure' }) {
    return this.svc.favourites(q.kind);
  }

  @Put('favourites/:codeId')
  @RequirePermission('clinical.write')
  addFavourite(@Param('codeId', Id) codeId: string) {
    return this.svc.setFavourite(codeId, true);
  }

  @Delete('favourites/:codeId')
  @RequirePermission('clinical.write')
  removeFavourite(@Param('codeId', Id) codeId: string) {
    return this.svc.setFavourite(codeId, false);
  }
}

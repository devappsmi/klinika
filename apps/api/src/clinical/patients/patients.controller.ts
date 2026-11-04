import { Body, Controller, Get, HttpCode, Inject, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import {
  AllergySchema,
  AllergyStatusSchema,
  CreatePatientSchema,
  DuplicateCheckSchema,
  HistorySchema,
  ReplaceIdentifiersSchema,
  SearchSchema,
  UpdateAllergySchema,
  UpdateHistorySchema,
  UpdatePatientSchema,
  type CreatePatientDto,
  type DuplicateCheckDto,
  type UpdatePatientDto,
} from './patients.dto.js';
import { PatientsService } from './patients.service.js';

const Id = new ZodValidationPipe(z.string().uuid());

/**
 * Patient register. Permissions follow the BRD RBAC matrix (§3.1): registration registers
 * and edits demographics; clinical content (allergies, history) is written by clinicians
 * and read by clinicians + pharmacy; every read of a record is logged (G-6).
 */
@Controller('v1/patients')
export class PatientsController {
  constructor(@Inject(PatientsService) private readonly svc: PatientsService) {}

  @Get()
  @RequirePermission('patients.read', 'patients.read_limited')
  search(@Query(new ZodValidationPipe(SearchSchema)) q: z.infer<typeof SearchSchema>) {
    return this.svc.search(q.q, q.limit);
  }

  @Get('rules')
  @RequirePermission('patients.write', 'patients.read')
  rules() {
    return this.svc.registrationRules();
  }

  @Post('duplicates')
  @HttpCode(200)
  @RequirePermission('patients.write')
  duplicates(@Body(new ZodValidationPipe(DuplicateCheckSchema)) dto: DuplicateCheckDto) {
    return this.svc.duplicates(dto);
  }

  @Post()
  @HttpCode(201)
  @RequirePermission('patients.write')
  create(@Body(new ZodValidationPipe(CreatePatientSchema)) dto: CreatePatientDto) {
    return this.svc.create(dto);
  }

  @Get(':id')
  @RequirePermission('patients.read', 'patients.read_limited')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }

  @Patch(':id')
  @RequirePermission('patients.write')
  update(@Param('id', Id) id: string, @Body(new ZodValidationPipe(UpdatePatientSchema)) dto: UpdatePatientDto) {
    return this.svc.update(id, dto);
  }

  @Put(':id/identifiers')
  @RequirePermission('patients.write')
  identifiers(@Param('id', Id) id: string, @Body(new ZodValidationPipe(ReplaceIdentifiersSchema)) dto: z.infer<typeof ReplaceIdentifiersSchema>) {
    return this.svc.replaceIdentifiers(id, dto.identifiers, dto.rowVersion);
  }

  // ---- allergies ---------------------------------------------------------------------------
  @Get(':id/allergies')
  @RequirePermission('clinical.read', 'prescriptions.read')
  allergies(@Param('id', Id) id: string, @Query(new ZodValidationPipe(z.object({ all: z.enum(['true', 'false']).default('false') }))) q: { all: 'true' | 'false' }) {
    return this.svc.listAllergies(id, q.all === 'true');
  }

  @Post(':id/allergies')
  @HttpCode(201)
  @RequirePermission('clinical.write', 'clinical.write_authorized_sections')
  addAllergy(@Param('id', Id) id: string, @Body(new ZodValidationPipe(AllergySchema)) dto: z.infer<typeof AllergySchema>) {
    return this.svc.addAllergy(id, dto);
  }

  @Patch(':id/allergies/:allergyId')
  @RequirePermission('clinical.write', 'clinical.write_authorized_sections')
  updateAllergy(@Param('id', Id) id: string, @Param('allergyId', Id) allergyId: string, @Body(new ZodValidationPipe(UpdateAllergySchema)) dto: z.infer<typeof UpdateAllergySchema>) {
    return this.svc.updateAllergy(id, allergyId, dto);
  }

  @Post(':id/allergy-status')
  @HttpCode(200)
  @RequirePermission('clinical.write', 'clinical.write_authorized_sections')
  allergyStatus(@Param('id', Id) id: string, @Body(new ZodValidationPipe(AllergyStatusSchema)) _dto: z.infer<typeof AllergyStatusSchema>) {
    return this.svc.markNoKnownAllergies(id);
  }

  // ---- medical history -------------------------------------------------------------------
  @Get(':id/history')
  @RequirePermission('clinical.read')
  history(@Param('id', Id) id: string) {
    return this.svc.listHistory(id);
  }

  @Post(':id/history')
  @HttpCode(201)
  @RequirePermission('clinical.write', 'clinical.write_authorized_sections')
  addHistory(@Param('id', Id) id: string, @Body(new ZodValidationPipe(HistorySchema)) dto: z.infer<typeof HistorySchema>) {
    return this.svc.addHistory(id, dto);
  }

  @Patch(':id/history/:entryId')
  @RequirePermission('clinical.write', 'clinical.write_authorized_sections')
  updateHistory(@Param('id', Id) id: string, @Param('entryId', Id) entryId: string, @Body(new ZodValidationPipe(UpdateHistorySchema)) dto: z.infer<typeof UpdateHistorySchema>) {
    return this.svc.updateHistory(id, entryId, dto);
  }
}

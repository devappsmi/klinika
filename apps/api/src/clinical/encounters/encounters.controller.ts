import { Body, Controller, Delete, Get, HttpCode, Inject, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { VITAL_KINDS } from '../../db/schema.js';
import { EncountersService } from './encounters.service.js';

const Id = new ZodValidationPipe(z.string().uuid());
const Section = z.string().max(20_000).nullable().optional();
const NoteSchema = z
  .object({
    subjective: Section,
    objective: Section,
    assessment: Section,
    plan: Section,
    education: Section,
    followUp: z.object({ when: z.string().max(100).nullable().optional(), instructions: z.string().max(2000).nullable().optional() }).optional(),
  })
  .strict();
const ContentSchema = {
  chiefComplaint: z.string().max(2000).nullable().optional(),
  reasonForVisit: z.string().max(2000).nullable().optional(),
  note: NoteSchema.optional(),
};

const StartSchema = z.object({
  patientId: z.string().uuid(),
  queueTicketId: z.string().uuid().optional().nullable(),
  practitionerUserId: z.string().uuid().optional().nullable(),
  siteId: z.string().uuid().optional(),
});
const UpdateSchema = z.object({ ...ContentSchema, rowVersion: z.number().int().positive() });
const VitalsSchema = z.object({
  measuredAt: z.string().datetime({ offset: true }).optional().nullable(),
  readings: z.array(z.object({ kind: z.enum(VITAL_KINDS), value: z.number().finite(), unit: z.string().max(20).optional() })).min(1).max(VITAL_KINDS.length),
});
const DiagnosisSchema = z.object({
  codeId: z.string().uuid().optional().nullable(),
  display: z.string().trim().max(500).optional().nullable(),
  rank: z.enum(['primary', 'secondary']).optional(),
  certainty: z.enum(['confirmed', 'provisional', 'differential']).optional(),
  note: z.string().trim().max(1000).optional().nullable(),
});
const DiagnosisUpdateSchema = z.object({ rank: z.enum(['primary', 'secondary']).optional(), certainty: z.enum(['confirmed', 'provisional', 'differential']).optional(), note: z.string().trim().max(1000).optional().nullable() });
const ProcedureSchema = z.object({
  codeId: z.string().uuid().optional().nullable(),
  display: z.string().trim().max(500).optional().nullable(),
  performedAt: z.string().datetime({ offset: true }).optional().nullable(),
  note: z.string().trim().max(1000).optional().nullable(),
});
const FinalizeSchema = z.object({ rowVersion: z.number().int().positive() });
const CorrectionSchema = z.object({
  reason: z.string().trim().min(3).max(1000),
  rowVersion: z.number().int().positive(),
  changes: z.object(ContentSchema).default({}),
  diagnoses: z.array(DiagnosisSchema).max(30).optional(),
  procedures: z.array(ProcedureSchema).max(30).optional(),
});
const TextSchema = z.object({ text: z.string().trim().min(1).max(4000) });
const ReasonSchema = z.object({ reason: z.string().trim().min(1).max(500) });

/** Clinical encounter routes (UC-03). Nurse = authorized sections + vitals; practitioner = all + sign-off. */
@Controller('v1')
export class EncountersController {
  constructor(@Inject(EncountersService) private readonly svc: EncountersService) {}

  @Get('encounters')
  @RequirePermission('clinical.read')
  open(@Query(new ZodValidationPipe(z.object({ mine: z.enum(['true', 'false']).default('true'), status: z.enum(['open', 'signed']).default('open') }))) q: { mine: 'true' | 'false'; status: 'open' | 'signed' }) {
    return this.svc.openList(q.mine === 'true', q.status);
  }

  @Post('encounters')
  @HttpCode(201)
  @RequirePermission('clinical.write', 'clinical.write_authorized_sections')
  start(@Body(new ZodValidationPipe(StartSchema)) dto: z.infer<typeof StartSchema>) {
    return this.svc.start(dto);
  }

  @Get('encounters/:id')
  @RequirePermission('clinical.read')
  get(@Param('id', Id) id: string) {
    return this.svc.get(id);
  }

  @Patch('encounters/:id')
  @RequirePermission('clinical.write', 'clinical.write_authorized_sections')
  update(@Param('id', Id) id: string, @Body(new ZodValidationPipe(UpdateSchema)) dto: z.infer<typeof UpdateSchema>) {
    return this.svc.update(id, dto);
  }

  @Post('encounters/:id/take-over')
  @HttpCode(200)
  @RequirePermission('clinical.write')
  takeOver(@Param('id', Id) id: string) {
    return this.svc.takeOver(id);
  }

  /** The practitioner's own acknowledgement (allergy gate) — a nurse's triage does not stand in for it. */
  @Post('encounters/:id/allergies-reviewed')
  @HttpCode(200)
  @RequirePermission('clinical.write')
  allergiesReviewed(@Param('id', Id) id: string) {
    return this.svc.acknowledgeAllergies(id);
  }

  @Post('encounters/:id/vitals')
  @HttpCode(201)
  @RequirePermission('vitals.write')
  vitals(@Param('id', Id) id: string, @Body(new ZodValidationPipe(VitalsSchema)) dto: z.infer<typeof VitalsSchema>) {
    return this.svc.recordVitals(id, dto);
  }

  @Post('encounters/:id/vitals/:panelId/entered-in-error')
  @HttpCode(200)
  @RequirePermission('vitals.write')
  voidVitals(@Param('id', Id) id: string, @Param('panelId', Id) panelId: string) {
    return this.svc.voidVitals(id, panelId);
  }

  @Post('encounters/:id/diagnoses')
  @HttpCode(201)
  @RequirePermission('clinical.write')
  addDiagnosis(@Param('id', Id) id: string, @Body(new ZodValidationPipe(DiagnosisSchema)) dto: z.infer<typeof DiagnosisSchema>) {
    return this.svc.addDiagnosis(id, dto);
  }

  @Patch('encounters/:id/diagnoses/:dxId')
  @RequirePermission('clinical.write')
  updateDiagnosis(@Param('id', Id) id: string, @Param('dxId', Id) dxId: string, @Body(new ZodValidationPipe(DiagnosisUpdateSchema)) dto: z.infer<typeof DiagnosisUpdateSchema>) {
    return this.svc.updateDiagnosis(id, dxId, dto);
  }

  @Delete('encounters/:id/diagnoses/:dxId')
  @RequirePermission('clinical.write')
  removeDiagnosis(@Param('id', Id) id: string, @Param('dxId', Id) dxId: string) {
    return this.svc.removeDiagnosis(id, dxId);
  }

  @Post('encounters/:id/procedures')
  @HttpCode(201)
  @RequirePermission('clinical.write')
  addProcedure(@Param('id', Id) id: string, @Body(new ZodValidationPipe(ProcedureSchema)) dto: z.infer<typeof ProcedureSchema>) {
    return this.svc.addProcedure(id, dto);
  }

  @Delete('encounters/:id/procedures/:procId')
  @RequirePermission('clinical.write')
  removeProcedure(@Param('id', Id) id: string, @Param('procId', Id) procId: string) {
    return this.svc.removeProcedure(id, procId);
  }

  @Post('encounters/:id/finalize')
  @HttpCode(200)
  @RequirePermission('clinical.finalize')
  finalize(@Param('id', Id) id: string, @Body(new ZodValidationPipe(FinalizeSchema)) dto: { rowVersion: number }) {
    return this.svc.finalize(id, dto.rowVersion);
  }

  @Post('encounters/:id/corrections')
  @HttpCode(200)
  @RequirePermission('clinical.amend')
  correct(@Param('id', Id) id: string, @Body(new ZodValidationPipe(CorrectionSchema)) dto: z.infer<typeof CorrectionSchema>) {
    return this.svc.correct(id, dto);
  }

  @Post('encounters/:id/addenda')
  @HttpCode(201)
  @RequirePermission('clinical.amend', 'clinical.write')
  addendum(@Param('id', Id) id: string, @Body(new ZodValidationPipe(TextSchema)) dto: { text: string }) {
    return this.svc.addAddendum(id, dto.text);
  }

  @Post('encounters/:id/close')
  @HttpCode(200)
  @RequirePermission('clinical.finalize')
  close(@Param('id', Id) id: string) {
    return this.svc.close(id);
  }

  @Post('encounters/:id/cancel')
  @HttpCode(200)
  @RequirePermission('clinical.write')
  cancel(@Param('id', Id) id: string, @Body(new ZodValidationPipe(ReasonSchema)) dto: { reason: string }) {
    return this.svc.cancel(id, dto.reason);
  }

  @Get('encounters/:id/summary')
  @RequirePermission('clinical.read')
  summary(@Param('id', Id) id: string) {
    return this.svc.summary(id);
  }

  @Get('patients/:id/encounters')
  @RequirePermission('clinical.read')
  forPatient(@Param('id', Id) id: string) {
    return this.svc.forPatient(id);
  }

  @Get('patients/:id/vitals')
  @RequirePermission('clinical.read')
  vitalSeries(@Param('id', Id) id: string, @Query(new ZodValidationPipe(z.object({ kind: z.string().optional() }))) q: { kind?: string }) {
    const kinds = q.kind?.split(',').filter((k): k is (typeof VITAL_KINDS)[number] => (VITAL_KINDS as readonly string[]).includes(k));
    return this.svc.vitalSeries(id, kinds);
  }
}

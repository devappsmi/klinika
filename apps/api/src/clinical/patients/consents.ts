import { BadRequestException, Body, ConflictException, Controller, Get, HttpCode, Inject, Injectable, Param, Post, Query } from '@nestjs/common';
import { asc, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { ConfigService } from '../../configuration/config.service.js';
import { CONSENT_CHANNELS, CONSENT_KINDS, CONSENT_METHODS, appUser, consentForm, organization, patient, patientConsent, site, type ConsentFormRow, type ConsentKind, type PatientConsentRow } from '../../db/schema.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { TenantContext } from '../../tenant/tenant-context.js';
import { displayName, logRead, notFound, rethrowDbGuard } from '../clinical-common.js';

const Kind = z.enum(CONSENT_KINDS);
const FormSchema = z.object({ kind: Kind, title: z.string().trim().min(1).max(200), body: z.string().trim().min(1).max(20_000) });
const Opt = (max: number) => z.string().trim().max(max).optional().nullable().transform((v) => (v ? v : null));
const RecordSchema = z
  .object({
    kind: Kind,
    decision: z.enum(['granted', 'refused', 'withdrawn']),
    /** The form shown to the patient — the current version of the kind (not for a withdrawal). */
    formId: z.string().uuid().optional(),
    method: z.enum(CONSENT_METHODS),
    signedBy: z.enum(['patient', 'representative']),
    representativeName: Opt(200),
    representativeRelationship: Opt(100),
    channels: z.array(z.enum(CONSENT_CHANNELS)).max(CONSENT_CHANNELS.length).default([]),
    note: Opt(1000),
  })
  .superRefine((v, c) => {
    if (v.decision !== 'withdrawn' && !v.formId) c.addIssue({ code: 'custom', path: ['formId'], message: 'the form shown to the patient' });
    if (v.signedBy === 'representative' && (!v.representativeName || !v.representativeRelationship)) c.addIssue({ code: 'custom', path: ['representativeName'], message: 'who signed for the patient, and how they are related' });
    const wantsChannels = v.kind === 'communication' && v.decision === 'granted';
    if (wantsChannels && !v.channels.length) c.addIssue({ code: 'custom', path: ['channels'], message: 'the channels the patient agrees to' });
  });
type RecordDto = z.infer<typeof RecordSchema>;

export type ConsentStatus = 'none' | 'granted' | 'refused' | 'withdrawn';
export interface ConsentState {
  kind: ConsentKind;
  status: ConsentStatus;
  /** Granted to an older version of the form than the current one: ask again. */
  outdated: boolean;
  /** The kind is required by the clinic and not granted to the current form. */
  attention: boolean;
  required: boolean;
  currentForm: { id: string; version: number; title: string } | null;
  last: ReturnType<typeof decisionView> | null;
}

function decisionView(r: PatientConsentRow & { version: number; title: string; recordedByName: string | null }) {
  return {
    id: r.id,
    kind: r.kind,
    decision: r.decision,
    formId: r.formId,
    formVersion: r.version,
    formTitle: r.title,
    channels: r.channels,
    method: r.method,
    signedBy: r.signedBy,
    representativeName: r.representativeName,
    representativeRelationship: r.representativeRelationship,
    note: r.note,
    recordedAt: r.recordedAt,
    recordedByName: r.recordedByName,
  };
}

/** The current (latest) form of each kind. */
async function currentForms(tx: Tx): Promise<Map<ConsentKind, ConsentFormRow>> {
  const rows = await tx.select().from(consentForm).where(sql`(${consentForm.kind}, ${consentForm.version}) in (select kind, max(version) from consent_form group by kind)`);
  return new Map(rows.map((r) => [r.kind, r]));
}

/**
 * Where a patient stands on each kind of consent: the latest decision, whether it was given to
 * the current form, and whether the clinic requires it. Used by the record and its header.
 */
export async function consentStates(tx: Tx, patientId: string, required: ConsentKind[]): Promise<ConsentState[]> {
  const forms = await currentForms(tx);
  const last = await tx
    .selectDistinctOn([patientConsent.kind], { c: patientConsent, version: consentForm.version, title: consentForm.title, recordedByName: appUser.displayName })
    .from(patientConsent)
    .innerJoin(consentForm, eq(consentForm.id, patientConsent.formId))
    .leftJoin(appUser, eq(appUser.id, patientConsent.recordedBy))
    .where(eq(patientConsent.patientId, patientId))
    .orderBy(patientConsent.kind, desc(patientConsent.recordedAt), desc(patientConsent.id));
  return CONSENT_KINDS.map((kind) => {
    const f = forms.get(kind) ?? null;
    const l = last.find((x) => x.c.kind === kind);
    const status: ConsentStatus = l ? l.c.decision : 'none';
    const outdated = status === 'granted' && !!f && l!.version < f.version;
    const isRequired = required.includes(kind);
    return {
      kind,
      status,
      outdated,
      required: isRequired,
      attention: isRequired && (status !== 'granted' || outdated),
      currentForm: f ? { id: f.id, version: f.version, title: f.title } : null,
      last: l ? decisionView({ ...l.c, version: l.version, title: l.title, recordedByName: l.recordedByName }) : null,
    };
  });
}

/**
 * FR-PAT-008: consent records. The clinic writes the forms (one text per kind, versioned —
 * never edited); registration records what the patient decided, on which form version, how
 * and by whom it was signed. Decisions are append-only: a withdrawal is a new decision.
 * A missing or outdated required consent is flagged on the record; it never blocks care.
 */
@Injectable()
export class ConsentsService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  private required() {
    return this.config.get<ConsentKind[]>('patients.required_consents');
  }

  async forms() {
    const required = await this.required();
    return this.db.withTenant(async (tx) => {
      const rows = await tx
        .select({ f: consentForm, by: appUser.displayName })
        .from(consentForm)
        .leftJoin(appUser, eq(appUser.id, consentForm.createdBy))
        .orderBy(asc(consentForm.kind), desc(consentForm.version));
      return {
        required,
        kinds: CONSENT_KINDS.map((kind) => {
          const versions = rows.filter((r) => r.f.kind === kind).map((r) => ({ id: r.f.id, version: r.f.version, title: r.f.title, createdAt: r.f.createdAt, createdByName: r.by }));
          return { kind, required: required.includes(kind), current: versions[0] ?? null, versions };
        }),
      };
    });
  }

  async form(id: string) {
    return this.db.withTenant(async (tx) => {
      const [f] = await tx.select({ f: consentForm, by: appUser.displayName }).from(consentForm).leftJoin(appUser, eq(appUser.id, consentForm.createdBy)).where(eq(consentForm.id, id)).limit(1);
      if (!f) throw notFound('Consent form');
      const forms = await currentForms(tx);
      return { ...f.f, createdByName: f.by, current: forms.get(f.f.kind)?.id === f.f.id };
    });
  }

  /** A new version of a kind's form; the database gives it the next number. */
  async addForm(dto: z.infer<typeof FormSchema>) {
    const p = this.ctx.requirePrincipal();
    try {
      return await this.db.withTenant(async (tx) => {
        const [f] = await tx.insert(consentForm).values({ organizationId: sql`app.current_tenant_id()`, kind: dto.kind, version: 1, title: dto.title, body: dto.body, createdBy: p.userId }).returning();
        await this.audit.record(tx, { action: 'consent_form.created', category: 'change', resourceType: 'consent_form', resourceId: f!.id, newValue: { kind: f!.kind, version: f!.version, title: f!.title } });
        return f!;
      });
    } catch (e) {
      rethrowDbGuard(e);
    }
  }

  async forPatient(patientId: string) {
    const required = await this.required();
    return this.db.withTenant(async (tx) => {
      const [pt] = await tx.select({ id: patient.id }).from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!pt) throw notFound('Patient');
      const states = await consentStates(tx, patientId, required);
      const history = await tx
        .select({ c: patientConsent, version: consentForm.version, title: consentForm.title, recordedByName: appUser.displayName })
        .from(patientConsent)
        .innerJoin(consentForm, eq(consentForm.id, patientConsent.formId))
        .leftJoin(appUser, eq(appUser.id, patientConsent.recordedBy))
        .where(eq(patientConsent.patientId, patientId))
        .orderBy(desc(patientConsent.recordedAt), desc(patientConsent.id));
      await logRead(this.audit, tx, 'patient.consents_viewed', 'patient', patientId);
      return { states, history: history.map((h) => decisionView({ ...h.c, version: h.version, title: h.title, recordedByName: h.recordedByName })) };
    });
  }

  async record(patientId: string, dto: RecordDto) {
    const p = this.ctx.requirePrincipal();
    const required = await this.required();
    try {
      return await this.db.withTenant(async (tx) => {
        // The patient row first: decisions on one patient are written one at a time, in order.
        const [pt] = await tx.select({ id: patient.id, status: patient.status }).from(patient).where(eq(patient.id, patientId)).for('update').limit(1);
        if (!pt) throw notFound('Patient');
        const before = (await consentStates(tx, patientId, required)).find((s) => s.kind === dto.kind)!;
        let formId: string;
        if (dto.decision === 'withdrawn') {
          if (before.status !== 'granted') throw new ConflictException({ code: 'CONSENT_NOT_GRANTED', message: 'Only a consent that is in force can be withdrawn' });
          formId = before.last!.formId;
        } else {
          // The patient must have been shown the text in force now.
          if (!before.currentForm) throw new ConflictException({ code: 'CONSENT_FORM_MISSING', message: 'The clinic has no form for this kind of consent yet' });
          if (dto.formId !== before.currentForm.id) throw new ConflictException({ code: 'CONSENT_FORM_OUTDATED', message: 'The form has a newer version — show the patient the current text', currentFormId: before.currentForm.id });
          formId = dto.formId;
        }
        const [row] = await tx
          .insert(patientConsent)
          .values({
            organizationId: sql`app.current_tenant_id()`,
            patientId,
            kind: dto.kind,
            formId,
            decision: dto.decision,
            channels: dto.kind === 'communication' && dto.decision === 'granted' ? dto.channels : [],
            method: dto.method,
            signedBy: dto.signedBy,
            representativeName: dto.signedBy === 'representative' ? dto.representativeName : null,
            representativeRelationship: dto.signedBy === 'representative' ? dto.representativeRelationship : null,
            note: dto.note,
            recordedBy: p.userId,
          })
          .returning();
        await this.audit.record(tx, {
          action: 'patient.consent_recorded',
          category: 'change',
          resourceType: 'patient',
          resourceId: patientId,
          oldValue: before.last ? { decision: before.last.decision, formVersion: before.last.formVersion } : null,
          newValue: { kind: dto.kind, decision: dto.decision, method: dto.method, signedBy: dto.signedBy, channels: row!.channels },
          metadata: { consentId: row!.id, formId },
        });
        return (await consentStates(tx, patientId, required)).find((s) => s.kind === dto.kind)!;
      });
    } catch (e) {
      if (e instanceof ConflictException || e instanceof BadRequestException) throw e;
      rethrowDbGuard(e);
    }
  }

  /** The current form of a kind with the patient's name, to print and sign on paper. */
  async printable(patientId: string, kind: ConsentKind) {
    return this.db.withTenant(async (tx) => {
      const [pt] = await tx.select().from(patient).where(eq(patient.id, patientId)).limit(1);
      if (!pt) throw notFound('Patient');
      const f = (await currentForms(tx)).get(kind);
      if (!f) throw new ConflictException({ code: 'CONSENT_FORM_MISSING', message: 'The clinic has no form for this kind of consent yet' });
      const [org] = await tx.select({ name: organization.name, legalName: organization.legalName, address: organization.address, phone: organization.phone, email: organization.email, facilityIdentifier: organization.facilityIdentifier, facilityIdentifierLabel: organization.facilityIdentifierLabel }).from(organization).limit(1);
      const [s] = await tx.select({ name: site.name, address: site.address, phone: site.phone }).from(site).where(eq(site.id, pt.siteId)).limit(1);
      await logRead(this.audit, tx, 'patient.consent_form_printed', 'patient', patientId, { kind, formVersion: f.version });
      return {
        clinic: org,
        site: s ?? null,
        siteId: pt.siteId,
        patient: { mrn: pt.mrn, displayName: displayName(pt), dateOfBirth: pt.dateOfBirth, sex: pt.sex },
        form: { id: f.id, kind: f.kind, version: f.version, title: f.title, body: f.body },
      };
    });
  }
}

const Id = new ZodValidationPipe(z.string().uuid());

@Controller('v1')
export class ConsentsController {
  constructor(@Inject(ConsentsService) private readonly svc: ConsentsService) {}

  @Get('consent-forms')
  @RequirePermission('patients.read', 'patients.read_limited', 'patients.write', 'config.manage')
  forms() {
    return this.svc.forms();
  }

  @Get('consent-forms/:id')
  @RequirePermission('patients.read', 'patients.read_limited', 'patients.write', 'config.manage')
  form(@Param('id', Id) id: string) {
    return this.svc.form(id);
  }

  @Post('consent-forms')
  @HttpCode(201)
  @RequirePermission('config.manage')
  addForm(@Body(new ZodValidationPipe(FormSchema)) dto: z.infer<typeof FormSchema>) {
    return this.svc.addForm(dto);
  }

  @Get('patients/:id/consents')
  @RequirePermission('patients.read', 'patients.read_limited', 'patients.write')
  forPatient(@Param('id', Id) id: string) {
    return this.svc.forPatient(id);
  }

  @Post('patients/:id/consents')
  @HttpCode(201)
  @RequirePermission('patients.write')
  record(@Param('id', Id) id: string, @Body(new ZodValidationPipe(RecordSchema)) dto: RecordDto) {
    return this.svc.record(id, dto);
  }

  @Get('patients/:id/consents/print')
  @RequirePermission('patients.write')
  printable(@Param('id', Id) id: string, @Query(new ZodValidationPipe(z.object({ kind: Kind }))) q: { kind: ConsentKind }) {
    return this.svc.printable(id, q.kind);
  }
}


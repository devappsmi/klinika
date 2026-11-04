import { Body, Controller, ForbiddenException, Get, Inject, Injectable, Param, Put } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AuditService } from '../../audit/audit.service.js';
import { RequirePermission } from '../../authz/require-permission.decorator.js';
import { ZodValidationPipe } from '../../common/zod-validation.pipe.js';
import { ConfigService } from '../../configuration/config.service.js';
import { appUser, practitioner, PROFESSIONS, rolePermission, userRole } from '../../db/schema.js';
import { TenantDb, type Tx } from '../../db/tenant-db.js';
import { TenantContext } from '../../tenant/tenant-context.js';
import { notFound } from '../clinical-common.js';

export const PractitionerSchema = z.object({
  profession: z.enum(PROFESSIONS),
  licenseNumber: z.string().trim().max(100).optional().nullable().transform((v) => (v ? v : null)),
  licenseIssuer: z.string().trim().max(200).optional().nullable().transform((v) => (v ? v : null)),
  licenseExpiresOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable().transform((v) => v ?? null),
});

export type LicenceVerdict = { ok: true; warning?: string } | { ok: false; code: 'PRACTITIONER_UNLICENSED' | 'PRACTITIONER_LICENSE_EXPIRED' };

/**
 * Practitioner registry (FR-ADM-010, minimal) and licence enforcement (BR-022, UAT-023).
 * Enforcement is a clinic parameter: off (default) · warn · block.
 */
@Injectable()
export class PractitionersService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(ConfigService) private readonly config: ConfigService,
  ) {}

  /**
   * Everyone who practises here: registered practitioners plus anyone whose role lets them
   * sign an encounter (a doctor is a practitioner before their licence is entered — that is
   * what licence enforcement 'off'/'warn' is for). Queue assignment and licence entry use it.
   */
  async list() {
    const canSign = sql<boolean>`exists (select 1 from ${userRole} ur join ${rolePermission} rp on rp.role_id = ur.role_id where ur.user_id = "app_user"."id" and rp.permission = 'clinical.finalize')`; // qualified: user_role has its own id
    return this.db.withTenant((tx) =>
      tx
        .select({ userId: appUser.id, displayName: appUser.displayName, status: appUser.status, canSign, profession: practitioner.profession, licenseNumber: practitioner.licenseNumber, licenseIssuer: practitioner.licenseIssuer, licenseExpiresOn: practitioner.licenseExpiresOn })
        .from(appUser)
        .leftJoin(practitioner, eq(practitioner.userId, appUser.id))
        .where(sql`${practitioner.userId} is not null or ${canSign}`)
        .orderBy(asc(appUser.displayName)),
    );
  }

  async upsert(userId: string, dto: z.infer<typeof PractitionerSchema>) {
    const p = this.ctx.requirePrincipal();
    const tenantId = this.ctx.require().tenantId;
    return this.db.withTenant(async (tx) => {
      const [u] = await tx.select({ id: appUser.id }).from(appUser).where(eq(appUser.id, userId)).limit(1);
      if (!u) throw notFound('User');
      const [before] = await tx.select().from(practitioner).where(eq(practitioner.userId, userId)).limit(1);
      const [after] = await tx
        .insert(practitioner)
        .values({ organizationId: tenantId, userId, ...dto, updatedBy: p.userId })
        .onConflictDoUpdate({ target: [practitioner.organizationId, practitioner.userId], set: { ...dto, updatedBy: p.userId } })
        .returning();
      await this.audit.record(tx, { action: 'practitioner.updated', category: 'change', resourceType: 'app_user', resourceId: userId, oldValue: before ?? null, newValue: after });
      return after!;
    });
  }

  /**
   * Read BEFORE opening the transaction that signs: ConfigService opens its own transaction,
   * and taking a second pooled connection while holding one can starve the pool under load.
   */
  licenceMode(): Promise<'off' | 'warn' | 'block'> {
    return this.config.get<'off' | 'warn' | 'block'>('regulatory.practitioner_license_enforcement');
  }

  /** Inside the caller's transaction: may this user sign clinical content today? */
  async checkLicence(tx: Tx, userId: string, today: string, mode: 'off' | 'warn' | 'block'): Promise<LicenceVerdict> {
    if (mode === 'off') return { ok: true };
    const [row] = await tx.select().from(practitioner).where(and(eq(practitioner.userId, userId))).limit(1);
    const problem = !row?.licenseNumber ? 'PRACTITIONER_UNLICENSED' : row.licenseExpiresOn && row.licenseExpiresOn < today ? 'PRACTITIONER_LICENSE_EXPIRED' : null;
    if (!problem) return { ok: true };
    if (mode === 'warn') return { ok: true, warning: problem };
    return { ok: false, code: problem };
  }

  static refuse(v: Extract<LicenceVerdict, { ok: false }>): never {
    throw new ForbiddenException({
      code: v.code,
      message: v.code === 'PRACTITIONER_LICENSE_EXPIRED' ? 'Your professional licence has expired; the clinic requires an active licence to sign clinical entries' : 'The clinic requires a registered professional licence to sign clinical entries',
    });
  }
}

@Controller('v1/practitioners')
export class PractitionersController {
  constructor(@Inject(PractitionersService) private readonly svc: PractitionersService) {}

  @Get()
  @RequirePermission('users.read', 'clinical.read', 'queue.manage')
  list() {
    return this.svc.list();
  }

  @Put(':userId')
  @RequirePermission('users.manage')
  upsert(@Param('userId', new ZodValidationPipe(z.string().uuid())) userId: string, @Body(new ZodValidationPipe(PractitionerSchema)) dto: z.infer<typeof PractitionerSchema>) {
    return this.svc.upsert(userId, dto);
  }
}

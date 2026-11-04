import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { AuditService } from '../../audit/audit.service.js';
import { TenantDb } from '../../db/tenant-db.js';
import { organization, site, tenantEntitlement, type Organization, type Site, type TenantEntitlement } from '../../db/schema.js';
import type { CreateSiteDto, ProvisionOrganizationDto, UpdateOrganizationDto, UpdateSiteDto } from './organization.dto.js';
import { ProvisioningService, type ProvisionActor, type ProvisionResult } from '../provisioning/provisioning.service.js';

@Injectable()
export class OrganizationService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(ProvisioningService) private readonly provisioning: ProvisioningService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  // --- tenant-scoped -------------------------------------------------------

  /** The current tenant's organization. RLS guarantees at most one row is visible. */
  async getCurrent(): Promise<Organization> {
    return this.db.withTenant(async (tx) => {
      const rows = await tx.select().from(organization).limit(1);
      const org = rows[0];
      if (!org) throw new NotFoundException({ code: 'ORGANIZATION_NOT_FOUND' });
      return org;
    });
  }

  async updateCurrent(dto: UpdateOrganizationDto): Promise<Organization> {
    return this.db.withTenant(async (tx) => {
      const [before] = await tx.select().from(organization).limit(1);
      // No WHERE on id: RLS already scopes the UPDATE to the tenant's single row.
      const rows = await tx.update(organization).set(dto).returning();
      const org = rows[0];
      if (!org) throw new NotFoundException({ code: 'ORGANIZATION_NOT_FOUND' });
      await this.audit.record(tx, { action: 'organization.updated', category: 'change', resourceType: 'organization', resourceId: org.id, oldValue: before, newValue: org });
      return org;
    });
  }

  async listSites(): Promise<Site[]> {
    return this.db.withTenant((tx) => tx.select().from(site).orderBy(site.code));
  }

  async createSite(dto: CreateSiteDto): Promise<Site> {
    return this.db.withTenant(async (tx) => {
      const [org] = await tx.select({ id: organization.id }).from(organization).limit(1);
      if (!org) throw new NotFoundException({ code: 'ORGANIZATION_NOT_FOUND' });
      const dup = await tx.select({ id: site.id }).from(site).where(eq(site.code, dto.code)).limit(1);
      if (dup.length) throw new ConflictException({ code: 'SITE_CODE_EXISTS', message: `Site code ${dto.code} already exists` });
      const [created] = await tx
        .insert(site)
        .values({ organizationId: org.id, code: dto.code, name: dto.name, timezone: dto.timezone ?? null, address: dto.address ?? {}, phone: dto.phone ?? null, email: dto.email ?? null })
        .returning();
      await this.audit.record(tx, { action: 'site.created', category: 'change', resourceType: 'site', resourceId: created!.id, newValue: created });
      return created!;
    });
  }

  /** Profile edits and deactivation (hp7 AC-3): a site is never deleted, only marked inactive. */
  async updateSite(id: string, dto: UpdateSiteDto): Promise<Site> {
    return this.db.withTenant(async (tx) => {
      const [before] = await tx.select().from(site).where(eq(site.id, id)).limit(1);
      if (!before) throw new NotFoundException({ code: 'SITE_NOT_FOUND' });
      if (dto.status === 'inactive' && before.isDefault) throw new ConflictException({ code: 'SITE_DEFAULT', message: 'The default site cannot be deactivated' });
      const [after] = await tx.update(site).set(dto).where(eq(site.id, id)).returning();
      await this.audit.record(tx, { action: dto.status && dto.status !== before.status ? (dto.status === 'inactive' ? 'site.deactivated' : 'site.reactivated') : 'site.updated', category: 'change', resourceType: 'site', resourceId: id, oldValue: before, newValue: after });
      return after!;
    });
  }

  async listEntitlements(): Promise<TenantEntitlement[]> {
    return this.db.withTenant((tx) => tx.select().from(tenantEntitlement).orderBy(tenantEntitlement.module));
  }

  // --- platform-scoped -----------------------------------------------------

  /**
   * Platform-assisted provisioning (FR-CLD-005): Syntechmi staff create a tenant for a
   * clinic. The first Clinic Administrator receives a one-time temporary password, must
   * change it, enrol MFA, and accept the current ToS/DPA at first sign-in before any
   * administrative work (WS-5). Self sign-up goes through SignupService instead.
   */
  async provision(dto: ProvisionOrganizationDto, actor: ProvisionActor): Promise<ProvisionResult> {
    return this.provisioning.provision(
      { slug: dto.slug, name: dto.name, countryCode: dto.countryCode, timezone: dto.timezone, defaultSite: dto.defaultSite, admin: dto.admin, source: 'platform' },
      actor,
    );
  }
}

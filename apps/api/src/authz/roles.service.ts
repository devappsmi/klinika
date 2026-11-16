import { BadRequestException, ConflictException, ForbiddenException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { eq, inArray, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { SessionService } from '../auth/session.service.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { role, rolePermission, userRole } from '../db/schema.js';
import { TenantContext } from '../tenant/tenant-context.js';
import { PERMISSIONS, PRIVILEGED_PERMISSIONS, ROLE_TEMPLATES, isPermission, type Permission } from './permissions.js';

export interface RoleView {
  id: string;
  key: string;
  name: string;
  description: string | null;
  isSystem: boolean;
  mfaRequired: boolean;
  sessionIdleMinutes: number;
  sessionMaxHours: number;
  permissions: string[];
  userCount: number;
}

/**
 * Role administration (FR-ADM-003, ticket hp0 AC-3). Templates are copied per tenant at
 * provisioning; Clinic Admin may copy and adjust. Guard rails:
 *   - permissions must exist in the catalog;
 *   - an editor can only put ADMINISTRATIVE permissions they hold into a role (no escalation via roles);
 *   - system roles keep their key and cannot be deleted; clinic_admin keeps users.manage/roles.manage.
 */
@Injectable()
export class RolesService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(SessionService) private readonly sessions: SessionService,
    @Inject(AuditService) private readonly audit: AuditService,
  ) {}

  catalog(): { permissions: readonly string[]; templates: { key: string; name: string; permissions: string[] }[] } {
    return { permissions: PERMISSIONS, templates: ROLE_TEMPLATES.map((t) => ({ key: t.key, name: t.name, permissions: t.permissions })) };
  }

  async list(): Promise<RoleView[]> {
    return this.db.withTenant(async (tx) => {
      const roles = await tx.select().from(role).orderBy(role.isSystem, role.name);
      // Sequential on purpose: one transaction = one connection; pg@9 forbids overlapping queries on it.
      const out = [];
      for (const r of roles) out.push(await this.view(tx, r));
      return out;
    });
  }

  async create(input: { key: string; name: string; description?: string; copyFromRoleId?: string; permissions?: string[]; mfaRequired?: boolean; sessionIdleMinutes?: number; sessionMaxHours?: number }): Promise<RoleView> {
    return this.db.withTenant(async (tx) => {
      const dup = await tx.select({ id: role.id }).from(role).where(eq(role.key, input.key)).limit(1);
      if (dup.length) throw new ConflictException({ code: 'ROLE_KEY_EXISTS' });
      let perms = input.permissions ?? [];
      if (input.copyFromRoleId) {
        const src = await tx.select({ p: rolePermission.permission }).from(rolePermission).where(eq(rolePermission.roleId, input.copyFromRoleId));
        perms = [...new Set([...perms, ...src.map((s) => s.p)])];
      }
      this.assertCatalog(perms);
      await this.assertHolds(tx, perms);
      const [created] = await tx
        .insert(role)
        .values({
          organizationId: sql`app.current_tenant_id()`,
          key: input.key,
          name: input.name,
          description: input.description ?? null,
          isSystem: false,
          mfaRequired: input.mfaRequired ?? false,
          sessionIdleMinutes: input.sessionIdleMinutes ?? 30,
          sessionMaxHours: input.sessionMaxHours ?? 12,
        })
        .returning();
      if (perms.length) await tx.insert(rolePermission).values(perms.map((permission) => ({ organizationId: sql`app.current_tenant_id()`, roleId: created!.id, permission })));
      const v = await this.view(tx, created!);
      await this.audit.record(tx, { action: 'role.created', category: 'change', resourceType: 'role', resourceId: created!.id, newValue: v });
      return v;
    });
  }

  async update(id: string, input: { name?: string; description?: string | null; permissions?: string[]; mfaRequired?: boolean; sessionIdleMinutes?: number; sessionMaxHours?: number }): Promise<RoleView> {
    return this.db.withTenant(async (tx) => {
      const existing = await this.mustFind(tx, id);
      const before = await this.view(tx, existing);
      if (input.permissions) {
        this.assertCatalog(input.permissions);
        await this.assertHolds(tx, input.permissions);
        if (existing.key === 'clinic_admin') {
          for (const must of ['users.manage', 'roles.manage', 'organization.read'] as Permission[]) {
            if (!input.permissions.includes(must)) throw new BadRequestException({ code: 'ADMIN_ROLE_MINIMUM', message: `clinic_admin must keep ${must}` });
          }
        }
        if (existing.key === 'clinic_admin' && input.mfaRequired === false) {
          throw new BadRequestException({ code: 'ADMIN_MFA_MANDATORY', message: 'MFA is mandatory for Clinic Administrators (BRD §11)' });
        }
        await tx.delete(rolePermission).where(eq(rolePermission.roleId, id));
        if (input.permissions.length) await tx.insert(rolePermission).values(input.permissions.map((permission) => ({ organizationId: sql`app.current_tenant_id()`, roleId: id, permission })));
      }
      // updatedAt is always set: a body with only `permissions` leaves every other value undefined, and Drizzle throws
      // "No values to set" (a 500) for an UPDATE without values. It also records that the role changed when only its permissions did.
      await tx
        .update(role)
        .set({
          name: input.name,
          description: input.description,
          mfaRequired: existing.key === 'clinic_admin' ? true : input.mfaRequired,
          sessionIdleMinutes: input.sessionIdleMinutes,
          sessionMaxHours: input.sessionMaxHours,
          updatedAt: sql`now()`,
        })
        .where(eq(role.id, id));
      // Permissions are cached in sessions: end them so the change takes effect now.
      if (input.permissions) {
        const holders = await tx.select({ userId: userRole.userId }).from(userRole).where(eq(userRole.roleId, id));
        for (const h of holders) await this.sessions.revokeAllForUser(tx, h.userId, this.ctx.requirePrincipal().userId, 'role_permissions_changed');
      }
      const after = await this.view(tx, await this.mustFind(tx, id));
      await this.audit.record(tx, { action: 'role.updated', category: 'change', resourceType: 'role', resourceId: id, oldValue: before, newValue: after });
      return after;
    });
  }

  async remove(id: string): Promise<void> {
    await this.db.withTenant(async (tx) => {
      const existing = await this.mustFind(tx, id);
      if (existing.isSystem) throw new ForbiddenException({ code: 'SYSTEM_ROLE', message: 'System roles cannot be deleted; adjust their permissions instead' });
      const holders = await tx.select({ userId: userRole.userId }).from(userRole).where(eq(userRole.roleId, id)).limit(1);
      if (holders.length) throw new ConflictException({ code: 'ROLE_IN_USE', message: 'Remove the role from its users first' });
      const before = await this.view(tx, existing);
      await tx.delete(rolePermission).where(eq(rolePermission.roleId, id));
      await tx.delete(role).where(eq(role.id, id));
      await this.audit.record(tx, { action: 'role.deleted', category: 'change', resourceType: 'role', resourceId: id, oldValue: before });
    });
  }

  private async mustFind(tx: Tx, id: string) {
    const [r] = await tx.select().from(role).where(eq(role.id, id)).limit(1);
    if (!r) throw new NotFoundException({ code: 'ROLE_NOT_FOUND' });
    return r;
  }

  private async view(tx: Tx, r: typeof role.$inferSelect): Promise<RoleView> {
    const perms = await tx.select({ p: rolePermission.permission }).from(rolePermission).where(eq(rolePermission.roleId, r.id));
    const [{ n }] = (await tx.select({ n: sql<number>`count(*)::int` }).from(userRole).where(eq(userRole.roleId, r.id))) as [{ n: number }];
    return {
      id: r.id, key: r.key, name: r.name, description: r.description, isSystem: r.isSystem, mfaRequired: r.mfaRequired,
      sessionIdleMinutes: r.sessionIdleMinutes, sessionMaxHours: r.sessionMaxHours, permissions: perms.map((x) => x.p).sort(), userCount: n,
    };
  }

  private assertCatalog(perms: string[]): void {
    const unknown = perms.filter((p) => !isPermission(p));
    if (unknown.length) throw new BadRequestException({ code: 'UNKNOWN_PERMISSION', unknown });
  }

  private async assertHolds(_tx: Tx, perms: string[]): Promise<void> {
    const actor = this.ctx.requirePrincipal();
    const missing = perms.filter((p) => PRIVILEGED_PERMISSIONS.has(p as Permission) && !actor.permissions.has(p));
    if (missing.length) {
      await this.audit.recordDetached({ action: 'authz.escalation_blocked', category: 'authz', outcome: 'denied', resourceType: 'role', metadata: { missing } });
      throw new ForbiddenException({ code: 'ESCALATION_BLOCKED', message: 'You cannot grant administrative permissions you do not hold', missing });
    }
  }

  /** Used by tests/seeds: ids of the tenant's roles by key. */
  async idsByKey(tx: Tx, keys: string[]): Promise<Map<string, string>> {
    const rows = await tx.select({ id: role.id, key: role.key }).from(role).where(inArray(role.key, keys));
    return new Map(rows.map((r) => [r.key, r.id]));
  }
}

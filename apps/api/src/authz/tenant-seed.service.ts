import { Inject, Injectable } from '@nestjs/common';
import { PasswordService } from '../auth/password.service.js';
import { randomToken } from '../auth/crypto.js';
import type { Tx } from '../db/tenant-db.js';
import { appUser, organizationSecurityPolicy, role, rolePermission, userRole } from '../db/schema.js';
import { ROLE_TEMPLATES } from './permissions.js';

export interface SeededAdmin {
  userId: string;
  email: string;
  /**
   * Platform-assisted provisioning only: returned exactly once to the caller and must be
   * changed at first sign-in. Absent for self sign-up, where the person chose their own
   * password and proved it at e-mail verification.
   */
  temporaryPassword?: string;
}

/**
 * Everything a brand-new tenant needs before its first sign-in, inside the provisioning
 * transaction (FR-CLD-005 atomicity): security policy, the seven role templates with their
 * permissions, and the first Clinic Administrator with a forced password change (UC-06 §4).
 */
@Injectable()
export class TenantSeedService {
  constructor(@Inject(PasswordService) private readonly passwords: PasswordService) {}

  async seed(tx: Tx, organizationId: string, admin: { email: string; displayName: string; passwordHash?: string }): Promise<SeededAdmin> {
    await tx.insert(organizationSecurityPolicy).values({ organizationId });

    const roleIds = new Map<string, string>();
    for (const t of ROLE_TEMPLATES) {
      const [r] = await tx
        .insert(role)
        .values({
          organizationId,
          key: t.key,
          name: t.name,
          description: t.description,
          isSystem: true,
          mfaRequired: t.mfaRequired,
          sessionIdleMinutes: t.sessionIdleMinutes,
          sessionMaxHours: t.sessionMaxHours,
        })
        .returning({ id: role.id });
      roleIds.set(t.key, r!.id);
      if (t.permissions.length) {
        await tx.insert(rolePermission).values(t.permissions.map((permission) => ({ organizationId, roleId: r!.id, permission })));
      }
    }

    const temporaryPassword = admin.passwordHash ? undefined : `${randomToken(9)}-${randomToken(6)}`; // 20+ chars, URL-safe
    const [user] = await tx
      .insert(appUser)
      .values({
        organizationId,
        email: admin.email.toLowerCase(),
        displayName: admin.displayName,
        passwordHash: admin.passwordHash ?? (await this.passwords.hash(temporaryPassword!)),
        mustChangePassword: temporaryPassword !== undefined,
      })
      .returning({ id: appUser.id, email: appUser.email });

    await tx.insert(userRole).values({ organizationId, userId: user!.id, roleId: roleIds.get('clinic_admin')!, grantedBy: null });

    return temporaryPassword ? { userId: user!.id, email: user!.email, temporaryPassword } : { userId: user!.id, email: user!.email };
  }
}

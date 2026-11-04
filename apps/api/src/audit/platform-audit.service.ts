import { Injectable } from '@nestjs/common';
import type { Tx } from '../db/tenant-db.js';
import { platformAuditEvent } from '../db/schema.js';
import { redact } from './audit.service.js';

export interface PlatformAuditInput {
  action: string;
  actorType: 'anonymous' | 'platform' | 'system';
  actorLabel?: string | null;
  /** Named platform staff member (migration 0005); null for the API key, anonymous or system. */
  actorPlatformUserId?: string | null;
  outcome?: 'success' | 'denied' | 'failure';
  subjectType?: string;
  subjectId?: string;
  organizationId?: string | null;
  ip?: string | null;
  requestId?: string | null;
  metadata?: Record<string, unknown>;
}

/**
 * Platform audit trail (migration 0004): sign-up steps, review decisions, provisioning
 * runs, legal publications — events that happen before a tenant exists or across tenants.
 * Written inside the caller's platform-scoped transaction (TenantDb.withPlatform) so the
 * event commits with the change it describes. Append-only at the database.
 */
@Injectable()
export class PlatformAuditService {
  async record(tx: Tx, input: PlatformAuditInput): Promise<void> {
    await tx.insert(platformAuditEvent).values({
      action: input.action,
      actorType: input.actorType,
      actorLabel: input.actorLabel ?? null,
      actorPlatformUserId: input.actorPlatformUserId ?? null,
      outcome: input.outcome ?? 'success',
      subjectType: input.subjectType ?? null,
      subjectId: input.subjectId ?? null,
      organizationIdRef: input.organizationId ?? null,
      ip: input.ip ?? null,
      requestId: input.requestId ?? null,
      metadata: (redact(input.metadata ?? {}) as Record<string, unknown>) ?? {},
    });
  }
}

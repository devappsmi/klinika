import { ConflictException, Inject, Injectable, NotFoundException } from '@nestjs/common';
import { count, desc, eq, sql } from 'drizzle-orm';
import { AuditService } from '../audit/audit.service.js';
import { PlatformAuditService } from '../audit/platform-audit.service.js';
import { auditActor, type PlatformActor } from '../platform/platform-access.js';
import { legalDraftsAllowed } from '../config/env.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { isUniqueViolation } from '../db/pg-errors.js';
import { toCsv } from '../common/csv.js';
import { legalAcceptance, legalDocument, legalDocumentText } from '../db/schema.js';
import { TenantContext } from '../tenant/tenant-context.js';
import type { PublishLegalDto } from './legal.dto.js';
import { currentDocuments, invalidateLegalCache, pendingDocuments, textFor } from './legal.queries.js';

export interface CurrentLegalDocument {
  id: string;
  kind: 'tos' | 'dpa';
  version: string;
  effectiveFrom: Date;
  isDraft: boolean;
  title: string;
  locale: string;
  sha256: string;
}

export interface RequestMeta {
  ip?: string;
  userAgent?: string;
}

/**
 * ToS / DPA (ticket hpj). Versions are immutable rows; acceptance is evidence:
 * who (user + e-mail kept even if the account goes), when, which version, which exact text
 * (SHA-256 of what was shown, in the locale shown), from which IP and user agent.
 *
 * Acceptance is by the ORGANIZATION (the contracting party) through a user holding
 * `legal.accept`. While a current version is unaccepted, administrative actions are paused
 * (TenantScopeGuard → LEGAL_ACCEPTANCE_REQUIRED) but clinical work is not — a new contract
 * version must never stand between a clinician and a patient record (hpj AC-4).
 */
@Injectable()
export class LegalService {
  constructor(
    @Inject(TenantDb) private readonly db: TenantDb,
    @Inject(TenantContext) private readonly ctx: TenantContext,
    @Inject(AuditService) private readonly audit: AuditService,
    @Inject(PlatformAuditService) private readonly platformAudit: PlatformAuditService,
  ) {}

  allowDraft(): boolean {
    return legalDraftsAllowed();
  }

  // ---- public ----------------------------------------------------------------

  async current(locale: string): Promise<CurrentLegalDocument[]> {
    return this.db.withReferenceData((tx) => this.currentIn(tx, locale));
  }

  async currentIn(tx: Tx, locale: string): Promise<CurrentLegalDocument[]> {
    const docs = await currentDocuments(tx, { allowDraft: this.allowDraft() });
    const out: CurrentLegalDocument[] = [];
    for (const d of docs) {
      const text = await textFor(tx, d.id, locale);
      if (!text) continue;
      out.push({ id: d.id, kind: d.kind, version: d.version, effectiveFrom: d.effectiveFrom, isDraft: d.isDraft, title: text.title, locale: text.locale, sha256: text.sha256 });
    }
    return out;
  }

  async document(id: string, locale: string) {
    return this.db.withReferenceData(async (tx) => {
      const [doc] = await tx.select().from(legalDocument).where(eq(legalDocument.id, id)).limit(1);
      if (!doc) throw new NotFoundException({ code: 'LEGAL_DOCUMENT_NOT_FOUND' });
      const text = await textFor(tx, id, locale);
      if (!text) throw new NotFoundException({ code: 'LEGAL_DOCUMENT_NOT_FOUND' });
      return { id: doc.id, kind: doc.kind, version: doc.version, effectiveFrom: doc.effectiveFrom, isDraft: doc.isDraft, ...text };
    });
  }

  // ---- tenant ----------------------------------------------------------------

  async status(locale: string) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const pending = await pendingDocuments(tx, { allowDraft: this.allowDraft() });
      const pendingOut = [];
      for (const d of pending) {
        const text = await textFor(tx, d.id, locale);
        pendingOut.push({ id: d.id, kind: d.kind, version: d.version, effectiveFrom: d.effectiveFrom, isDraft: d.isDraft, title: text?.title ?? d.kind, locale: text?.locale ?? 'en', sha256: text?.sha256 ?? '' });
      }
      const accepted = await tx
        .select({ kind: legalDocument.kind, version: legalDocument.version, acceptedAt: legalAcceptance.acceptedAt, userEmail: legalAcceptance.userEmail })
        .from(legalAcceptance)
        .innerJoin(legalDocument, eq(legalDocument.id, legalAcceptance.documentId))
        .orderBy(desc(legalAcceptance.acceptedAt))
        .limit(20);
      return { pending: pendingOut, accepted, canAccept: p.permissions.has('legal.accept') };
    });
  }

  async accept(input: { documentIds: string[]; locale: string }, meta: RequestMeta) {
    const p = this.ctx.requirePrincipal();
    return this.db.withTenant(async (tx) => {
      const pending = await pendingDocuments(tx, { allowDraft: this.allowDraft() });
      if (pending.length === 0) return { accepted: [] as string[] };
      const asked = new Set(input.documentIds);
      const missing = pending.filter((d) => !asked.has(d.id));
      const pendingIds = new Set(pending.map((d) => d.id));
      const unknown = input.documentIds.filter((id) => !pendingIds.has(id));
      if (unknown.length) throw new ConflictException({ code: 'LEGAL_VERSION_CHANGED', message: 'A newer version is now in force. Reload and review it.' });
      if (missing.length) throw new ConflictException({ code: 'LEGAL_ACCEPT_INCOMPLETE', message: 'Every pending document must be accepted', missing: missing.map((d) => d.kind) });

      const [{ n }] = (await tx.select({ n: count() }).from(legalAcceptance)) as [{ n: number }];
      const context = Number(n) > 0 ? 'reacceptance' : 'first_login';
      for (const d of pending) {
        const text = await textFor(tx, d.id, input.locale);
        if (!text) throw new NotFoundException({ code: 'LEGAL_DOCUMENT_NOT_FOUND' });
        await tx
          .insert(legalAcceptance)
          .values({
            organizationId: sql`app.current_tenant_id()`,
            documentId: d.id,
            userId: p.userId,
            userEmail: p.email,
            locale: text.locale,
            textSha256: text.sha256,
            ip: meta.ip ?? null,
            userAgent: meta.userAgent?.slice(0, 300) ?? null,
            context,
          })
          .onConflictDoNothing();
        await this.audit.record(tx, { action: 'legal.accepted', category: 'legal', resourceType: 'legal_document', resourceId: d.id, newValue: { kind: d.kind, version: d.version, locale: text.locale, sha256: text.sha256, context } });
      }
      return { accepted: pending.map((d) => d.id) };
    });
  }

  /** Called by provisioning inside the new tenant's transaction (sign-up path, hpj AC-3). */
  async recordSignupAcceptance(tx: Tx, input: { userId: string; email: string; documentIds: string[]; locale: string; acceptedAt: Date; ip: string | null; userAgent: string | null }): Promise<void> {
    for (const documentId of input.documentIds) {
      const [doc] = await tx.select().from(legalDocument).where(eq(legalDocument.id, documentId)).limit(1);
      const text = await textFor(tx, documentId, input.locale);
      if (!doc || !text) throw new Error(`legal document ${documentId} vanished during provisioning`);
      await tx.insert(legalAcceptance).values({
        organizationId: sql`app.current_tenant_id()`,
        documentId,
        userId: input.userId,
        userEmail: input.email,
        acceptedAt: input.acceptedAt,
        locale: text.locale,
        textSha256: text.sha256,
        ip: input.ip,
        userAgent: input.userAgent?.slice(0, 300) ?? null,
        context: 'signup',
      });
      await this.audit.record(tx, { action: 'legal.accepted', category: 'legal', actorUserId: input.userId, actorType: 'user', resourceType: 'legal_document', resourceId: documentId, newValue: { kind: doc.kind, version: doc.version, locale: text.locale, sha256: text.sha256, context: 'signup', acceptedAt: input.acceptedAt } });
    }
  }

  /** Acceptance history of the caller's organization (hpj AC-5). */
  async acceptances() {
    return this.db.withTenant((tx) =>
      tx
        .select({
          id: legalAcceptance.id,
          acceptedAt: legalAcceptance.acceptedAt,
          kind: legalDocument.kind,
          version: legalDocument.version,
          locale: legalAcceptance.locale,
          textSha256: legalAcceptance.textSha256,
          userId: legalAcceptance.userId,
          userEmail: legalAcceptance.userEmail,
          ip: legalAcceptance.ip,
          userAgent: legalAcceptance.userAgent,
          context: legalAcceptance.context,
        })
        .from(legalAcceptance)
        .innerJoin(legalDocument, eq(legalDocument.id, legalAcceptance.documentId))
        .orderBy(desc(legalAcceptance.acceptedAt)),
    );
  }

  // ---- platform --------------------------------------------------------------

  async listAll() {
    return this.db.withReferenceData(async (tx) => {
      const docs = await tx.select().from(legalDocument).orderBy(legalDocument.kind, desc(legalDocument.effectiveFrom));
      const texts = await tx.select({ documentId: legalDocumentText.documentId, locale: legalDocumentText.locale, sha256: legalDocumentText.sha256 }).from(legalDocumentText);
      return docs.map((d) => ({ ...d, texts: texts.filter((t) => t.documentId === d.id).map(({ locale, sha256 }) => ({ locale, sha256 })) }));
    });
  }

  async publish(dto: PublishLegalDto, meta: RequestMeta & { requestId?: string }, actor: PlatformActor) {
    const publishedBy = actor.kind === 'staff' ? actor.email : 'platform-api';
    try {
      const doc = await this.db.withPlatform(async (tx) => {
        const [d] = await tx.insert(legalDocument).values({ kind: dto.kind, version: dto.version, effectiveFrom: dto.effectiveFrom, isDraft: dto.isDraft, publishedBy }).returning();
        await tx.insert(legalDocumentText).values(dto.texts.map((t) => ({ documentId: d!.id, locale: t.locale, title: t.title, body: t.body, sha256: '' })));
        await this.platformAudit.record(tx, {
          ...auditActor(actor),
          action: 'legal.published',
          subjectType: 'legal_document',
          subjectId: d!.id,
          ip: meta.ip,
          requestId: meta.requestId,
          metadata: { kind: dto.kind, version: dto.version, effectiveFrom: dto.effectiveFrom, isDraft: dto.isDraft, locales: dto.texts.map((t) => t.locale) },
        });
        return d!;
      });
      invalidateLegalCache();
      return doc;
    } catch (e) {
      if (isUniqueViolation(e)) throw new ConflictException({ code: 'LEGAL_VERSION_EXISTS', message: `${dto.kind} ${dto.version} already exists` });
      throw e;
    }
  }
}

const CSV_COLUMNS = ['acceptedAt', 'kind', 'version', 'locale', 'textSha256', 'userEmail', 'ip', 'userAgent', 'context'] as const;

/** Acceptance history as CSV (shared formula-injection guard in common/csv.ts). */
export function acceptancesToCsv(rows: Record<string, unknown>[]): string {
  return toCsv(CSV_COLUMNS, rows);
}

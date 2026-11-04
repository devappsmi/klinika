import { and, desc, eq, inArray, lte } from 'drizzle-orm';
import type { Tx } from '../db/tenant-db.js';
import { legalAcceptance, legalDocument, legalDocumentText, type LegalDocumentRow } from '../db/schema.js';

export type LegalKind = 'tos' | 'dpa';
export const LEGAL_KINDS: readonly LegalKind[] = ['tos', 'dpa'];

/**
 * The version of each document in force at `at`: latest effective_from ≤ at, ties broken
 * by publication time. Draft placeholders count only when allowed (never in production
 * unless LEGAL_ALLOW_DRAFT=on). Pure query, no tenant data — callable from any transaction.
 *
 * A tiny in-process cache keeps this off the hot path (it runs on every session resolve);
 * publishing a version clears it.
 */
let cache: { key: string; at: number; docs: LegalDocumentRow[] } | undefined;
const CACHE_MS = 30_000;

export function invalidateLegalCache(): void {
  cache = undefined;
}

export async function currentDocuments(tx: Tx, opts: { allowDraft: boolean; at?: Date }): Promise<LegalDocumentRow[]> {
  const now = Date.now();
  const key = `${opts.allowDraft}`;
  if (!opts.at && cache && cache.key === key && now - cache.at < CACHE_MS) return cache.docs;
  const at = opts.at ?? new Date();
  const conds = [lte(legalDocument.effectiveFrom, at)];
  if (!opts.allowDraft) conds.push(eq(legalDocument.isDraft, false));
  const docs = await tx
    .selectDistinctOn([legalDocument.kind])
    .from(legalDocument)
    .where(and(...conds))
    .orderBy(legalDocument.kind, desc(legalDocument.effectiveFrom), desc(legalDocument.publishedAt));
  if (!opts.at) cache = { key, at: now, docs };
  return docs;
}

/** Current documents the tenant of `tx` has NOT accepted. RLS scopes the acceptance lookup. */
export async function pendingDocuments(tx: Tx, opts: { allowDraft: boolean }): Promise<LegalDocumentRow[]> {
  const docs = await currentDocuments(tx, opts);
  if (docs.length === 0) return [];
  const accepted = await tx
    .select({ documentId: legalAcceptance.documentId })
    .from(legalAcceptance)
    .where(inArray(legalAcceptance.documentId, docs.map((d) => d.id)));
  const done = new Set(accepted.map((a) => a.documentId));
  return docs.filter((d) => !done.has(d.id));
}

export interface LegalText {
  locale: string;
  title: string;
  body: string;
  sha256: string;
}

/** Text in the best available locale: exact → language → en → anything. */
export async function textFor(tx: Tx, documentId: string, locale: string): Promise<LegalText | undefined> {
  const rows = await tx
    .select({ locale: legalDocumentText.locale, title: legalDocumentText.title, body: legalDocumentText.body, sha256: legalDocumentText.sha256 })
    .from(legalDocumentText)
    .where(eq(legalDocumentText.documentId, documentId));
  const lang = locale.split('-')[0];
  return rows.find((r) => r.locale === locale) ?? rows.find((r) => r.locale === lang) ?? rows.find((r) => r.locale === 'en') ?? rows[0];
}

/** Hash check without loading bodies (used to validate acceptance input). */
export async function textHashes(tx: Tx, documentIds: string[]): Promise<Map<string, Map<string, string>>> {
  if (documentIds.length === 0) return new Map();
  const rows = await tx
    .select({ documentId: legalDocumentText.documentId, locale: legalDocumentText.locale, sha256: legalDocumentText.sha256 })
    .from(legalDocumentText)
    .where(inArray(legalDocumentText.documentId, documentIds));
  const out = new Map<string, Map<string, string>>();
  for (const r of rows) {
    if (!out.has(r.documentId)) out.set(r.documentId, new Map());
    out.get(r.documentId)!.set(r.locale, r.sha256);
  }
  return out;
}


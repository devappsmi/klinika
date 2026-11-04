import { Inject, Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { and, asc, eq, isNull, lte, sql } from 'drizzle-orm';
import { getEnv } from '../config/env.js';
import { TenantDb, type Tx } from '../db/tenant-db.js';
import { emailOutbox, platformEmailOutbox } from '../db/schema.js';
import { SECRET_EMAIL_KEYS } from '../i18n/messages.js';
import { createTransport, type MailTransport } from './mail-transport.js';

const BATCH = 20;
const MAX_ATTEMPTS = 8;
const REMOVED = '[removed after delivery]';

interface Row {
  id: string;
  toEmail: string;
  data: Record<string, unknown>;
  attempts: number;
}

/**
 * Delivers both outboxes (WS-5): platform_email_outbox under platform scope, and each
 * tenant's email_outbox under that tenant's own context — the dispatcher never reads mail
 * across tenants in one transaction. Rows are claimed with FOR UPDATE SKIP LOCKED so
 * several API replicas can run it at once without double-sending.
 *
 * After delivery the one-time link is scrubbed from the stored copy (subject/text keep
 * everything else), so the outbox is not a vault of live tokens. Failures back off
 * exponentially (1 min → 1 h) and stop after 8 attempts with last_error kept for support.
 *
 * Scale note (WS-7): the tenant sweep visits each organization per tick. Fine for P1
 * volumes; replace with a pending-mail index or a dedicated worker (pg-boss) before it is not.
 */
@Injectable()
export class MailDispatcher implements OnModuleInit, OnModuleDestroy {
  private readonly log = new Logger('mail');
  readonly transport: MailTransport = createTransport();
  private timer?: NodeJS.Timeout;
  private running = false;

  constructor(@Inject(TenantDb) private readonly db: TenantDb) {}

  onModuleInit(): void {
    const every = getEnv().MAIL_POLL_SECONDS;
    if (every > 0) this.timer = setInterval(() => void this.runOnce(), every * 1000).unref();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
  }

  /** One delivery pass over both outboxes. Returns the number of e-mails sent. */
  async runOnce(): Promise<number> {
    if (this.running) return 0;
    this.running = true;
    try {
      let sent = await this.db.withPlatform((tx) => this.drain(tx, 'platform'));
      for (const org of await this.db.listDirectory()) {
        if (org.status === 'closed') continue;
        sent += await this.db.withTenantId(org.organizationId, (tx) => this.drain(tx, 'tenant'));
      }
      return sent;
    } catch (e) {
      this.log.error({ event: 'mail.dispatch_failed' }, (e as Error).message);
      return 0;
    } finally {
      this.running = false;
    }
  }

  private async drain(tx: Tx, which: 'platform' | 'tenant'): Promise<number> {
    const table = which === 'platform' ? platformEmailOutbox : emailOutbox;
    const rows = (await tx
      .select({ id: table.id, toEmail: table.toEmail, data: table.data, attempts: table.attempts })
      .from(table)
      .where(and(isNull(table.sentAt), lte(table.nextAttemptAt, new Date()), sql`${table.attempts} < ${MAX_ATTEMPTS}`))
      .orderBy(asc(table.createdAt))
      .limit(BATCH)
      .for('update', { skipLocked: true })) as Row[];
    let sent = 0;
    for (const row of rows) {
      const rendered = row.data.rendered as { subject?: string; text?: string } | undefined;
      try {
        if (!rendered?.subject || !rendered.text) throw new Error('outbox row has no rendered text');
        await this.transport.send({ to: row.toEmail, subject: rendered.subject, text: rendered.text });
        await tx.update(table).set({ sentAt: new Date(), attempts: row.attempts + 1, lastError: null, data: scrub(row.data) }).where(eq(table.id, row.id));
        sent++;
      } catch (e) {
        const attempts = row.attempts + 1;
        const backoffMs = Math.min(60 * 60_000, 60_000 * 2 ** (attempts - 1));
        await tx.update(table).set({ attempts, lastError: (e as Error).message.slice(0, 500), nextAttemptAt: new Date(Date.now() + backoffMs) }).where(eq(table.id, row.id));
        this.log.warn({ event: 'mail.delivery_failed', scope: which, attempts, outboxId: row.id }, (e as Error).message);
      }
    }
    return sent;
  }
}

export function scrub(data: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = { ...data };
  const rendered = { ...((data.rendered as Record<string, string> | undefined) ?? {}) };
  for (const key of SECRET_EMAIL_KEYS) {
    const secret = data[key];
    if (typeof secret !== 'string' || !secret) continue;
    out[key] = REMOVED;
    for (const part of ['subject', 'text'] as const) if (rendered[part]) rendered[part] = rendered[part].split(secret).join(REMOVED);
  }
  out.rendered = rendered;
  return out;
}

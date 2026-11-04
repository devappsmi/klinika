import { Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import type { Tx } from '../db/tenant-db.js';
import { emailOutbox } from '../db/schema.js';
import { getEnv } from '../config/env.js';
import { renderEmail, type EmailTemplate } from '../i18n/messages.js';

/**
 * Queues e-mails in email_outbox inside the caller's tenant transaction, so a reset
 * token and its e-mail commit together. A worker (WS-5/WS-7, graphile-worker/pg-boss per
 * ADR-001) delivers them. In development the link is also logged so you can click it.
 * The outbox row never contains the raw token's destination secret beyond the link itself.
 */
@Injectable()
export class MailerService {
  private readonly log = new Logger('mailer');

  async queue(tx: Tx, input: { to: string; template: EmailTemplate; data: Record<string, unknown>; locale?: string }): Promise<void> {
    // Rendered text travels with the row so the delivery worker needs no catalog of its own,
    // and the audit of what was sent is exact (ticket hpc AC-2).
    const rendered = renderEmail(input.template, input.data as Record<string, string | number>, input.locale ?? 'en');
    await tx.insert(emailOutbox).values({
      organizationId: sql`app.current_tenant_id()`,
      toEmail: input.to,
      template: input.template,
      data: { ...input.data, rendered },
    });
    if (getEnv().NODE_ENV !== 'production') {
      // Dev convenience only; production delivery is the worker's job.
      this.log.log({ event: 'mail.queued', template: input.template, to: input.to, data: input.data }, 'E-mail queued');
    }
  }
}

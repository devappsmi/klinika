import { Injectable, Logger } from '@nestjs/common';
import type { Tx } from '../db/tenant-db.js';
import { platformEmailOutbox } from '../db/schema.js';
import { getEnv } from '../config/env.js';
import { renderEmail, type EmailTemplate } from '../i18n/messages.js';

/**
 * Queues e-mails that are sent before (or without) a tenant — sign-up verification,
 * review outcome, welcome — into platform_email_outbox, inside the caller's platform
 * transaction. Rendered text travels with the row (same contract as the tenant Mailer).
 */
@Injectable()
export class PlatformMailer {
  private readonly log = new Logger('mailer');

  async queue(tx: Tx, input: { to: string; template: EmailTemplate; data: Record<string, string | number>; locale?: string }): Promise<void> {
    const locale = input.locale ?? 'en';
    const rendered = renderEmail(input.template, input.data, locale);
    await tx.insert(platformEmailOutbox).values({ toEmail: input.to, template: input.template, locale, data: { ...input.data, rendered } });
    if (getEnv().NODE_ENV === 'development') this.log.log({ event: 'mail.queued', scope: 'platform', template: input.template, to: input.to }, 'Platform e-mail queued');
  }
}

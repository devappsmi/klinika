import { Logger } from '@nestjs/common';
import nodemailer, { type Transporter } from 'nodemailer';
import { getEnv } from '../config/env.js';

export interface OutgoingMail {
  to: string;
  subject: string;
  text: string;
}

export interface MailTransport {
  readonly name: string;
  send(mail: OutgoingMail): Promise<void>;
}

/**
 * Development/test transport: writes the message to the log and keeps the last 200 in
 * memory (`sent`) so tests and local developers can follow links without an SMTP server.
 * NEVER selected in production unless MAIL_TRANSPORT=log is set on purpose.
 */
export class LogTransport implements MailTransport {
  readonly name = 'log';
  readonly sent: OutgoingMail[] = [];
  private readonly log = new Logger('mail');

  async send(mail: OutgoingMail): Promise<void> {
    this.sent.push(mail);
    if (this.sent.length > 200) this.sent.shift();
    if (getEnv().NODE_ENV !== 'test') this.log.log({ event: 'mail.delivered', transport: 'log', to: mail.to, subject: mail.subject }, `\n${mail.text}`);
  }
}

export class SmtpTransport implements MailTransport {
  readonly name = 'smtp';
  private readonly transporter: Transporter;

  constructor(url: string, private readonly from: string) {
    this.transporter = nodemailer.createTransport(url);
  }

  async send(mail: OutgoingMail): Promise<void> {
    await this.transporter.sendMail({ from: this.from, to: mail.to, subject: mail.subject, text: mail.text });
  }
}

export function createTransport(): MailTransport {
  const env = getEnv();
  return env.MAIL_TRANSPORT === 'smtp' ? new SmtpTransport(env.SMTP_URL!, env.MAIL_FROM) : new LogTransport();
}

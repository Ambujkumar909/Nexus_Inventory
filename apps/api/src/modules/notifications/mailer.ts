import nodemailer from 'nodemailer';
import type { Config } from '../../config';

export interface OutgoingEmail {
  to: string;
  subject: string;
  text: string;
}

/** Sends one email. Throws if the mail server refuses it; the outbox then retries later. */
export interface Mailer {
  readonly name: string;
  send(email: OutgoingEmail): Promise<void>;
}

/**
 * The default: nothing leaves the server. Each email is written to the API log
 * (with any sign-in link left out), so a team can try the app without a mail server.
 */
export function logMailer(log: (line: Record<string, unknown>) => void): Mailer {
  return {
    name: 'log',
    async send(email) {
      log({ event: 'mail.logged', to: email.to, subject: email.subject });
    },
  };
}

/** Keeps emails in memory, for tests. */
export function memoryMailer(): Mailer & { sent: OutgoingEmail[]; failNext: number } {
  const m = {
    name: 'memory',
    sent: [] as OutgoingEmail[],
    failNext: 0,
    async send(email: OutgoingEmail) {
      if (m.failNext > 0) {
        m.failNext -= 1;
        throw new Error('Mail server unavailable (test)');
      }
      m.sent.push(email);
    },
  };
  return m;
}

/** Sends through any SMTP server, for example the company's own or a relay. */
export function smtpMailer(url: string, from: string): Mailer {
  const transport = nodemailer.createTransport(url, { from });
  return {
    name: 'smtp',
    async send(email) {
      await transport.sendMail({ from, to: email.to, subject: email.subject, text: email.text });
    },
  };
}

export function createMailer(config: Config, log: (line: Record<string, unknown>) => void): Mailer {
  return config.MAIL_TRANSPORT === 'smtp' ? smtpMailer(config.SMTP_URL!, config.MAIL_FROM) : logMailer(log);
}

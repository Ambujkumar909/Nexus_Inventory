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

/**
 * The longest one send may take. A mail server that accepts the connection
 * and then goes quiet would otherwise hold the sender for up to ten minutes
 * (nodemailer's default), past the outbox lease, and hold up every email
 * behind it, sign-in links included.
 */
export const SMTP_TIMEOUT_MS = 30_000;

/** Sends through any SMTP server, for example the company's own or a relay. */
export function smtpMailer(url: string, from: string, opts: { timeoutMs?: number } = {}): Mailer {
  const timeoutMs = opts.timeoutMs ?? SMTP_TIMEOUT_MS;
  const transport = nodemailer.createTransport({ url, connectionTimeout: timeoutMs, greetingTimeout: timeoutMs, socketTimeout: timeoutMs }, { from });
  return {
    name: 'smtp',
    async send(email) {
      let timer: NodeJS.Timeout | undefined;
      const limit = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`The mail server did not answer within ${Math.round(timeoutMs / 1000)} seconds`)), timeoutMs * 2);
      });
      try {
        await Promise.race([transport.sendMail({ from, to: email.to, subject: email.subject, text: email.text }), limit]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

export function createMailer(config: Config, log: (line: Record<string, unknown>) => void): Mailer {
  return config.MAIL_TRANSPORT === 'smtp' ? smtpMailer(config.SMTP_URL!, config.MAIL_FROM) : logMailer(log);
}

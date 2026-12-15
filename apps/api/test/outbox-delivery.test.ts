/**
 * Sending queued email: a resend after a crash is the same message, and a
 * big backlog goes out several at a time instead of 20 every 5 seconds.
 */
import { createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { drainOutbox, enqueueEmail, memoryMailer, messageIdFor, smtpMailer, type Mailer, type OutgoingEmail } from '../src/modules/notifications';
import { deliverEmails, setup, type TestEnv } from './helpers';

let env: TestEnv;
beforeAll(async () => {
  env = await setup();
});
afterAll(() => env.close());

/** A tiny SMTP server that accepts everything and keeps each message's raw text. */
async function fakeSmtp() {
  const messages: string[] = [];
  let connections = 0;
  let open = 0;
  let mostOpen = 0;
  const sockets = new Set<Socket>();
  const server: Server = createServer((socket) => {
    sockets.add(socket);
    connections += 1;
    open += 1;
    mostOpen = Math.max(mostOpen, open);
    socket.on('close', () => {
      open -= 1;
      sockets.delete(socket);
    });
    socket.on('error', () => undefined);
    let buffer = '';
    let inData = false;
    socket.write('220 fake ESMTP\r\n');
    socket.on('data', (chunk) => {
      buffer += chunk.toString('utf8');
      for (;;) {
        if (inData) {
          const end = buffer.indexOf('\r\n.\r\n');
          if (end < 0) return;
          messages.push(buffer.slice(0, end));
          buffer = buffer.slice(end + 5);
          inData = false;
          socket.write('250 OK queued\r\n');
          continue;
        }
        const nl = buffer.indexOf('\r\n');
        if (nl < 0) return;
        const line = buffer.slice(0, nl);
        buffer = buffer.slice(nl + 2);
        const verb = line.slice(0, 4).toUpperCase();
        if (verb === 'EHLO' || verb === 'HELO') socket.write('250-fake\r\n250 8BITMIME\r\n');
        else if (verb === 'DATA') {
          inData = true;
          socket.write('354 go ahead\r\n');
        } else if (verb === 'QUIT') socket.end('221 bye\r\n');
        else socket.write('250 OK\r\n');
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const port = (server.address() as { port: number }).port;
  return {
    url: `smtp://127.0.0.1:${port}`,
    messages,
    stats: () => ({ connections, mostOpen }),
    close: () =>
      new Promise<void>((r) => {
        sockets.forEach((s) => s.destroy());
        server.close(() => r());
      }),
  };
}

const header = (raw: string, name: string) => new RegExp(`^${name}:\\s*(.+)$`, 'im').exec(raw)?.[1]?.trim();

describe('an email sent twice after a crash', () => {
  it('both copies carry the same key, so they are the same message', async () => {
    await deliverEmails(env);
    await enqueueEmail(env.db, { kind: 'request.approved', to: 'twice@corp.test', subject: 'Approved', body: 'Your request is approved.' });
    await enqueueEmail(env.db, { kind: 'request.approved', to: 'other@corp.test', subject: 'Approved', body: 'Your request is approved.' });
    const box = memoryMailer();
    await drainOutbox(env.db, box, 10, 300);
    // A crash between handing the email to the mail server and saving that it
    // went leaves it as it was while being sent: claimed, under a lease.
    await env.owner.query(`update email_outbox set status = 'SENDING', sent_at = null, lease_until = now() - interval '1 second' where to_address = 'twice@corp.test'`);
    await drainOutbox(env.db, box, 10, 300);
    const copies = box.sent.filter((m) => m.to === 'twice@corp.test');
    expect(copies.length).toBe(2);
    expect(copies[0]!.key).toBeTruthy();
    expect(copies[1]!.key).toBe(copies[0]!.key);
    const other = box.sent.find((m) => m.to === 'other@corp.test')!;
    expect(other.key).toBeTruthy();
    expect(other.key).not.toBe(copies[0]!.key);
  });

  it('through SMTP the key becomes the Message-ID, the same on every try and different for each email', async () => {
    const smtp = await fakeSmtp();
    try {
      const mailer = smtpMailer(smtp.url, 'Nexus Inventory <no-reply@corp.test>', { timeoutMs: 2_000 });
      const email: OutgoingEmail = { to: 'twice@corp.test', subject: 's', text: 't', key: 'nexus-outbox-42.1700000000000' };
      await mailer.send(email);
      await mailer.send(email);
      await mailer.send({ ...email, key: 'nexus-outbox-43.1700000000000' });
      const ids = smtp.messages.map((m) => header(m, 'Message-ID'));
      expect(ids[0]).toBe('<nexus-outbox-42.1700000000000@corp.test>');
      expect(ids[1]).toBe(ids[0]);
      expect(ids[2]).toBe('<nexus-outbox-43.1700000000000@corp.test>');
    } finally {
      await smtp.close();
    }
  });

  it('a Message-ID is built only from safe characters and the sender’s domain', () => {
    expect(messageIdFor('a b<c>@d', 'Nexus <no-reply@mail.corp.test>')).toBe('<a-b-c--d@mail.corp.test>');
    expect(messageIdFor('k', 'no-reply@corp.test')).toBe('<k@corp.test>');
    expect(messageIdFor('k', 'nobody')).toBe('<k@nexus.invalid>');
  });
});

describe('a big backlog', () => {
  it('one run sends far more than one batch, several at a time, never more than asked', async () => {
    await deliverEmails(env);
    for (let i = 0; i < 200; i++) await enqueueEmail(env.db, { kind: 'request.approved', to: `bulk${i}@corp.test`, subject: 'Approved', body: 'b' });
    const sent: string[] = [];
    let inFlight = 0;
    let most = 0;
    const slow: Mailer = {
      name: 'slow',
      async send(email) {
        inFlight += 1;
        most = Math.max(most, inFlight);
        await new Promise((r) => setTimeout(r, 50));
        inFlight -= 1;
        sent.push(email.to);
      },
    };
    const t0 = Date.now();
    const r = await drainOutbox(env.db, slow, 50, undefined, { concurrency: 5, budgetMs: 20_000 });
    const took = Date.now() - t0;
    expect(r.sent).toBe(200);
    expect(new Set(sent).size).toBe(200);
    expect(most).toBe(5);
    // One at a time this is at least 10 s (200 × 50 ms).
    expect(took).toBeLessThan(5_000);
    const left = await env.db.selectFrom('email_outbox').select((eb) => eb.fn.countAll<string>().as('n')).where('status', '!=', 'SENT').where('to_address', 'like', 'bulk%').executeTakeFirstOrThrow();
    expect(Number(left.n)).toBe(0);
  });

  it('stops claiming new batches once its time is up, and leaves the rest queued', async () => {
    await deliverEmails(env);
    for (let i = 0; i < 40; i++) await enqueueEmail(env.db, { kind: 'request.approved', to: `budget${i}@corp.test`, subject: 'Approved', body: 'b' });
    const slow: Mailer = { name: 'slow', send: () => new Promise((r) => setTimeout(r, 30)) };
    const r = await drainOutbox(env.db, slow, 10, undefined, { concurrency: 2, budgetMs: 1 });
    expect(r.sent).toBe(10);
    const queued = await env.db.selectFrom('email_outbox').select((eb) => eb.fn.countAll<string>().as('n')).where('status', '=', 'QUEUED').where('to_address', 'like', 'budget%').executeTakeFirstOrThrow();
    expect(Number(queued.n)).toBe(30);
    await drainOutbox(env.db, memoryMailer(), 100);
  });

  it('two workers sending at once with several each never send one email twice', async () => {
    await deliverEmails(env);
    for (let i = 0; i < 120; i++) await enqueueEmail(env.db, { kind: 'request.approved', to: `pair${i}@corp.test`, subject: 'Approved', body: 'b' });
    const sent: string[] = [];
    const slow: Mailer = {
      name: 'slow',
      async send(email) {
        await new Promise((r) => setTimeout(r, 5 + Math.random() * 20));
        sent.push(email.to);
      },
    };
    await Promise.all([
      drainOutbox(env.db, slow, 15, undefined, { concurrency: 4, budgetMs: 20_000 }),
      drainOutbox(env.db, slow, 15, undefined, { concurrency: 4, budgetMs: 20_000 }),
    ]);
    const mine = sent.filter((t) => t.startsWith('pair'));
    expect(mine).toHaveLength(120);
    expect(new Set(mine).size).toBe(120);
  });

  it('SMTP connections are kept open and shared, up to the number set', async () => {
    const smtp = await fakeSmtp();
    try {
      const mailer = smtpMailer(smtp.url, 'Nexus <no-reply@corp.test>', { timeoutMs: 2_000, connections: 3 });
      await Promise.all(Array.from({ length: 30 }, (_, i) => mailer.send({ to: `p${i}@corp.test`, subject: 's', text: 't', key: `k${i}` })));
      expect(smtp.messages).toHaveLength(30);
      expect(smtp.stats().mostOpen).toBeLessThanOrEqual(3);
      expect(smtp.stats().connections).toBeLessThanOrEqual(3);
    } finally {
      await smtp.close();
    }
  });

  it('sends 5 at a time unless set otherwise', () => {
    expect(loadConfig({ DATABASE_URL: 'postgres://x@localhost/x' }).MAIL_CONCURRENCY).toBe(5);
    expect(loadConfig({ DATABASE_URL: 'postgres://x@localhost/x', MAIL_CONCURRENCY: '12' }).MAIL_CONCURRENCY).toBe(12);
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x@localhost/x', MAIL_CONCURRENCY: '0' })).toThrow(/MAIL_CONCURRENCY/);
  });
});

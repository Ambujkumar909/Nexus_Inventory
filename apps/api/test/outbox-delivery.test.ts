/**
 * Sending queued email: a resend after a crash is the same message, and a
 * big backlog goes out several at a time instead of 20 every 5 seconds.
 */
import { createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { createMailer, drainOutbox, enqueueEmail, logMailer, memoryMailer, messageIdFor, smtpMailer, type Mailer, type OutgoingEmail } from '../src/modules/notifications';
import { sealAuditEvents } from '../src/modules/audit';
import { retryEmail } from '../src/modules/notifications/outbox';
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
    // The address is the last thing in the sender, even with an @ in the name or a space after it.
    expect(messageIdFor('k', 'it@first.test <no-reply@corp.test>')).toBe('<k@corp.test>');
    expect(messageIdFor('k', 'Nexus <no-reply@corp.test> ')).toBe('<k@corp.test>');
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

describe('the mail senders', () => {
  it('SMTP uses one connection unless told otherwise', async () => {
    const smtp = await fakeSmtp();
    try {
      const mailer = smtpMailer(smtp.url, 'Nexus <no-reply@corp.test>', { timeoutMs: 2_000 });
      await Promise.all(Array.from({ length: 6 }, (_, i) => mailer.send({ to: `one${i}@corp.test`, subject: 's', text: 't' })));
      expect(smtp.messages).toHaveLength(6);
      expect(smtp.stats().mostOpen).toBe(1);
      // Without a key, the mail library makes up its own Message-ID.
      expect(header(smtp.messages[0]!, 'Message-ID')).toMatch(/^<.+@.+>$/);
      expect(header(smtp.messages[0]!, 'From')).toBe('Nexus <no-reply@corp.test>');
      expect(header(smtp.messages[0]!, 'To')).toBe('one0@corp.test');
    } finally {
      await smtp.close();
    }
  });

  it('the log sender writes who and what, never the body', async () => {
    const lines: Record<string, unknown>[] = [];
    const m = logMailer((l) => lines.push(l));
    expect(m.name).toBe('log');
    await m.send({ to: 'a@corp.test', subject: 'Your sign-in link', text: 'https://secret' });
    expect(lines).toEqual([{ event: 'mail.logged', to: 'a@corp.test', subject: 'Your sign-in link' }]);
  });

  it('the settings pick the sender', () => {
    const base = { DATABASE_URL: 'postgres://x@localhost/x' };
    expect(createMailer(loadConfig(base), () => undefined).name).toBe('log');
    expect(createMailer(loadConfig({ ...base, MAIL_TRANSPORT: 'smtp', SMTP_URL: 'smtp://127.0.0.1:1' }), () => undefined).name).toBe('smtp');
  });

  it('the test sender fails as many times as asked, then sends', async () => {
    const m = memoryMailer();
    m.failNext = 2;
    await expect(m.send({ to: 'a', subject: 's', text: 't' })).rejects.toThrow();
    await expect(m.send({ to: 'a', subject: 's', text: 't' })).rejects.toThrow();
    await m.send({ to: 'a', subject: 's', text: 't' });
    expect(m.failNext).toBe(0);
    expect(m.sent).toHaveLength(1);
  });
});

describe('outbox details', () => {
  const row = (to: string) => env.db.selectFrom('email_outbox').selectAll().where('to_address', '=', to).executeTakeFirstOrThrow();

  it('cuts a long subject to 300 characters', async () => {
    await enqueueEmail(env.db, { kind: 'test', to: 'long@corp.test', subject: 'x'.repeat(400), body: 'b' });
    expect((await row('long@corp.test')).subject).toHaveLength(300);
  });

  it('a mail server error with no message is kept as “Unknown error”', async () => {
    await deliverEmails(env);
    await enqueueEmail(env.db, { kind: 'test', to: 'blank@corp.test', subject: 's', body: 'b' });
    const blank: Mailer = {
      name: 'blank',
      send: async () => {
        throw new Error('');
      },
    };
    expect(await drainOutbox(env.db, blank, 10)).toMatchObject({ retrying: 1 });
    expect((await row('blank@corp.test')).last_error).toBe('The email could not be sent.');
    const odd: Mailer = {
      name: 'odd',
      send: async () => {
        throw { code: 'ECONNRESET' };
      },
    };
    await env.owner.query(`update email_outbox set next_attempt_at = now() where to_address = 'blank@corp.test'`);
    await drainOutbox(env.db, odd, 10);
    expect((await row('blank@corp.test')).last_error).toBe('The mail server could not be reached.');
    await env.owner.query(`update email_outbox set next_attempt_at = now() where to_address = 'blank@corp.test'`);
    await drainOutbox(env.db, memoryMailer(), 10);
  });

  it('an expired email is given up on, unsent, saying why', async () => {
    await enqueueEmail(env.db, { kind: 'employee.sign_in', to: 'gone@corp.test', subject: 's', body: 'link', sensitive: true, expiresAt: new Date(Date.now() - 1000) });
    const box = memoryMailer();
    expect(await drainOutbox(env.db, box, 10)).toMatchObject({ expired: 1 });
    expect(await row('gone@corp.test')).toMatchObject({ status: 'FAILED', last_error: 'Not sent in time, so it was dropped.', body: '' });
    expect(box.sent.find((m) => m.to === 'gone@corp.test')).toBeUndefined();
  });

  it('only a failed email can be put back in the queue', async () => {
    await enqueueEmail(env.db, { kind: 'test', to: 'queued@corp.test', subject: 's', body: 'b' });
    const { id } = await row('queued@corp.test');
    expect(await retryEmail(env.db, String(id))).toBe('not_failed');
    expect((await row('queued@corp.test')).attempts).toBe(0);
    await drainOutbox(env.db, memoryMailer(), 100);
  });

  it('claims no more than the batch when urgent and ordinary emails are both waiting', async () => {
    await deliverEmails(env);
    for (let i = 0; i < 2; i++) {
      await enqueueEmail(env.db, { kind: 'employee.sign_in', to: `urgent${i}@corp.test`, subject: 's', body: 'b', expiresAt: new Date(Date.now() + 60_000) });
    }
    for (let i = 0; i < 10; i++) await enqueueEmail(env.db, { kind: 'test', to: `plain${i}@corp.test`, subject: 's', body: 'b' });
    const box = memoryMailer();
    expect(await drainOutbox(env.db, box, 5)).toMatchObject({ sent: 5 });
    expect(box.sent.map((m) => m.to)).toEqual(['urgent0@corp.test', 'urgent1@corp.test', 'plain0@corp.test', 'plain1@corp.test', 'plain2@corp.test']);
    const sending = await env.db.selectFrom('email_outbox').select('id').where('status', '=', 'SENDING').execute();
    expect(sending).toEqual([]);
    await drainOutbox(env.db, box, 100);
  });
});

describe('sealing in batches', () => {
  it('seals at most the batches asked for and leaves the rest queued', async () => {
    await sealAuditEvents(env.db);
    for (let i = 0; i < 30; i++) await enqueueEmail(env.db, { kind: 'test', to: `seal${i}@corp.test`, subject: 's', body: 'b' });
    await env.pool.query(`insert into asset_requests (id, employee_id, employee_name, type, reason) select 'REQ-S' || g, 'S' || g, 'S', 'PERMANENT', 'r' from generate_series(1, 25) g`);
    expect(await sealAuditEvents(env.db, 10, 2)).toBe(20);
    expect(Number((await env.owner.query('select count(*) from audit_unsealed')).rows[0].count)).toBeGreaterThan(0);
    expect(await sealAuditEvents(env.db, 10, 100)).toBeGreaterThan(0);
    expect(Number((await env.owner.query('select count(*) from audit_unsealed')).rows[0].count)).toBe(0);
  });
});

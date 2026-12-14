import net from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config';
import { MAX_ATTEMPTS, backoffMs, drainOutbox, enqueueEmail, memoryMailer, smtpMailer } from '../src/modules/notifications';
import { queueDueReminders } from '../src/modules/requests';
import { addAsset, deliverEmails, setup, signInAdmin, signInRoot, submitRequest, type Call, type TestEnv } from './helpers';

let env: TestEnv;
let root: Call;
let admin: Call;

beforeAll(async () => {
  env = await setup();
  root = await signInRoot(env);
  admin = (await signInAdmin(env, root, 'Nina Notify')).call;
});
afterAll(() => env.close());

const outbox = () => env.db.selectFrom('email_outbox').selectAll().orderBy('created_at').execute();

describe('request status emails', () => {
  it('emails the employee when a request is approved, handed over and returned', async () => {
    await deliverEmails(env);
    const unit = await addAsset(root);
    const r = await submitRequest(env, { email: 'status.person@corp.test', name: 'Priya Status' });
    await root('POST', `/api/requests/${r.id}/approve`);
    await admin('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id });
    await admin('POST', `/api/requests/${r.id}/return`, {});
    const sent = (await deliverEmails(env)).filter((m) => m.to === 'status.person@corp.test');
    expect(sent.map((m) => m.subject)).toEqual([
      `Your Laptop request ${r.id} is approved`,
      `A Laptop has been handed over to you (${r.id})`,
      `Return received for request ${r.id}`,
    ]);
    expect(sent[0]!.text).toContain('Hi Priya,');
    expect(sent[1]!.text).toContain(unit.service_id);
  });

  it('emails the reason when a request is rejected', async () => {
    const r = await submitRequest(env, { email: 'reject.person@corp.test' });
    await root('POST', `/api/requests/${r.id}/reject`, { reason: 'Budget is closed this quarter' });
    const [mail] = (await deliverEmails(env)).filter((m) => m.to === 'reject.person@corp.test');
    expect(mail!.text).toContain('Reason given: Budget is closed this quarter');
  });

  it('queues nothing when the change fails, so no email reports something that did not happen', async () => {
    const r = await submitRequest(env, { email: 'nope@corp.test' });
    await root('POST', `/api/requests/${r.id}/approve`);
    await deliverEmails(env);
    const scrapped = await addAsset(root);
    await root('POST', `/api/assets/${scrapped.id}/scrap`, {});
    expect((await admin('POST', `/api/requests/${r.id}/assign`, { assetId: scrapped.id })).statusCode).toBe(409);
    expect((await outbox()).filter((e) => e.to_address === 'nope@corp.test' && e.status === 'QUEUED')).toHaveLength(0);
  });

  it('sends nothing to employees when NOTIFY_EMPLOYEES is off', async () => {
    const e = await setup({ NOTIFY_EMPLOYEES: 'false' });
    try {
      const r2 = await signInRoot(e);
      const r = await submitRequest(e);
      await r2('POST', `/api/requests/${r.id}/approve`);
      expect(await e.db.selectFrom('email_outbox').selectAll().execute()).toHaveLength(0);
    } finally {
      await e.close();
    }
  });
});

describe('the outbox', () => {
  it('retries a failed send with growing waits, then gives up after the last try', async () => {
    await deliverEmails(env);
    await enqueueEmail(env.db, { kind: 'test', to: 'flaky@corp.test', subject: 'Hello', body: 'Body' });
    const box = memoryMailer();
    box.failNext = 1;
    const first = await drainOutbox(env.db, box);
    expect(first).toMatchObject({ sent: 0, retrying: 1 });
    let row = (await outbox()).find((e) => e.to_address === 'flaky@corp.test')!;
    expect(row).toMatchObject({ status: 'QUEUED', attempts: 1, last_error: 'Mail server unavailable (test)' });
    expect(Date.parse(row.next_attempt_at) - Date.now()).toBeGreaterThan(20_000);
    // Not due yet: nothing happens.
    expect(await drainOutbox(env.db, box)).toMatchObject({ sent: 0, retrying: 0 });

    // Make it due on every pass and fail it until it runs out of tries.
    box.failNext = 100;
    for (let i = 1; i < MAX_ATTEMPTS; i++) {
      await env.db.updateTable('email_outbox').set({ next_attempt_at: new Date(0).toISOString() }).where('id', '=', row.id).execute();
      await drainOutbox(env.db, box);
    }
    row = (await outbox()).find((e) => e.id === row.id)!;
    expect(row).toMatchObject({ status: 'FAILED', attempts: MAX_ATTEMPTS });
    expect(backoffMs(1)).toBe(30_000);
    expect(backoffMs(20)).toBe(60 * 60_000);
  });

  it('Root can see the outbox (without bodies) and send a failed email again; Admins cannot', async () => {
    const list = await root('GET', '/api/emails?status=FAILED');
    expect(list.statusCode).toBe(200);
    const failed = list.json().items.find((e: { to_address: string }) => e.to_address === 'flaky@corp.test');
    expect(failed).toBeTruthy();
    expect(failed).not.toHaveProperty('body');
    expect((await admin('GET', '/api/emails')).statusCode).toBe(403);
    expect((await root('POST', `/api/emails/${failed.id}/retry`)).statusCode).toBe(200);
    expect((await root('POST', `/api/emails/${failed.id}/retry`)).statusCode).toBe(409);
    expect((await deliverEmails(env)).map((m) => m.to)).toContain('flaky@corp.test');
  });

  it('two workers draining at once send each email exactly once', async () => {
    await deliverEmails(env);
    for (let i = 0; i < 60; i++) await enqueueEmail(env.db, { kind: 'test', to: `bulk${i}@corp.test`, subject: `n${i}`, body: 'x' });
    const a = memoryMailer();
    const b = memoryMailer();
    const c = memoryMailer();
    await Promise.all([drainOutbox(env.db, a, 25), drainOutbox(env.db, b, 25), drainOutbox(env.db, c, 25), drainOutbox(env.db, a, 25)]);
    await drainOutbox(env.db, b, 100);
    const all = [...a.sent, ...b.sent, ...c.sent].map((m) => m.to).filter((t) => t.startsWith('bulk'));
    expect(all).toHaveLength(60);
    expect(new Set(all).size).toBe(60);
  });

  it('a worker that died mid-send is taken over once its lease ends', async () => {
    await deliverEmails(env);
    await enqueueEmail(env.db, { kind: 'test', to: 'stuck@corp.test', subject: 's', body: 'b' });
    await env.db
      .updateTable('email_outbox')
      .set({ status: 'SENDING', attempts: 1, lease_until: new Date(Date.now() + 60_000).toISOString() })
      .where('to_address', '=', 'stuck@corp.test')
      .execute();
    expect((await deliverEmails(env)).map((m) => m.to)).not.toContain('stuck@corp.test');
    await env.db.updateTable('email_outbox').set({ lease_until: new Date(Date.now() - 1000).toISOString() }).where('to_address', '=', 'stuck@corp.test').execute();
    expect((await deliverEmails(env)).map((m) => m.to)).toContain('stuck@corp.test');
  });

  it('the same dedupe key queues one email only', async () => {
    expect(await enqueueEmail(env.db, { kind: 't', to: 'once@corp.test', subject: 's', body: 'b', dedupeKey: 'once-key' })).toBe(true);
    expect(await enqueueEmail(env.db, { kind: 't', to: 'once@corp.test', subject: 's', body: 'b', dedupeKey: 'once-key' })).toBe(false);
  });

  it('an expired sign-in email is given up on unsent, and its body wiped', async () => {
    await enqueueEmail(env.db, { kind: 't', to: 'late@corp.test', subject: 's', body: 'secret link', sensitive: true, expiresAt: new Date(Date.now() - 1000) });
    expect((await deliverEmails(env)).map((m) => m.to)).not.toContain('late@corp.test');
    const row = (await outbox()).find((e) => e.to_address === 'late@corp.test')!;
    expect(row).toMatchObject({ status: 'FAILED', body: '' });
  });
});

describe('due reminders', () => {
  it('reminds before a temporary loan is due and once more when overdue, never twice', async () => {
    const unit = await addAsset(root);
    const day = (d: number) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
    const r = await submitRequest(env, { type: 'TEMPORARY', returnDate: day(1), email: 'due.person@corp.test' });
    await root('POST', `/api/requests/${r.id}/approve`);
    await admin('POST', `/api/requests/${r.id}/assign`, { assetId: unit.id });
    await deliverEmails(env);

    expect((await queueDueReminders(env.db, env.config)).queued).toBeGreaterThanOrEqual(1);
    expect((await queueDueReminders(env.db, env.config)).queued).toBe(0);
    let mails = (await deliverEmails(env)).filter((m) => m.to === 'due.person@corp.test');
    expect(mails.map((m) => m.subject)).toEqual([`Reminder: please return your Laptop by ${day(1)}`]);

    // Three days later it is overdue.
    await queueDueReminders(env.db, env.config, new Date(Date.now() + 3 * 86_400_000));
    await queueDueReminders(env.db, env.config, new Date(Date.now() + 4 * 86_400_000));
    mails = (await deliverEmails(env)).filter((m) => m.to === 'due.person@corp.test');
    expect(mails.map((m) => m.subject)).toEqual([`Your Laptop was due back on ${day(1)}`]);
  });
});

describe('SMTP adapter', () => {
  it('speaks SMTP to a mail server (a fake one in this test)', async () => {
    const received: string[] = [];
    const server = net.createServer((sock) => {
      let data = false;
      let buf = '';
      sock.write('220 fake.test ESMTP\r\n');
      sock.on('data', (chunk) => {
        buf += chunk.toString();
        let i: number;
        while ((i = buf.indexOf('\r\n')) >= 0) {
          const line = buf.slice(0, i);
          buf = buf.slice(i + 2);
          if (data) {
            if (line === '.') {
              data = false;
              sock.write('250 OK queued\r\n');
            } else received.push(line);
            continue;
          }
          const cmd = line.slice(0, 4).toUpperCase();
          if (cmd === 'EHLO' || cmd === 'HELO') sock.write('250-fake.test\r\n250 OK\r\n');
          else if (cmd === 'MAIL' || cmd === 'RCPT') sock.write('250 OK\r\n');
          else if (cmd === 'DATA') {
            data = true;
            sock.write('354 go\r\n');
          } else if (cmd === 'QUIT') {
            sock.write('221 bye\r\n');
            sock.end();
          } else sock.write('250 OK\r\n');
        }
      });
    });
    await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
    const port = (server.address() as net.AddressInfo).port;
    try {
      const mailer = smtpMailer(`smtp://127.0.0.1:${port}?ignoreTLS=true`, 'Nexus <no-reply@nexus.test>');
      await mailer.send({ to: 'someone@corp.test', subject: 'Hello there', text: 'Plain body' });
      const msg = received.join('\n');
      expect(msg).toContain('Subject: Hello there');
      expect(msg).toContain('To: someone@corp.test');
      expect(msg).toContain('Plain body');
    } finally {
      server.close();
    }
  });

  it('refuses to start with MAIL_TRANSPORT=smtp and no SMTP_URL', () => {
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', MAIL_TRANSPORT: 'smtp' })).toThrow(/SMTP_URL/);
    expect(() => loadConfig({ DATABASE_URL: 'postgres://x', APP_TIME_ZONE: 'Mars/Base' })).toThrow(/APP_TIME_ZONE/);
  });
});

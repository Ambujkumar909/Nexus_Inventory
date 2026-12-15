import { sql } from 'kysely';
import type { EmailStatus } from '@nexus/shared';
import type { Db, Executor } from '../../db/database';
import type { Mailer } from './mailer';

export interface QueuedEmail {
  kind: string;
  to: string;
  subject: string;
  body: string;
  /** The body holds a secret link: it is wiped once sent and never shown in the app. */
  sensitive?: boolean;
  /** At most one email is ever queued with the same key. */
  dedupeKey?: string;
  /** Not worth sending after this time. */
  expiresAt?: Date;
}

/** The longest an email can be tried before it is marked failed. */
export const MAX_ATTEMPTS = 8;
/**
 * How long one worker may hold an email before another may take it over. It
 * is renewed just before each send, and a send gives up well before it ends
 * (see SMTP_TIMEOUT_MS in mailer.ts), so a live worker never loses one mid-send.
 */
const LEASE_MS = 2 * 60_000;

/**
 * Queues an email in the caller's transaction, so it goes out only if the change
 * it reports is saved. Returns false when the dedupe key was already used.
 */
export async function enqueueEmail(db: Executor, email: QueuedEmail): Promise<boolean> {
  const res = await db
    .insertInto('email_outbox')
    .values({
      kind: email.kind,
      to_address: email.to,
      subject: email.subject.slice(0, 300),
      body: email.body,
      sensitive: email.sensitive ?? false,
      dedupe_key: email.dedupeKey ?? null,
      expires_at: email.expiresAt?.toISOString() ?? null,
    })
    .onConflict((oc) => oc.column('dedupe_key').doNothing())
    .executeTakeFirst();
  return (res.numInsertedOrUpdatedRows ?? 0n) > 0n;
}

/** Wait before the next try: 30s, 1m, 2m ... capped at one hour. */
export const backoffMs = (attempts: number) => Math.min(60 * 60_000, 30_000 * 2 ** Math.max(0, attempts - 1));

export interface DrainResult {
  sent: number;
  failed: number;
  retrying: number;
  expired: number;
}

export interface DrainOptions {
  /** How many emails are sent at once. */
  concurrency?: number;
  /** Keep claiming batches while they come back full, for up to this long. 0: one batch. */
  budgetMs?: number;
  /** Called with the mail server's own error, for the server log. Staff only ever see a plain summary. */
  onSendError?: (err: unknown, emailId: string) => void;
}

/**
 * What staff see on the Emails screen when a send fails: a plain summary of the
 * mail server's answer. The server's own error text goes to the log only.
 */
export function plainMailError(err: unknown): string {
  const e = (err ?? {}) as { code?: string; responseCode?: number };
  const code = e.code ?? '';
  const status = typeof e.responseCode === 'number' ? e.responseCode : 0;
  if (code === 'EAUTH') return 'The mail server did not accept the sending account. Check the mail settings.';
  if (code === 'EENVELOPE' || status === 550 || status === 551 || status === 553) return 'The mail server did not accept this address.';
  if (status === 552) return 'The mail server refused the email because it is too large.';
  if (status >= 400 && status < 500) return 'The mail server asked to try again later.';
  if (['ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'ECONNREFUSED', 'ENOTFOUND', 'EDNS', 'ECONNRESET', 'ETLS'].includes(code)) {
    return 'The mail server could not be reached.';
  }
  return 'The email could not be sent.';
}

/**
 * Sends what is due. Each API container can run this at once: an email is
 * claimed with FOR UPDATE SKIP LOCKED and a lease, so it is sent by one worker
 * only, and one whose worker died is picked up again when its lease ends.
 */
export async function drainOutbox(db: Db, mailer: Mailer, batch = 20, leaseMs = LEASE_MS, opts: DrainOptions = {}): Promise<DrainResult> {
  const result: DrainResult = { sent: 0, failed: 0, retrying: 0, expired: 0 };
  const concurrency = Math.max(1, opts.concurrency ?? 1);
  const started = Date.now();

  // Expired emails (a sign-in link nobody can use any more) are given up on, unsent.
  const expired = await db
    .updateTable('email_outbox')
    .set({ status: 'FAILED', last_error: 'Not sent in time, so it was dropped.', lease_until: null, body: sql<string>`CASE WHEN sensitive THEN '' ELSE body END` })
    .where('status', 'in', ['QUEUED', 'SENDING'])
    .where('expires_at', '<=', sql<string>`now()`)
    .where((eb) => eb.or([eb('status', '=', 'QUEUED'), eb('lease_until', '<=', sql<string>`now()`)]))
    .executeTakeFirst();
  result.expired = Number(expired.numUpdatedRows);

  for (;;) {
    const claimed = await claimBatch(db, batch, leaseMs);
    // A few at a time; each worker takes the next email in the order claimed.
    let next = 0;
    const worker = async () => {
      while (next < claimed.length) await sendOne(db, mailer, claimed[next++]!, leaseMs, result, opts.onSendError);
    };
    await Promise.all(Array.from({ length: Math.min(concurrency, claimed.length) }, worker));
    if (claimed.length < batch || Date.now() - started >= (opts.budgetMs ?? 0)) break;
  }
  return result;
}

type Claimed = { id: string; to_address: string; subject: string; body: string; attempts: number; sensitive: boolean; created_at: string | Date };

async function claimBatch(db: Db, batch: number, leaseMs: number): Promise<Claimed[]> {
  return db.transaction().execute(async (trx) => {
    const dueQuery = (urgent: boolean, limit: number) =>
      trx
        .selectFrom('email_outbox')
        .select('id')
        .where((eb) =>
          eb.or([
            eb.and([eb('status', '=', 'QUEUED'), eb('next_attempt_at', '<=', sql<string>`now()`)]),
            eb.and([eb('status', '=', 'SENDING'), eb('lease_until', '<=', sql<string>`now()`)]),
          ]),
        )
        .where('expires_at', urgent ? 'is not' : 'is', null)
        .orderBy('next_attempt_at')
        .limit(limit)
        .forUpdate()
        .skipLocked()
        .execute();
    // Emails that stop working (sign-in links, password resets) go first, so a
    // backlog of status emails can't hold one until it has expired.
    const urgent = await dueQuery(true, batch);
    const due = urgent.length < batch ? [...urgent, ...(await dueQuery(false, batch - urgent.length))] : urgent;
    if (due.length === 0) return [];
    const rows = await trx
      .updateTable('email_outbox')
      .set({
        status: 'SENDING',
        attempts: sql<number>`attempts + 1`,
        lease_until: sql<string>`now() + ${leaseMs} * interval '1 millisecond'`,
      })
      .where(
        'id',
        'in',
        due.map((d) => d.id),
      )
      .returning(['id', 'to_address', 'subject', 'body', 'attempts', 'sensitive', 'created_at'])
      .execute();
    // In the order they were picked (urgent first, then oldest), not the order the update returned them.
    const order = new Map(due.map((d, i) => [String(d.id), i]));
    return (rows as Claimed[]).sort((a, b) => order.get(String(a.id))! - order.get(String(b.id))!);
  });
}

async function sendOne(db: Db, mailer: Mailer, email: Claimed, leaseMs: number, result: DrainResult, onSendError?: DrainOptions['onSendError']): Promise<void> {
  // The lease was taken for the whole batch. Renew it just before this send,
  // and skip the email if its lease ran out while earlier ones were sent and
  // another worker has claimed it since (its attempt count moved on).
  const still = await db
    .updateTable('email_outbox')
    .set({ lease_until: sql<string>`now() + ${leaseMs} * interval '1 millisecond'` })
    .where('id', '=', email.id)
    .where('status', '=', 'SENDING')
    .where('attempts', '=', email.attempts)
    .executeTakeFirst();
  if (Number(still.numUpdatedRows) === 0) return;
  try {
    await mailer.send({ to: email.to_address, subject: email.subject, text: email.body, key: `nexus-outbox-${email.id}.${new Date(email.created_at).getTime()}` });
    await db
      .updateTable('email_outbox')
      .set({
        status: 'SENT',
        sent_at: sql<string>`now()`,
        lease_until: null,
        last_error: null,
        ...(email.sensitive ? { body: '' } : {}),
      })
      .where('id', '=', email.id)
      .where('status', '=', 'SENDING')
      .where('attempts', '=', email.attempts)
      .execute();
    result.sent += 1;
  } catch (err) {
    onSendError?.(err, email.id);
    const message = plainMailError(err);
    const giveUp = email.attempts >= MAX_ATTEMPTS;
    await db
      .updateTable('email_outbox')
      .set({
        status: giveUp ? 'FAILED' : 'QUEUED',
        lease_until: null,
        last_error: message,
        next_attempt_at: sql<string>`now() + ${backoffMs(email.attempts)} * interval '1 millisecond'`,
        ...(giveUp && email.sensitive ? { body: '' } : {}),
      })
      .where('id', '=', email.id)
      .where('status', '=', 'SENDING')
      .where('attempts', '=', email.attempts)
      .execute();
    if (giveUp) result.failed += 1;
    else result.retrying += 1;
  }
}

export interface OutboxRow {
  id: string;
  kind: string;
  to_address: string;
  subject: string;
  status: EmailStatus;
  attempts: number;
  last_error: string | null;
  created_at: string;
  sent_at: string | null;
  next_attempt_at: string;
}

export async function listOutbox(db: Executor, opts: { status?: EmailStatus; page: number; pageSize: number; hideTo?: string | null }) {
  let q = db.selectFrom('email_outbox');
  if (opts.status) q = q.where('status', '=', opts.status);
  // Email to the Super Admin is listed only for the Super Admin.
  if (opts.hideTo) q = q.where(sql`lower(to_address)`, '<>', opts.hideTo.toLowerCase());
  const [rows, count] = await Promise.all([
    q
      .select(['id', 'kind', 'to_address', 'subject', 'status', 'attempts', 'last_error', 'created_at', 'sent_at', 'next_attempt_at'])
      .orderBy('created_at', 'desc')
      .orderBy('id', 'desc')
      .limit(opts.pageSize)
      .offset((opts.page - 1) * opts.pageSize)
      .execute(),
    q.select((eb) => eb.fn.countAll<string>().as('n')).executeTakeFirstOrThrow(),
  ]);
  return { rows: rows as OutboxRow[], total: Number(count.n) };
}

/** Puts a failed email back in the queue, now. Sensitive emails can't be retried (their link is gone). */
export async function retryEmail(db: Executor, id: string): Promise<'retried' | 'missing' | 'not_failed' | 'sensitive'> {
  const row = await db.selectFrom('email_outbox').select(['status', 'sensitive']).where('id', '=', id).executeTakeFirst();
  if (!row) return 'missing';
  if (row.sensitive) return 'sensitive';
  const res = await db
    .updateTable('email_outbox')
    .set({ status: 'QUEUED', attempts: 0, next_attempt_at: sql<string>`now()`, last_error: null })
    .where('id', '=', id)
    .where('status', '=', 'FAILED')
    .executeTakeFirst();
  return Number(res.numUpdatedRows) > 0 ? 'retried' : 'not_failed';
}

export async function purgeOldEmails(db: Executor, days = 90): Promise<number> {
  const res = await db
    .deleteFrom('email_outbox')
    .where('status', 'in', ['SENT', 'FAILED'])
    .where('created_at', '<', sql<string>`now() - ${days} * interval '1 day'`)
    .executeTakeFirst();
  return Number(res.numDeletedRows);
}

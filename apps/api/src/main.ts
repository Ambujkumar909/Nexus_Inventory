import { buildApp } from './app';
import { loadConfig } from './config';
import { createDb, createPool } from './db/database';
import { migrate } from './db/migrator';
import { foldAssetCounts } from './modules/assets';
import { sealAuditEvents } from './modules/audit';
import { purgeExpiredEmployeeSessions } from './modules/employees';
import { purgeExpiredResetTokens, purgeExpiredSessions } from './modules/identity';
import { createMailer, drainOutbox, purgeOldEmails } from './modules/notifications';
import { queueDueReminders } from './modules/requests';
import { purgeExpiredRateLimits } from './platform/rate-limit';

async function main() {
  const config = loadConfig();
  const pool = createPool(config.DATABASE_URL, {
    max: config.DB_POOL_MAX,
    statementTimeoutMs: config.DB_STATEMENT_TIMEOUT_MS,
    connectTimeoutMs: config.DB_CONNECT_TIMEOUT_MS,
    onIdleError: (err) => console.warn(JSON.stringify({ level: 40, msg: 'database connection dropped while idle; it will be replaced', err: err.message })),
  });
  const db = createDb(pool);

  if (process.env.MIGRATE_ON_START !== 'false') {
    const result = await migrate(pool, undefined, (m) => console.log(m));
    console.log(`Database schema is up to date (${result.applied.length} new migration(s)).`);
  }

  const app = await buildApp({ config, db });
  const hourly = () => {
    purgeExpiredSessions(db).catch((err) => app.log.warn({ err }, 'session cleanup failed'));
    purgeExpiredEmployeeSessions(db).catch((err) => app.log.warn({ err }, 'employee session cleanup failed'));
    purgeExpiredResetTokens(db).catch((err) => app.log.warn({ err }, 'reset link cleanup failed'));
    purgeExpiredRateLimits(db).catch((err) => app.log.warn({ err }, 'rate limit cleanup failed'));
    purgeOldEmails(db).catch((err) => app.log.warn({ err }, 'email cleanup failed'));
    queueDueReminders(db, config).catch((err) => app.log.warn({ err }, 'due reminders failed'));
  };
  const sweep = setInterval(hourly, 60 * 60_000);
  setTimeout(hourly, 30_000).unref();

  // Sends queued email. Every container runs this; claims and leases stop doubles.
  const mailer = createMailer(config, (line) => app.log.info(line, 'email (not sent: MAIL_TRANSPORT=log)'));
  let draining = false;
  const mail = setInterval(() => {
    if (draining) return;
    draining = true;
    // Batches of 50, a few at a time, for up to 4 s, then the next tick.
    drainOutbox(db, mailer, 50, undefined, {
      concurrency: config.MAIL_CONCURRENCY,
      budgetMs: 4_000,
      onSendError: (err, emailId) => app.log.warn({ err, emailId }, 'mail server refused an email'),
    })
      .then((r) => {
        if (r.failed) app.log.warn({ event: 'mail.failed', count: r.failed }, 'emails failed for good');
        if (r.retrying) app.log.warn({ event: 'mail.retrying', count: r.retrying }, 'emails will be retried');
      })
      .catch((err) => app.log.warn({ err }, 'sending email failed'))
      .finally(() => {
        draining = false;
      });
  }, 5_000);
  // Seals new audit events into the hash chain. Every container may run this;
  // the database lets one seal at a time.
  let sealing = false;
  const seal = setInterval(() => {
    if (sealing) return;
    sealing = true;
    sealAuditEvents(db)
      .catch((err) => app.log.warn({ err }, 'sealing audit events failed'))
      .finally(() => {
        sealing = false;
      });
  }, 5_000);
  // Unit counts stay exact without this; folding only keeps the pending changes short.
  const fold = setInterval(() => {
    foldAssetCounts(db).catch((err) => app.log.warn({ err }, 'unit count folding failed'));
  }, 5_000);

  const shutdown = async (signal: string) => {
    app.log.info(`${signal} received, shutting down`);
    clearInterval(sweep);
    clearInterval(mail);
    clearInterval(fold);
    clearInterval(seal);
    await app.close();
    await db.destroy();
    process.exit(0);
  };
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
  process.on('SIGINT', () => void shutdown('SIGINT'));

  await app.listen({ host: config.HOST, port: config.PORT });
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});

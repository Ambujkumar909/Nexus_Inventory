import { buildApp } from './app';
import { loadConfig } from './config';
import { createDb, createPool } from './db/database';
import { migrate } from './db/migrator';
import { purgeExpiredSessions } from './modules/identity';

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
  const sweep = setInterval(() => {
    purgeExpiredSessions(db).catch((err) => app.log.warn({ err }, 'session cleanup failed'));
  }, 60 * 60_000);

  const shutdown = async (signal: string) => {
    app.log.info(`${signal} received, shutting down`);
    clearInterval(sweep);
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

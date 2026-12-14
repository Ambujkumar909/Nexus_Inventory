import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Config } from './config';
import type { Db } from './db/database';
import { registerCsrfGuard } from './platform/csrf';
import type { ModuleDeps } from './platform/deps';
import { registerErrorHandler } from './platform/errors';
import './platform/types';
import { assetsModule } from './modules/assets';
import { custodyModule } from './modules/custody';
import { eventsModule } from './modules/events';
import { identityModule } from './modules/identity';
import { importsModule } from './modules/imports';
import { reportingModule } from './modules/reporting';
import { requestsModule } from './modules/requests';
import { revisionsModule } from './modules/revisions';

export interface BuildOptions {
  config: Config;
  db: Db;
  logger?: boolean;
}

/** Wires the modules into one Fastify app. Each module mounts its own routes. */
export async function buildApp({ config, db, logger = true }: BuildOptions): Promise<FastifyInstance> {
  const app = Fastify({
    logger: logger ? { level: config.LOG_LEVEL, redact: ['req.headers.cookie', 'req.headers.authorization'] } : false,
    // Trust only the configured number of proxies (nginx) for the client IP.
    trustProxy: (_address: string, hop: number) => hop < config.TRUST_PROXY,
    bodyLimit: 1024 * 1024,
  });

  app.decorateRequest('actor', null);
  app.decorateRequest('sessionId', null);

  // Record every route and the guard it uses, so a test can check that no
  // route is left unguarded by mistake (see test/security.test.ts).
  const routeTable: { method: string; url: string; preHandler: unknown }[] = [];
  app.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) {
      if (method !== 'HEAD') routeTable.push({ method, url: r.url, preHandler: r.preHandler });
    }
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false });
  registerErrorHandler(app);
  registerCsrfGuard(app);

  app.addHook('onSend', async (_request, reply) => {
    reply.header('Cache-Control', 'no-store');
    reply.header('X-Content-Type-Options', 'nosniff');
  });

  // Polled every few seconds by Docker and nginx: log only failures.
  app.get('/api/health', { logLevel: 'warn' }, async () => {
    await sql`select 1`.execute(db);
    return { ok: true };
  });

  const deps: ModuleDeps = { db, config };
  const guards = identityModule(app, deps);
  app.decorate('routeAccess', () =>
    routeTable.map(({ method, url, preHandler }) => ({
      method,
      url,
      access: [preHandler].flat().includes(guards.requireRoot)
        ? ('root' as const)
        : [preHandler].flat().includes(guards.requireUser)
          ? ('user' as const)
          : ('public' as const),
    })),
  );
  assetsModule(app, deps, guards);
  requestsModule(app, deps, guards);
  custodyModule(app, deps, guards);
  revisionsModule(app, deps, guards);
  importsModule(app, deps, guards);
  reportingModule(app, deps, guards);
  eventsModule(app, deps, guards);

  return app;
}

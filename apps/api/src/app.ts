import cookie from '@fastify/cookie';
import rateLimit from '@fastify/rate-limit';
import Fastify, { type FastifyInstance } from 'fastify';
import { sql } from 'kysely';
import type { Config } from './config';
import type { Db } from './db/database';
import { runWithActor } from './platform/context';
import { registerCsrfGuard } from './platform/csrf';
import { ChangeSignal } from './platform/changes';
import { postgresRateLimitStore } from './platform/rate-limit';
import type { ModuleDeps } from './platform/deps';
import { registerErrorHandler } from './platform/errors';
import './platform/types';
import { assetsModule } from './modules/assets';
import { auditModule } from './modules/audit';
import { bulkModule } from './modules/bulk';
import { custodyModule } from './modules/custody';
import { employeesModule } from './modules/employees';
import { eventsModule } from './modules/events';
import { identityModule } from './modules/identity';
import { importsModule } from './modules/imports';
import { notificationsModule } from './modules/notifications';
import { offboardingModule } from './modules/offboarding';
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

  // Every request runs in its own context, so database writes made while
  // handling it are tagged with who made them (see platform/context.ts).
  app.addHook('onRequest', (request, _reply, done) => {
    runWithActor({ t: 'public', ip: request.ip }, done, request.method !== 'GET' && request.method !== 'HEAD');
  });
  app.decorateRequest('sessionId', null);
  app.decorateRequest('employee', null);

  // Record every route and the guard it uses, so a test can check that no
  // route is left unguarded by mistake (see test/security.test.ts).
  const routeTable: { method: string; url: string; preHandler: unknown }[] = [];
  app.addHook('onRoute', (r) => {
    for (const method of [r.method].flat()) {
      if (method !== 'HEAD') routeTable.push({ method, url: r.url, preHandler: r.preHandler });
    }
  });

  await app.register(cookie);
  await app.register(rateLimit, { global: false, store: postgresRateLimitStore(db) });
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

  const changes = new ChangeSignal();
  // This container's own writes count as changes at once, before the database's
  // notification arrives, so a user always reads back what they just did.
  // Sign-ins and the public form never change units, so they leave the cache alone.
  app.addHook('onResponse', async (request, reply) => {
    if (request.method === 'GET' || request.method === 'HEAD' || reply.statusCode >= 400) return;
    const url = request.routeOptions.url ?? '';
    if (url.startsWith('/api/auth/') || url.startsWith('/api/public/')) return;
    changes.bump();
  });
  const deps: ModuleDeps = { db, config, changes };
  const guards = identityModule(app, deps);
  const { requireEmployee } = employeesModule(app, deps, guards);
  app.decorate('routeAccess', () =>
    routeTable.map(({ method, url, preHandler }) => {
      const handlers = [preHandler].flat();
      return {
        method,
        url,
        access: handlers.includes(guards.requireRoot)
          ? ('root' as const)
          : handlers.includes(guards.requireUser)
            ? ('user' as const)
            : handlers.includes(requireEmployee)
              ? ('employee' as const)
              : ('public' as const),
      };
    }),
  );
  const assets = assetsModule(app, deps, guards);
  requestsModule(app, deps, guards);
  custodyModule(app, deps, guards);
  revisionsModule(app, deps, guards);
  importsModule(app, deps, guards);
  reportingModule(app, deps, guards, assets);
  eventsModule(app, deps, guards);
  auditModule(app, deps, guards);
  notificationsModule(app, deps, guards);
  offboardingModule(app, deps, guards);
  bulkModule(app, deps, guards);

  return app;
}

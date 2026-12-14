import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import { sessionCookieName, findSession, type Guards } from '../identity';
import type { ChangeHub } from './hub';

const HEARTBEAT_MS = 25_000;
const RECHECK_MS = 60_000;

/**
 * Server-sent events for signed-in browsers (replaces Supabase realtime, issue M5).
 * Each message names a table that changed; the browser reloads that list.
 * If the person's access ends, the stream says so and closes (issue M7).
 */
export function registerEventRoutes(app: FastifyInstance, { db, config }: ModuleDeps, guards: Guards, hub: ChangeHub) {
  app.get('/api/events', { preHandler: guards.requireUser }, (request, reply) => {
    const token = request.cookies[sessionCookieName(config)] ?? '';
    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write('retry: 3000\n\n');

    let closed = false;
    const send = (event: string, data: unknown) => {
      if (!closed) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
    };
    const end = () => {
      if (closed) return;
      closed = true;
      unsubscribe();
      clearInterval(heartbeat);
      clearInterval(recheck);
      res.end();
    };
    const checkAccess = async () => {
      const session = await findSession(db, config, token).catch(() => undefined);
      if (session === null) {
        send('signed-out', { reason: 'Your access has ended.' });
        end();
      }
    };

    const unsubscribe = hub.subscribe((table) => {
      send('change', { table });
      if (table === 'users' || table === '*') void checkAccess();
    });
    const heartbeat = setInterval(() => !closed && res.write(': ping\n\n'), HEARTBEAT_MS);
    const recheck = setInterval(() => void checkAccess(), RECHECK_MS);
    request.raw.on('close', end);
    send('ready', {});
  });
}

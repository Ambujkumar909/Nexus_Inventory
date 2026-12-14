// Events module: live updates for signed-in browsers over server-sent events.
// Owns no tables. Listens to change notifications from the database triggers.
import type { FastifyInstance } from 'fastify';
import type { ModuleDeps } from '../../platform/deps';
import type { Guards } from '../identity';
import { ChangeHub } from './hub';
import { registerEventRoutes } from './routes';

export { ChangeHub } from './hub';

export function eventsModule(app: FastifyInstance, deps: ModuleDeps, guards: Guards): ChangeHub {
  const hub = new ChangeHub(deps.config.DATABASE_URL, app.log);
  registerEventRoutes(app, deps, guards, hub);
  deps.changes.isLive = () => hub.connected;
  hub.subscribe((table) => {
    if (table === 'assets' || table === '*') deps.changes.bump();
  });
  app.addHook('onReady', () => hub.start());
  app.addHook('onClose', () => hub.stop());
  return hub;
}

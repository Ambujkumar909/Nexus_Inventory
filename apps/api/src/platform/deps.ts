import type { FastifyInstance } from 'fastify';
import type { Config } from '../config';
import type { ChangeSignal } from './changes';
import type { Db } from '../db/database';

/** What every module gets when it is wired into the app. */
export interface ModuleDeps {
  db: Db;
  config: Config;
  /** Goes up when units change, so cached counts know they are stale. */
  changes: ChangeSignal;
}

/** Each module exposes one of these to mount its HTTP routes. */
export type RegisterRoutes = (app: FastifyInstance, deps: ModuleDeps) => void | Promise<void>;

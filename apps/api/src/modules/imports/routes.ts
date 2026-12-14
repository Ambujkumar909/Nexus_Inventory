import type { FastifyInstance } from 'fastify';
import { importSchema } from '@nexus/shared';
import type { ModuleDeps } from '../../platform/deps';
import { parse } from '../../platform/validate';
import { actorOf, type Guards } from '../identity';
import { importCsv } from './service';

export function registerImportRoutes(app: FastifyInstance, { db }: ModuleDeps, guards: Guards) {
  app.post('/api/assets/import', { preHandler: guards.requireRoot, bodyLimit: 12 * 1024 * 1024 }, async (request) => {
    // NUL bytes are handled row by row in importCsv, so one bad row doesn't sink the file (issue H7).
    const { csv } = parse(importSchema, request.body, { allowNul: true });
    return { report: await importCsv(db, actorOf(request), csv) };
  });
}

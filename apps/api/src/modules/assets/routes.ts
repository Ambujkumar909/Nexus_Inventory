import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { AssetStatus, assetInputSchema, assetListQuerySchema, noteSchema } from '@nexus/shared';
import type { Snapshot } from '../../platform/changes';
import type { ModuleDeps } from '../../platform/deps';
import { conflict, notFound } from '../../platform/errors';
import { parse } from '../../platform/validate';
import { actorOf, type Guards } from '../identity';
import * as repo from './repository';
import type { AssetCount } from './repository';

const idParams = z.object({ id: z.string().uuid() });

export function registerAssetRoutes(app: FastifyInstance, { db }: ModuleDeps, guards: Guards, counts: Snapshot<AssetCount[]>) {
  // Filtered, sorted and paged in the database (issue: lists loaded every row).
  app.get('/api/assets', { preHandler: guards.requireUser }, async (request) =>
    repo.listAssets(db, parse(assetListQuerySchema, request.query)),
  );

  app.get('/api/assets/export', { preHandler: guards.requireUser }, async (request) =>
    repo.exportAssets(db, parse(assetListQuerySchema, request.query)),
  );

  app.get('/api/assets/facets', { preHandler: guards.requireUser }, async () => ({ facets: repo.assetFacets(await counts.get()) }));

  app.get('/api/assets/:id', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(idParams, request.params);
    const asset = await repo.getAsset(db, id);
    if (!asset) throw notFound('That unit no longer exists.');
    return { asset };
  });

  app.post('/api/assets', { preHandler: guards.requireRoot }, async (request, reply) => {
    const input = parse(assetInputSchema, request.body);
    const asset = await repo.insertAsset(
      db,
      {
        brand: input.brand,
        model: input.model,
        category: input.category,
        serial_number: input.serialNumber,
        service_id: input.serviceId,
        specs: input.specs,
        purchase_date: input.purchaseDate,
      },
      actorOf(request),
    );
    return reply.status(201).send({ asset });
  });

  // Send a unit for repair (issue M10). Only a unit on the shelf can go.
  app.post('/api/assets/:id/maintenance', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { note } = parse(noteSchema, request.body);
    const asset = await db.transaction().execute(async (trx) => {
      const a = await repo.lockAsset(trx, id);
      if (!a) throw notFound('That unit no longer exists.');
      if (a.status !== AssetStatus.AVAILABLE) {
        throw conflict(a.status === AssetStatus.ASSIGNED ? 'Take the return first, then send it for repair.' : `This unit is ${a.status.toLowerCase()}.`);
      }
      await repo.markMaintenance(trx, id, note, actorOf(request));
      return repo.getAsset(trx, id);
    });
    return { asset };
  });

  app.post('/api/assets/:id/maintenance/complete', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(idParams, request.params);
    const asset = await db.transaction().execute(async (trx) => {
      const a = await repo.lockAsset(trx, id);
      if (!a) throw notFound('That unit no longer exists.');
      if (a.status !== AssetStatus.MAINTENANCE) throw conflict('This unit is not in repair.');
      await repo.markAvailable(trx, id);
      return repo.getAsset(trx, id);
    });
    return { asset };
  });
}

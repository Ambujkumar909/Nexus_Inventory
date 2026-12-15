import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { ACCESSORY_CATEGORIES, AssetStatus, MAIN_UNIT_CATEGORIES, accessoryLinkSchema, assetInputSchema, assetListQuerySchema, noteSchema } from '@nexus/shared';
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
    if (!asset) throw notFound('That device no longer exists.');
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
      if (!a) throw notFound('That device no longer exists.');
      if (a.status !== AssetStatus.AVAILABLE) {
        throw conflict(a.status === AssetStatus.ASSIGNED ? 'Take the return first, then send it for repair.' : `This device is ${a.status.toLowerCase()}.`);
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
      if (!a) throw notFound('That device no longer exists.');
      if (a.status !== AssetStatus.MAINTENANCE) throw conflict('This device is not in repair.');
      await repo.markAvailable(trx, id);
      return repo.getAsset(trx, id);
    });
    return { asset };
  });

  // ---- Accessories linked to a main unit (a laptop's charger, dock...).
  // Lock order: the main unit, then the accessory, the same as custody moves.

  app.post('/api/assets/:id/accessories', { preHandler: guards.requireUser }, async (request) => {
    const { id } = parse(idParams, request.params);
    const { accessoryId } = parse(accessoryLinkSchema, request.body);
    if (accessoryId === id) throw conflict('A device cannot be its own accessory.');
    await db.transaction().execute(async (trx) => {
      const parent = await repo.lockAsset(trx, id);
      if (!parent) throw notFound('That device no longer exists.');
      const acc = await repo.lockAsset(trx, accessoryId);
      if (!acc) throw notFound('That accessory no longer exists.');
      if (!MAIN_UNIT_CATEGORIES.includes(parent.category)) throw conflict(`Accessories can be linked to a ${MAIN_UNIT_CATEGORIES.join(', ')} only.`);
      if (parent.parent_asset_id) throw conflict('That device is itself linked as an accessory.');
      if (!ACCESSORY_CATEGORIES.includes(acc.category)) throw conflict(`A ${acc.category} can't be linked as an accessory.`);
      if (parent.status === AssetStatus.SCRAP) throw conflict('That device is scrapped.');
      if (parent.status === AssetStatus.ASSIGNED) throw conflict('Link accessories while the device is back on the shelf, not while it is out.');
      if (acc.parent_asset_id === parent.id) return;
      if (acc.parent_asset_id) throw conflict('That accessory is already linked to another device. Unlink it there first.');
      if (acc.status !== AssetStatus.AVAILABLE) throw conflict(`That accessory is ${acc.status.toLowerCase()}. Only one on the shelf can be linked.`);
      await repo.setParent(trx, acc.id, parent.id);
    });
    return { accessories: await repo.listAccessories(db, id) };
  });

  app.delete('/api/assets/:id/accessories/:accessoryId', { preHandler: guards.requireUser }, async (request) => {
    const { id, accessoryId } = parse(z.object({ id: z.string().uuid(), accessoryId: z.string().uuid() }), request.params);
    await db.transaction().execute(async (trx) => {
      const parent = await repo.lockAsset(trx, id);
      if (!parent) throw notFound('That device no longer exists.');
      const acc = await repo.lockAsset(trx, accessoryId);
      if (!acc || acc.parent_asset_id !== parent.id) throw notFound('That accessory is not linked to this device.');
      if (parent.status === AssetStatus.ASSIGNED) throw conflict('This device is out with its accessories. Take the return first, then unlink.');
      await repo.setParent(trx, acc.id, null);
    });
    return { accessories: await repo.listAccessories(db, id) };
  });
}
